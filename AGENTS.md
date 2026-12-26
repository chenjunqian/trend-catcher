# AGENTS.md — Trend Catcher

## Project Overview

**Trend Catcher** (猎趋) is an AI-powered daily and weekly trend aggregator for indie developers. It scrapes Product Hunt, Hacker News, GitHub Trending, and Google Trends every day, generates bilingual (EN/ZH) summaries via an LLM agent loop, and delivers daily reports via email and a web dashboard. Every Sunday, it synthesizes the past week's daily reports into a weekly trend report.

- **Runtime**: Cloudflare Workers (managed with the Cloudflare CLI `cf`, not Wrangler)
- **Bundler**: Vite 8 + `@cloudflare/vite-plugin` 2.0, reading `cloudflare.config.ts`; `public/` is Vite's `publicDir` and is deployed as Worker static assets
- **Web framework**: Hono.js (JSX server-side rendering)
- **DB**: Cloudflare D1 (SQLite)
- **Media storage**: Cloudflare R2 (report videos, posters, subtitle files — generated OUTSIDE Cloudflare, see "Media Flow")
- **Queue**: Cloudflare Queues
- **Cron**: Daily at UTC 0:00 AM (8:00 AM Beijing)
- **LLM**: DeepSeek (via `@ai-sdk/openai` → `api.deepseek.com/v1`)
- **Video tooling (local machine only)**: HyperFrames + local Edge neural TTS (`edge-tts`, free online; Kokoro offline / MiniMax paid optional via `minimax-media`) project skills (HTML/3D compositions, narration, source-image prefetch); never bundled or executed in the Worker/Container
- **Email**: Cloudflare Email Send (`[[send_email]]` binding, no API key needed)
- **Language**: TypeScript (strict mode), all code and configuration in English

---

## Architecture

### Daily Flow

```
Cron Trigger (UTC 0:00 / 8:00 AM Beijing)
  → generator.ts: creates scrape tasks in D1 + enqueues to scrape-queue
  → On Sunday: also enqueues a weekly task via enqueueWeeklyTask()
      ↓
Queue Consumer (concurrent, up to 5-min execution)
  → processors/*.ts: scrapes each website
  → Updates D1 task status to completed
  → When all tasks done → enqueues a type:"aggregate" message (no fire-and-forget work)
      ↓
Queue Consumer (aggregate message)
  → triggerAggregation(): container first, Worker fallback second
  → Rethrows when both fail so the queue retries the aggregate message
      ↓
Container Orchestrator (aggregator/container.ts)
  → getContainer() → DurableObjectStub for AggregatorContainer
  → container.fetch() → retried with exponential backoff
  → DO's containerFetch() starts Firecracker VM, boots Node.js server
      ↓
Container HTTP Server (container/server.ts)
  → Receives raw scraped data + DeepSeek API key via POST /aggregate
  → Creates in-memory agent tools (no D1 access needed)
  → Runs LLM agent loop: getRawDataByWebsite → webSearch / googleSuggest → saveSiteSummary → saveFinalReport
  → Returns { siteSummaries, reportEn, reportZh } back to orchestrator
      ↓
Orchestrator saves to D1 + performs post-aggregation validation (ensureCompleteSummary,
backfills missing site summaries) and throws if the summary is still incomplete
      + sends email to all confirmed subscribers via Cloudflare Email Send
      ↓
Web Dashboard (Hono JSX)
  → GET /                     : list of daily + weekly reports (cursor pagination)
  → GET /reports/:date        : detailed daily report
  → GET /reports/weekly/:date : detailed weekly trend report
  → i18n: ?lang=en / ?lang=zh / Accept-Language header
```

### Weekly Flow (Sunday only)

```
Cron Trigger detects Sunday → enqueueWeeklyTask()
  → scrape-queue receives a single type:"weekly" task
      ↓
Queue Consumer (weekly path)
  → Waits for Sunday's daily scrape tasks to complete
  → Marks weekly task as completed
  → Triggers weekly aggregation (container or direct Worker)
      ↓
Container Orchestrator (triggerWeeklyContainerAggregation)
  → Fetches all 7 daily summaries for the past week from D1
  → POST /aggregate-weekly to container with { weekStartDate, dailySummaries, apiKey }
      ↓
Container HTTP Server (handleWeeklyAggregation)
  → Creates in-memory weekly agent tools (receives pre-loaded daily summaries)
  → Runs weekly agent loop: getDailySummaries → webSearch → saveSiteSummary → saveFinalReport
  → Returns { siteSummaries, reportEn, reportZh } back to orchestrator
      ↓
Orchestrator saves to weekly_summaries table + sends weekly email to subscribers
```

### Media Flow (outside Cloudflare → R2 → report page)

The Worker and the AggregatorContainer NEVER generate, render, encode or transcode media. They only produce text reports and HTML. Video generation is an out-of-band job on the developer's local machine (or a dedicated external runner), using the project skills in `.agents/skills/`:

```
Daily / weekly report text saved in D1 (Worker + Container)
      ↓
[Local machine] media job (tmux scheduler or manual)
  → pulls report text + site_summaries from the site/D1 (internal API + INTERNAL_SECRET)
  → prefetches real project/article images (og:image, GitHub social previews, direct images) into tmp/media/.../source-images + manifest.json
  → pi agent writes one shared, language-neutral HyperFrames HTML composition with local images, code-generated 3D fallbacks, and narration.json (per-scene zh/en texts); it does not synthesize audio or render
  → the local script synthesizes narration per language (Edge TTS by default with zh-CN-XiaoxiaoNeural / en-US-AriaNeural, sentence-timed subtitles; Kokoro or MiniMax optional), extends shared scene slots to fit the longer narration, renders the visual master once, muxes each language's audio into its MP4, and builds VTT captions from TTS timestamps (poster extracted from the shared master)
      ↓
  → uploads MP4 / poster / captions to Cloudflare R2
  → calls POST /internal/media/callback (Bearer INTERNAL_SECRET) to upsert the D1 media row
      ↓
Web Dashboard (Hono JSX)
  → GET /reports/:date and /reports/weekly/:date load ready media rows for the requested lang
  → embed <video controls poster preload="metadata"> + <track kind="subtitles">; fall back to text-only when absent
  → media bytes come from R2 (public custom domain or a Worker R2 route), never from a Container
  → email still carries text and links to the report page; it never attaches video
```

Media generation is asynchronous and best-effort: a missing, pending or failed media row must never block report saving, validation, email delivery or page rendering.

---

## Route Structure

Routes are split into two Hono sub-apps mounted in `src/index.tsx`:

- `src/routes/pages.tsx` — Page routes: `GET /`, `/reports/:date`, `/reports/weekly/:date`, `/api/confirm`, `/unsubscribe`, `/manifest.json`, `/offline`
- `src/routes/api.ts` — API routes: `POST /api/subscribe`, `POST /internal/*`, `POST /internal/send-email`
- Media endpoints: `POST /internal/media/callback` (external media job reports an uploaded R2 object; also prunes expired media), `POST /internal/media/cleanup` (manual prune), `GET /internal/reports/:type/:date` (read-only export for the local job), `GET /media/*` (R2 proxy with Range support, used when `MEDIA_BASE_URL` is empty)

---

## Key Design Notes

- **DeepSeek cache optimization**: System prompt and first user message are completely static (no dates, no dynamic data). Only tool results contain dynamic content. This maximizes prefix cache hits and reduces API costs.
- **Idempotency**: Queue consumer checks `status === 'pending'` before processing. Tasks use `INSERT OR IGNORE`.
- **Completion detection**: After each batch, checks `getPendingTaskCountForDate()`. Failed tasks don't block aggregation. When the count reaches zero, an `aggregate` queue message is enqueued; the queue retries it on failure instead of losing the aggregation in a fire-and-forget `waitUntil`.
- **Post-aggregation validation**: `ensureCompleteSummary()` runs after both the container and Worker-fallback paths, backfills any missing site summaries individually, and the aggregation throws (triggering queue retry) if sites or the full report are still missing.
- **Weekly waits for daily completion**: The weekly task `msg.retry()`s until Sunday's daily scrape tasks finish, ensuring all 7 days of data exist before aggregation.
- **Weekly as pure synthesis**: The weekly system does NOT scrape. It reads 7 pre-generated daily summaries and synthesizes them into a cross-week trend report.
- **Container module isolation (CRITICAL)**: `src/aggregator/aggregate.ts` and `src/aggregator/weekly-aggregate.ts` must NOT import any Workers-only modules (`@cloudflare/containers`, `cloudflare:workers`). They are shared between the Worker and the Container (Node.js) runtime. Workers-only imports live in `src/aggregator/container.ts` which is only imported by the Worker. The IT test Phase 0 enforces this.
- **Container retry logic**: Uses `container.fetch()` in a 6-attempt exponential backoff loop instead of `startAndWaitForPorts()` to work around a `@cloudflare/containers` race condition where `getTcpPort()` throws before the Firecracker VM reaches "running" state.
- **Email sender abstraction**: `email.ts` defines an `EmailSender` interface. The Worker provides a Cloudflare Email Send implementation; the interface could be swapped for other providers.
- **Newsletter with double opt-in**: Subscribers table with `is_confirmed` flag. A confirmation email is sent on subscribe; users click a link to confirm. Unsubscribe uses a unique per-subscriber token.
- **Cursor pagination**: Homepage timeline uses cursor-based pagination (`created_at` timestamp, 20 items per page) for efficient infinite scroll.
- **Kami design system**: Screen pages follow the Kami editorial language — parchment `#f5f4ed` background, single ink-blue accent `#1B365D`, one serif per page (Charter/Georgia for EN, TsangerJinKai02 subset for ZH), warm-toned grays, no decorative rules or italics. Shared tokens and primitives live in `src/routes/styles.ts`; the ZH webfont is frequency-sliced into `unicode-range` woff2 chunks by `scripts/subset-fonts.py`, so browsers fetch only the chunks covering the glyphs on the page. Chunk order comes from `scripts/data/cjk-frequency.txt`, the manifest is generated into `src/routes/font-chunks.ts`. `theme-color` is `#f5f4ed`.
- **No media generation in Worker or Container (CRITICAL)**: Workers have a 10ms CPU cron budget and a 5-minute queue window; the AggregatorContainer is 0.25 vCPU / 1 GiB. Neither can run headless Chrome, HyperFrames, Remotion, ffmpeg encoding, TTS synthesis, image prefetch or image generation. The Worker only generates text and HTML. All multimedia (videos, posters, captions, TTS audio, generated images) is produced outside Cloudflare and stored in R2. Do not add video/ffmpeg/TTS/image-generation dependencies to the Worker bundle or to the container import chain (`aggregator/*` shared modules).
- **D1 stores media metadata, R2 stores media bytes**: Never store binary media in D1 or in `public/`. The `report_media` table keeps `(report_type, report_date, lang, kind, r2_key, poster_r2_key, captions_r2_key, duration_seconds, status, ...)` with an idempotent upsert on `(report_type, report_date, lang, kind)` and `status` in `pending | ready | failed`. Deterministic R2 keys, e.g. `media/{daily|weekly}/{date}/{lang}/video.mp4`, `poster.jpg`, `captions.vtt`.
- **Report video embedding**: `src/routes/report.tsx` embeds a video section above the report body only when a `ready` media row exists for the current `lang`; otherwise the page stays text-only. Do not attach video to emails — link to the report page. The service worker must NOT cache MP4/media responses (keep them network-only with Range support).

---

## Project Structure

```
trend-catcher/
├── .agents/skills/            # Project-scoped skills (kami, hyperframes + core skills, media-use, minimax-media); local tooling, never bundled in the Worker
├── cloudflare.config.ts       # Cloudflare CLI config (Worker, bindings, triggers, Container, exports)
├── vite.config.mts            # Vite + @cloudflare/vite-plugin bundler config
├── Dockerfile                 # Container image (Node.js 22 Alpine, tsx runtime, port 4000)
├── package.json
├── tsconfig.json
├── vitest.config.ts           # Vitest config (globals: true, environment: node)
├── .dev.vars                  # Local env vars (gitignored)
├── .env.example               # Env var template (DEEPSEEK_API_KEY + INTERNAL_SECRET)
├── AGENTS.md                  # This file
├── public/                    # Static assets (icons, manifest, SW, JS)
│   ├── fonts/                 # Frequency-sliced TsangerJinKai02 woff2 chunks (W04/W05)
│   ├── _headers               # Immutable cache for /fonts/*
│   ├── favicon.ico
│   ├── favicon-16x16.png
│   ├── favicon-32x32.png
│   ├── apple-touch-icon.png
│   ├── android-chrome-192x192.png
│   ├── android-chrome-512x512.png
│   ├── site.webmanifest       # Static PWA manifest
│   ├── sw.js                  # Service worker (cache-first, offline fallback)
│   ├── register-sw.js         # SW registration script
│   └── pull-to-refresh.js     # Mobile pull-to-refresh gesture
├── scripts/
│   ├── test-scrapers.ts       # Manual scraper test runner
│   ├── it-test.ts             # Full integration test (Phase 0→1→2→3→5→4)
│   ├── subset-fonts.py        # Build frequency-sliced woff2 chunks + src/routes/font-chunks.ts
│   ├── data/
│   │   └── cjk-frequency.txt  # Frequency-ordered ZH charset driving the font slicing
│   ├── media/
│   │   ├── generate-report-video.ts # Bun local video generator + 08:15 CST scheduler
│   │   ├── helpers.ts         # Pure helpers (CST schedule, off-peak deadline, keys, prompt)
│   │   └── helpers.test.ts    # Media helper tests
│   └── proxy.ts               # Local scripts fetch fallback: direct first, retry via proxy on connection failure
└── src/
    ├── index.tsx              # Hono app entry (routes mount, queue handler, cron handler, AggregatorContainer DO)
    ├── db/
    │   ├── schema.sql         # D1 tables (scrape_tasks, daily_summaries, weekly_summaries, newsletter_subscribers, report_media)
    │   └── client.ts          # D1 query helpers (CRUD + getHomeTimeline + report_media + subscribe/confirm/unsubscribe)
    ├── tasks/
    │   ├── generator.ts       # Cron handler: creates + enqueues tasks, also enqueueWeeklyTask() on Sunday
    │   ├── consumer.ts        # Queue consumer: processes + triggers daily/weekly aggregation
    │   └── processors/
    │       ├── producthunt.ts # Atom RSS feed parser (Cloudflare blocks HTML)
    │       ├── hackernews.ts  # Firebase API (free, no auth)
    │       ├── github.ts      # cheerio HTML scraper
    │       └── googletrends.ts# Google Trends RSS feed + Autocomplete API
    ├── aggregator/
    │   ├── llm.ts             # DeepSeek provider setup
    │   ├── tools.ts           # Agent tools (createAgentTools for Worker, createInMemoryAgentTools for Container)
    │   ├── aggregate.ts       # Agent loop: runAggregation + fillMissingSiteSummary (shared, NO Workers-only imports)
    │   ├── weekly-aggregate.ts # Weekly agent loop: runWeeklyAgentLoop, runWeeklyAggregation
    │   ├── weekly-tools.ts    # Weekly agent tools (createWeeklyAgentTools, createInMemoryWeeklyAgentTools)
    │   ├── container.ts       # Container orchestrator: triggerContainerAggregation + triggerWeeklyContainerAggregation
    │   └── search.ts          # DuckDuckGo HTML search (shared)
    ├── container/
    │   └── server.ts          # Container Node.js HTTP server (handles /aggregate + /aggregate-weekly)
    ├── notifier/
    │   ├── email.ts           # EmailSender interface + sendDailyEmail/sendWeeklyEmail via Cloudflare Email Send
    │   └── template.ts        # Shared email HTML builder (buildEmailHtml + markdownToHtml)
    ├── routes/
    │   ├── pages.tsx          # Page routes: /, /reports/:date, /reports/weekly/:date, /media/*, /confirm, /unsubscribe, /manifest.json, /offline
    │   ├── api.ts             # API routes: /api/subscribe, /internal/* (aggregate, weekly, email, media callback/cleanup, report export)
    │   ├── styles.ts          # Kami design tokens + layout/standalone CSS layers
    │   ├── font-chunks.ts     # Generated unicode-range chunk manifest (do not edit by hand)
    │   ├── layout.tsx         # Layout component (Kami header/footer, newsletter form, pull-to-refresh, lang switch)
    │   ├── home.tsx           # GET / — report list with cursor pagination (20 per page, load more)
    │   ├── report.tsx         # GET /reports/:date + /reports/weekly/:date — bilingual report detail
    │   ├── markdown.ts        # Client-side Markdown → HTML renderer
    │   └── newsletter.tsx     # Confirm / Unsubscribe / UnsubscribeSuccess / NotFound / Offline pages
    ├── pwa/
    │   ├── manifest.ts        # /manifest.json endpoint (dynamic)
    │   ├── manifest.test.ts   # Manifest tests
    │   └── sw.test.ts         # Service worker tests (tests public/sw.js)
    ├── i18n/
    │   ├── index.ts           # Translations, lang detection (newsletter + weekly + site keys)
    │   └── index.test.ts      # i18n tests
    ├── test-utils/
    │   └── d1-mock.ts         # Shared D1 mock factory for tests
    └── utils/
        ├── date.ts            # Date formatting (getTodayDateString, getLastWeekMonday, getDateRangeForWeek)
        ├── date.test.ts       # Date utility tests
        └── fetcher.ts         # HTTP fetch with retry + timeout
```

---

## Media Pipeline (implemented)

Users can watch a short video of each daily/weekly report instead of only reading text. Generation stays on the local machine; delivery goes through R2.

### Decisions

- **Bilingual with one shared visual**: one language-neutral 1280x720 visual master is rendered per report; the `en` and `zh` MP4s differ only in narration audio and sidecar VTT, and share the same poster. Screen text uses English project names, numbers and short labels; narration is translated per language.
- **Playback (lowest cost)**: R2 public custom domain configured via `MEDIA_BASE_URL` (e.g. `https://media.trendcatcher.guoshaotech.com`) — zero egress, zero Worker requests. When `MEDIA_BASE_URL` is empty, the Worker `GET /media/*` route streams from the `MEDIA` R2 binding with HTTP Range support (local dev / fallback only).
- **Duration**: follows content — daily 16:9, target 70–80s (max 90s); weekly 16:9 recap, target 100–110s (max 120s).
- **Retention**: keep only the most recent 2 weeks (14 days, `MEDIA_RETENTION_DAYS`). Expired `report_media` rows and their R2 objects are pruned best-effort on every media callback, and on demand via `POST /internal/media/cleanup`.

### Boundaries

- **Worker**: text aggregation, D1, HTML pages, media metadata reads, internal callback/export endpoints, optional R2 fallback streaming. No rendering, no ffmpeg, no TTS/image API calls.
- **Container**: text aggregation LLM loop only. No media work.
- **Local machine** (or external runner): media generation with `.agents/skills/hyperframes*` + `.agents/skills/minimax-media`. Prefetches source images via `scripts/media/images.ts`, holds local Kokoro (no key) or `MINIMAX_API_KEY` for the optional MiniMax provider, R2 credentials and report text; never deploys these skills or secrets into the Worker.
- **R2**: the only home for media bytes (MP4, poster JPEG, WebVTT captions).

### What exists in code

1. **R2 + vars** (`cloudflare.config.ts`, `src/index.tsx`): `MEDIA: bindings.r2({ name: "trend-catcher-media" })`, vars `MEDIA_BASE_URL` (empty by default) and `MEDIA_RETENTION_DAYS` (`14`). `Bindings` exposes optional `MEDIA`, `MEDIA_BASE_URL`, `MEDIA_RETENTION_DAYS`.
2. **D1 schema** (`src/db/schema.sql`): `report_media` table with unique `(report_type, report_date, lang, kind)`, `status` (`pending|ready|failed`), `r2_key`, `poster_r2_key`, `captions_r2_key`, `duration_seconds`, `error_message`, timestamps; index `idx_report_media_lookup`. No binary columns.
3. **DB helpers** (`src/db/client.ts`): `getReportMedia`, `getReportMediaForDate`, `upsertReportMedia`, `getExpiredReportMedia`, `deleteReportMediaBefore`; `getHomeTimeline` also returns `has_video_en` / `has_video_zh` ready flags.
4. **Internal API** (`src/routes/api.ts`, Bearer `INTERNAL_SECRET`): `POST /internal/media/callback` (validates type/date/lang/status and key prefix `media/{type}/{date}/{lang}/`, upserts the row, then prunes media older than the retention window and deletes its R2 objects), `POST /internal/media/cleanup`, `GET /internal/reports/:type/:date` (returns summary + media rows for the local job).
5. **Media URLs** (`src/utils/media.ts`): `buildMediaUrl(mediaBaseUrl, key, version?)` and `resolveReportVideo(baseUrl, row)` (versioned with `updated_at`); R2 keys: `media/{daily|weekly}/{date}/{lang}/video.mp4`, `poster.jpg`, `captions.vtt`.
6. **Report page** (`src/routes/pages.tsx`, `src/routes/report.tsx`): loads the `ready` media row for the page's `lang`, renders `<video controls playsinline preload="metadata" poster>` + `<source type="video/mp4">` + `<track kind="subtitles">` above the report body; text-only fallback when absent. `GET /media/*` streams R2 objects with Range (206/416) and cache headers when `MEDIA_BASE_URL` is empty.
7. **Home timeline** (`src/routes/home.tsx`): shows a `Video` / `视频` badge when the current language has a ready video (`home.tsx` + `src/i18n/index.ts` `badge.video`).
8. **PWA** (`public/sw.js`): cache bumped to `trend-catcher-v4`; media requests (`/media/`, `.mp4/.webm/.mov/.vtt/.m3u8`) bypass the service worker so Range playback works and video is never cached.
9. **Styles** (`src/routes/styles.ts`): `.report-video`, `.report-video-player` (16:9, Kami tokens), `.report-video-player::cue` (smaller 0.8em subtitles), `.tag--video`, `.entry-badges`.
10. **Local generator (`scripts/media/generate-report-video.ts`, Bun)**: scheduler mode (run in tmux) runs daily at **08:15 Asia/Shanghai** (Sunday also runs the weekly report for the week ending that day); `--once` runs one report immediately and, when `--date` is omitted, defaults to the latest available report of `--type` (default `daily`; `--lang` defaults to `all`). For a report it pulls `GET /internal/reports/:type/:date` once, writes `report.json` under `tmp/media/{type}-{date}/`, prefetches candidate project/article images once into `source-images/` + `manifest.json` via `scripts/media/images.ts` (markdown links → og:image/twitter:image, direct image URLs, GitHub social previews with avatar fallback; validates content-type/size/dimensions; failures skipped), then runs headless pi once with HyperFrames core skills (`pi --print --approve --no-context-files --provider minimax-cn --model DeepSeek-Flash --thinking high --tools read,bash,edit,write,grep,find,ls --skill .agents/skills/hyperframes ...`). The prompt requires one autonomous **1280x720, 30fps**, language-neutral HyperFrames composition with real source images for key projects, deterministic code-generated 3D/procedural visuals when images are missing, a `narration.json` with per-scene zh/en scripts (no audio, TTS, render, VTT or poster), `hyperframes check`/`snapshot --review`, no paid services and telemetry disabled. The script then generates per-scene narration for each requested language through `scripts/media/tts.ts` (`TTS_PROVIDER=edge` default using free Edge neural TTS via `~/.venvs/edge-tts/bin/python`, voices `zh-CN-XiaoxiaoNeural` / `en-US-AriaNeural` at `+8%` / `+6%`, writing sentence-level SRT converted to subtitle segments; `TTS_PROVIDER=kokoro` uses offline `hyperframes tts` with `~/.venvs/kokoro/bin/python`; `TTS_PROVIDER=minimax` uses `mmx_tts.py --subtitle` with `MINIMAX_TTS_MODEL` default `speech-2.8-hd`), computes the shared timeline (scene duration = max of planned and longer narration + 0.6s), rewrites `index.html` timings, runs `hyperframes check`, renders the silent visual master once, extracts the poster (ffmpeg at 1s), muxes each language's narration clips into its MP4 with ffmpeg, builds VTT from TTS timestamps (or a weighted text fallback), validates 1280x720 with `ffprobe`, uploads `video.mp4` / `poster.jpg` / `captions.vtt` via `cf r2 objects put` into `trend-catcher-media`, and calls `POST /internal/media/callback` (`ready` or `failed`). It skips languages whose media row is already `ready` unless `--force`; `--reuse` keeps the existing work directory and skips pi authoring to re-synthesize narration, recompute the timeline, re-render the master and re-upload. Weekdays enforce an **08:52 CST off-peak deadline** (DeepSeek peak starts 09:00); weekends have no deadline (DeepSeek off-peak all day). Report text is served by the existing Worker/Container; no media work happens there. Script logs append to `logs/media.log` inside the project (gitignored; override with `MEDIA_LOG_FILE`); per-run pi output also stays in `tmp/media/.../pi.log`.
11. **Local proxy fallback (`scripts/proxy.ts`)**: local scripts try direct connections first; on a connection error they retry once through `https_proxy`/`HTTPS_PROXY`/`PROXY_URL` (default `http://127.0.0.1:7890`). Set the env value to blank to disable fallback.

### Still to do

- **Cloud setup (one-time)**: bucket `trend-catcher-media` (created in this account), optionally attach a public custom domain (e.g. `media.trendcatcher.guoshaotech.com`) and set `MEDIA_BASE_URL` in `cloudflare.config.ts`; run `npm run db:migrate` (remote D1); deploy the Worker with `cf deploy` before running the local generator.
- **Email / sharing**: add a link to the report page (with `?lang=`) in `notifier/template.ts`; optional `og:video` meta in `layout.tsx`.
- **Weekly template**: wrapped-style recap scene plan for weekly reports.

### Rules

- Media failure/pending state never blocks text report saving, email or page rendering; pages degrade to text-only.
- Any image the video needs (illustration, icon, background, texture) must be generated by code (SVG, Canvas, CSS, Three.js/WebGL, or local script export) into the project `assets/`; never use AI image generation, `mmx_image.py`, image search, or remote asset services.
- Idempotent: re-running the local job overwrites the same R2 keys and upserts the same D1 row.
- Never commit `MINIMAX_API_KEY`, R2 credentials, generated MP4s or working directories.

---

## Development Commands

```bash
# Start local dev server (D1 local, no Cloudflare account needed)
npm run dev                    # → http://localhost:8787

# Type checking
npx tsc --noEmit

# Test scrapers manually
npm run test:scrapers

# Run all tests
npm run test                   # Single run (vitest run)
npm run test:watch             # Watch mode (vitest)

# Full integration test (Phase 0: container module check → Phase 4: Docker smoke test)
# Note: phases run as 0→1→2→3→5→4 (weekly aggregate before Docker smoke)
npm run it-test

# Cloudflare CLI (cf) project commands
cf auth login                  # one-time
cf dev                         # local dev server (http://localhost:8787)
cf build                       # build Worker + assets + container image
cf deploy --dry-run            # validate build + bindings without uploading
cf workers types               # regenerate .cloudflare/types from cloudflare.config.ts

# Local report video generation (Bun, runs on the local machine only)
bun scripts/media/generate-report-video.ts            # scheduler in tmux: daily 08:15 CST, Sunday also weekly
bun scripts/media/generate-report-video.ts --once     # generate today's daily report videos now
bun scripts/media/generate-report-video.ts --once --type weekly --date 2026-12-14 --lang zh
# In tmux: bun scripts/media/generate-report-video.ts | tee -a ~/.local/state/trend-catcher/video.log

# Local D1 operations
npm run db:migrate:local       # Run schema.sql on local D1 (cf d1 raw --local)
npm run db:migrate             # Run schema.sql on remote D1 (adds report_media)
cf d1 raw 7a46a8d3-0b26-4d48-bbd2-f7f3d87de58b --local --sql "SELECT ..."

# R2 media bucket (one-time)
cf r2 buckets create trend-catcher-media
# then attach a public custom domain to the bucket and set MEDIA_BASE_URL in cloudflare.config.ts

# Secrets (one-time)
cf workers secrets update DEEPSEEK_API_KEY --worker trend-catcher --text "$DEEPSEEK_API_KEY"
cf workers secrets update INTERNAL_SECRET --worker trend-catcher --text "$INTERNAL_SECRET"

# Enable email sending (one-time, Cloudflare dashboard: Email Service > Email Sending)

# Deploy
npm run deploy                 # cf deploy
```

---

## TDD Workflow (REQUIRED)

**All feature development must follow Test-Driven Development. No exceptions.**

### Red-Green-Refactor Cycle

```
1. RED   — Write a failing test that describes the desired behavior
2. GREEN — Write the minimum code to make the test pass
3. REFACTOR — Clean up the code, keep tests green
4. COMMIT — Only after all tests pass
```

### Test Framework

Use **vitest** with `@cloudflare/vitest-pool-workers` for integration tests, and plain vitest for unit tests.

```bash
# Install (run once during setup)
npm install --save-dev vitest @cloudflare/vitest-pool-workers

# Run tests
npx vitest                    # Watch mode
npx vitest run                # Single run
npx vitest run --coverage     # With coverage
```

### Test Files (29 total)

```
src/
├── aggregator/
│   ├── aggregate.test.ts
│   ├── container.test.ts
│   ├── tools.test.ts
│   ├── weekly-aggregate.test.ts
│   └── weekly-tools.test.ts
├── db/
│   └── client.test.ts
├── notifier/
│   └── template.test.ts
├── pwa/
│   ├── manifest.test.ts
│   └── sw.test.ts
├── routes/
│   ├── api.test.ts
│   ├── font-chunks.test.ts
│   ├── home.test.tsx
│   ├── markdown.test.ts
│   ├── newsletter.test.tsx
│   ├── pages.media.test.ts
│   ├── report.test.tsx
│   └── styles.test.ts
├── tasks/
│   ├── generator.test.ts
│   ├── consumer.test.ts
│   └── processors/
│       ├── producthunt.test.ts
│       ├── hackernews.test.ts
│       ├── github.test.ts
│       └── googletrends.test.ts
├── i18n/
│   └── index.test.ts
└── utils/
    ├── date.test.ts
    ├── fetcher.test.ts
    └── media.test.ts

scripts/
├── proxy.test.ts
└── media/
    ├── helpers.test.ts
    └── images.test.ts
```

### What to Test

| Layer | Test type | Mock strategy |
|-------|-----------|---------------|
| `processors/*.ts` | Unit | Mock `fetch`, verify data extraction |
| `utils/fetcher.ts` | Unit | Mock `fetch`, test retry/timeout logic |
| `utils/date.ts` | Unit | Pure functions, no mocking needed |
| `db/client.ts` | Integration | `@cloudflare/vitest-pool-workers` provides real D1 |
| `tasks/generator.ts` | Integration | Workers pool with D1 + Queue bindings |
| `tasks/consumer.ts` | Integration | Workers pool, mock fetch calls |
| `aggregator/tools.ts` | Unit | Mock D1, verify tool execute shapes |
| `aggregator/aggregate.ts` | Unit | Mock `generateText`, verify prompts |
| `aggregator/weekly-aggregate.ts` | Unit | Mock `generateText`, verify weekly prompts |
| `aggregator/weekly-tools.ts` | Unit | Mock D1, verify weekly tool shapes |
| `aggregator/container.ts` | Unit | Mock `@cloudflare/containers`, verify retry logic (daily + weekly) |
| `container/server.ts` | Integration | IT test Phase 0 (real Node.js import check), Phase 4 (Docker smoke test) |
| `routes/home.tsx` | Integration | Workers pool, test HTTP + cursor pagination |
| `db/client.test.ts` | Unit | Mock D1, verify report_media SQL and binds |
| `routes/api.ts` | Unit | Mock D1, verify internal endpoints + media callback validation |
| `routes/report.tsx` | Integration | Workers pool, test HTTP report rendering incl. video embed + fallback |
| `routes/pages.media.test.ts` | Unit | Mock R2 bucket, verify /media/* Range streaming + fallback |
| `utils/media.ts` | Unit | Pure functions, no mocking needed |
| `scripts/proxy.ts` | Unit | Mock fetch, verify direct-first and proxy fallback on connection errors |
| `scripts/media/helpers.ts` | Unit | Pure functions: CST scheduling, peak/deadline detection, keys, env parsing, prompt contract |
| `routes/newsletter.tsx` | Unit | Standalone pages, verify Kami tokens + actions |
| `routes/markdown.ts` | Unit | Verify markdown → HTML block rendering |
| `routes/styles.ts` | Unit | Verify tokens, font faces, retired palette absence |
| `routes/font-chunks.ts` | Unit | Verify generated chunks match public/fonts on disk |
| `notifier/template.ts` | Unit | Verify email HTML tokens and markdown rendering |
| `i18n/index.ts` | Unit | Pure functions, no mocking needed |
| `pwa/manifest.ts` | Unit | Verify manifest shape |
| `pwa/sw.test.ts` | Unit | Read public/sw.js, verify caching logic and media bypass |

### Example Test

```typescript
// src/utils/date.test.ts
import { describe, it, expect } from "vitest";
import { getTodayDateString } from "./date";

describe("getTodayDateString", () => {
  it("returns YYYY-MM-DD format", () => {
    const date = getTodayDateString();
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("returns valid calendar date", () => {
    const date = getTodayDateString();
    const parsed = new Date(date + "T00:00:00Z");
    expect(parsed.toString()).not.toBe("Invalid Date");
  });
});
```

### TDD for Edge Cases

Every new function must have tests covering:
- **Happy path** — normal input produces expected output
- **Empty/null/undefined** — handles missing data gracefully
- **Error cases** — network failures, malformed data, timeouts
- **Boundary conditions** — max/min values, empty arrays, long strings

### Commit Policy — Always Ask First

**Never commit or push changes without explicit user confirmation.** For every request, you must ask the user whether to commit/push before running any `git commit` or `git push` command — even if the user confirmed a commit/push in a previous request within the same session. Each request/session is independent.

### Before Committing

```bash
npx tsc --noEmit && npx vitest run
```

Both MUST pass before asking the user to confirm a commit. If either fails, fix before asking.

When changing files in the container's import chain (`aggregator/aggregate.ts`, `aggregator/weekly-aggregate.ts`, `aggregator/tools.ts`, `aggregator/weekly-tools.ts`, `aggregator/llm.ts`, `aggregator/search.ts`, `utils/fetcher.ts`), also run IT test Phase 0 to verify no Workers-only imports leaked:

```bash
npm run it-test    # or at minimum, verify Phase 0 passes
```

---

## Coding Conventions

### All Code and Config in English (REQUIRED)

- **Variable names**, **function names**, **type/interface names**, **file names**, and **comments** must all be in English.
- **Configuration files** (`cloudflare.config.ts`, `wrangler.config.ts` if present, `package.json`, `tsconfig.json`, `.env.example`) must use English keys, values, and comments.
- **Database schemas** (`schema.sql`) must use English table/column names and comments.
- **Exception**: i18n translation strings (`src/i18n/index.ts`) and LLM-generated bilingual content (Chinese reports/summaries) are the only places where Chinese is allowed.

### TypeScript
- Strict mode enabled (`tsconfig.json` → `"strict": true`)
- No `any` — use `unknown` and type guards
- Export interfaces for all data shapes (e.g., `ProductHuntItem`, `TaskMessage`)
- Use `const` assertions (`as const`) for string literal unions

### JSX
- Only `.tsx` files may contain JSX
- Use Hono's `FC` type for components: `import type { FC } from "hono/jsx"`
- Keep components pure — data fetching in route handlers, not components

### File naming
- `kebab-case` for files: `producthunt.ts`, `hackernews.ts`
- `PascalCase` for exported components/interfaces/types
- One export per file unless tightly coupled (e.g., a component + its props type)

### Imports
- No barrel exports (`index.ts` re-exporting everything) — they cause bundler issues in Workers
- Import directly from the source file
- Group imports: external → internal → types

### Database
- All D1 queries through `src/db/client.ts` — no raw SQL in route handlers
- Use parameterized queries (never string interpolation)
- `INSERT OR IGNORE` for idempotent writes
- `ON CONFLICT DO UPDATE` for upserts

### Environment Variables
- API keys: set via `cf workers secrets update <NAME> --worker trend-catcher --text "$VALUE"` (production, declared as `bindings.secret()` in `cloudflare.config.ts`) or `.dev.vars` (local)
- Non-secret config: in `cloudflare.config.ts` `worker.env` via `bindings.text(...)`
- Always provide fallback or explicit check for missing env vars
- Email uses the `EMAIL: bindings.sendEmail(...)` binding (no API key needed): enable Email Sending for the domain in the Cloudflare dashboard

### No Comments Rule
- **Do not add comments** unless explicitly asked
- Code should be self-documenting through clear naming

---

## Testing Scrapers Locally

```bash
npm run test:scrapers
```

This runs `scripts/test-scrapers.ts` which tests all three scrapers against live websites and prints JSON output. Use this to verify scraper changes before deploying.

---

## i18n

- `src/i18n/index.ts` — translation dictionary (`en` / `zh`)
- `detectLang(request)`: `?lang=` param > `Accept-Language` header > default `en`
- All UI strings use `t(lang, key)`. Add new keys to both languages.
- LLM generates bilingual content encoded in tools: `saveSiteSummary(website, summaryEn, summaryZh)`, `saveFinalReport(reportEn, reportZh)`
- Newsletter keys: `newsletter.*` (subscribe form, confirmation, unsubscribe pages)
- Media keys: `report.video`, `report.video_unsupported`, `badge.video`

---

## PWA

- `public/` served as static assets via `[assets]` config
- Service worker at `public/sw.js` (cache-first, offline fallback to `/offline`; must not cache media/video responses — keep `.mp4` / `/media/` / R2 domain network-only with Range support)
- Registration via `public/register-sw.js`
- Manifest at `/manifest.json` (dynamically generated from `src/pwa/manifest.ts`)
- Static `public/site.webmanifest` as fallback
- Mobile: `public/pull-to-refresh.js` for pull-to-refresh gesture
- Icons: 192x192, 512x512 PNG + favicon.ico + apple-touch-icon

---

## Important Constraints

- **No media generation in Worker/Container**: video/audio/image generation, TTS, ffmpeg, headless Chrome, HyperFrames/Remotion and any encoding/transcoding must run outside Cloudflare (local machine or external runner). Worker only generates text reports and HTML; Container only runs the text LLM aggregation loop.
- **R2 is the media store**: generated videos, posters and subtitles go to Cloudflare R2; D1 holds only metadata (keys, status, duration). Pages read metadata and reference R2 URLs; emails link to the page and never attach video.
- **Cloudflare free tier**: Cron trigger must finish within 10ms CPU (only enqueue tasks, no I/O)
- **Queue consumer**: Up to 5-minute execution window — scrapers + aggregation run here
- **Container isolation**: `src/aggregator/aggregate.ts` and `src/aggregator/weekly-aggregate.ts` must NOT import `@cloudflare/containers` or `cloudflare:workers` — these modules don't exist in Node.js. The container server crashes on import if this is violated.
- **Container resources**: basic instance type (0.25 vCPU / 1 GiB RAM) to support Node.js Cheerio parsing and LLM agent memory requirements.
- **Container networking**: Private mode — Docker image must have all dependencies pre-installed (no runtime `npm install`/`npx` downloads).
- **Container port**: 4000 (set via `defaultPort = 4000` on AggregatorContainer DO class). Container app is defined with `defineContainer({ name: "aggregator-container", image: { dockerfile: "./Dockerfile" }, instanceType: "basic", maxInstances: 1 })` and attached through `exports.durableObject({ storage: "sqlite", container })` in `cloudflare.config.ts`; `cf deploy` currently warns that the default(legacy) container scheduling policy is deprecated.
- **Cheerio in Workers**: Requires `nodejs_compat` compatibility flag
- **Product Hunt**: Homepage HTML is Cloudflare-protected. Use Atom RSS feed at `/feed` instead
- **Hacker News**: Use official Firebase API (free, no auth, rate-limited at ~10k/hour)
- **GitHub Trending**: Server-rendered HTML, parsed with cheerio
- **DeepSeek**: Uses OpenAI-compatible API at `https://api.deepseek.com/v1`, model `deepseek-v4-flash`
