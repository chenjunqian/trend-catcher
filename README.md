# Trend Catcher (猎趋)

[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![Hono](https://img.shields.io/badge/Hono-4.x-purple)](https://hono.dev/)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers-orange)](https://workers.cloudflare.com/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Trend Catcher is an AI-powered trend aggregator for indie developers. Every day, it scrapes **Product Hunt**, **Hacker News**, and **GitHub Trending**, then uses **DeepSeek LLM** to generate bilingual (English / Chinese) summaries — so you never miss what matters in the indie dev world. Every Sunday, it synthesizes the week's daily reports into a cross-week trend overview.

---

## What You Get

| | |
|---|---|
| **Daily Reports** | Each day's top products, launches, and discussions across 3 sources, with AI-generated analysis and category tags |
| **Weekly Synthesis** | Every Sunday, a bird's-eye view of the week's trends — cross-referenced across sources |
| **Email Newsletter** | Reports delivered straight to your inbox (double opt-in, one-click unsubscribe) |
| **Web Dashboard** | Browse reports at `/reports/:date`, with cursor pagination and i18n (`?lang=en` / `?lang=zh`) |
| **Report Video** | Optional bilingual video (1K 16:9) per report, generated locally at 08:15 and served from R2 |
| **PWA** | Installable as an app with offline support |

---

## Quick Start

```bash
# 1. Clone & install
git clone https://github.com/chenjunqian/trend-catcher.git
cd trend-catcher
npm install

# 2. Configure env vars
cp .env.example .dev.vars
# Edit .dev.vars: set DEEPSEEK_API_KEY and INTERNAL_SECRET

# 3. Sign in to Cloudflare CLI and create D1 database
npx cf auth login
npx cf d1 create --name trend-catcher-db
# Copy the returned database_id into cloudflare.config.ts

# 4. Run migration & start
npm run db:migrate:local
npm run dev
```

Visit **http://localhost:8787** to see the dashboard.

---

## Usage

### View Reports

| URL | What you get |
|---|---|
| `/` | Timeline of daily + weekly reports (cursor pagination, 20 per page) |
| `/reports/2025-06-01` | Detailed bilingual (EN/ZH) daily report |
| `/reports/weekly/2026-05-25` | Weekly trend synthesis |
| `/?lang=zh` | Full UI in Chinese |

### Subscribe to Newsletter

Receive daily/weekly reports via email:

| Endpoint | Description |
|---|---|
| `POST /api/subscribe { email, lang }` | Subscribe (confirmation email sent) |
| `/confirm?token=...` | Click link in email to confirm |
| `/unsubscribe?token=...` | One-click unsubscribe |

### Trigger Pipeline (Local Dev)

```bash
curl -X POST http://localhost:8787/internal/trigger \
  -H "Authorization: Bearer your-secret"
```

### Deploy

```bash
cf workers secrets update DEEPSEEK_API_KEY --worker trend-catcher --text "$DEEPSEEK_API_KEY"
cf workers secrets update INTERNAL_SECRET --worker trend-catcher --text "$INTERNAL_SECRET"
npm run deploy
```

### Report Videos (local Bun script)

Daily/weekly videos are generated on the local machine (never in Workers/Containers) and embedded into the report pages via R2 + D1 metadata.

```bash
# One-time: create the R2 media bucket (already created for trend-catcher)
cf r2 buckets create --name trend-catcher-media

# The DSH automation task "生成趋势报告视频" runs this daily at 08:15 Asia/Shanghai
# (Sunday also weekly). Run it manually once to simulate the scheduled trigger:
bun scripts/media/generate-report-video.ts --scheduled

# Generate one report now; without --type/--date it picks the latest available daily report,
# and without --lang it generates both zh and en
bun scripts/media/generate-report-video.ts --once
bun scripts/media/generate-report-video.ts --once --type weekly   # latest weekly report
bun scripts/media/generate-report-video.ts --once --date 2026-12-20 --lang zh
```

Logs append to `logs/media.log` (gitignored; override with `MEDIA_LOG_FILE`) while per-run work files stay under `tmp/media/`. The script reads `DEEPSEEK_API_KEY` + `INTERNAL_SECRET` from `.dev.vars`, `MINIMAX_API_KEY` from the environment or `~/.zshrc.local`, prefetches real project/article images into each run's `source-images/` folder, then invokes local `dsh headless` with `/hyperframes` to render a 1280x720 16:9 video with MiniMax TTS narration (sweet female voice), real source images and code-generated 3D fallbacks, validates/upload the MP4/poster/VTT to R2 with `cf r2 objects put`, and calls `/internal/media/callback` so the report page embeds the video (text-only fallback remains when absent). DSH discovers the project skills under `.agents/skills/` automatically; `scripts/media/dsh-media.patch.yml` hides web, subagent, workflow, goal, and AGENTS.md context and restores stored DSH credentials; the script also applies the active DSH profile's `cordis.patch.yml` (from `DSH_PROFILE`, default `web`) as a later overlay, so the video agent follows the provider, model, reasoning, and auth configured in DSH, including future MiniMax Plan changes. Requires `dsh` on `PATH` (override with `DSH_BIN`). The DSH host must be running at trigger time; the automation task creates one session on first delivery and reuses it afterwards. Deploy the Worker with the media endpoints (`cf deploy`) before the first run.

Cron runs automatically at UTC 0:00 AM (8:00 AM Beijing) daily.

---

## REST API

### Newsletter

| Method | Path | Description |
|---|---|---|
| POST | `/api/subscribe` | Subscribe email (`{ email, lang }`) |
| GET | `/api/confirm` | Confirm subscription (`?token=xxx`) |
| GET | `/unsubscribe` | Unsubscribe (`?token=xxx&lang=en/zh`) |

### Internal (requires `Authorization: Bearer <INTERNAL_SECRET>`)

| Method | Path | Description |
|---|---|---|
| POST | `/internal/trigger` | Run full daily pipeline |
| POST | `/internal/aggregate` | Run LLM aggregation only |
| POST | `/internal/weekly-aggregate` | Run weekly synthesis |
| POST | `/internal/send-email` | Send daily report to all subscribers |

---

## Architecture

```
Cron Trigger (UTC 0:00 AM / 8:00 AM Beijing)
    │
    ├── Daily Path (Mon-Sat)
    │   Generator ──► Queue ──► Scrapers
    │     (D1 tasks)   (batch)   ├── Product Hunt (RSS)
    │                             ├── Hacker News (Firebase API)
    │                             └── GitHub Trending (HTML)
    │                                  │
    │                                  ▼
    │                        Container Orchestrator
    │                  (starts Firecracker VM, sends data)
    │                                  │
    │                                  ▼
    │                         Container (Node.js)
    │                      (DeepSeek LLM Agent Loop)
    │                                  │
    │                        ┌─────────┴─────────┐
    │                        ▼                   ▼
    │                  D1 Database     Cloudflare Email Send
    │                  (daily_summaries)  (to confirmed subscribers)
    │                        │
    │                        ▼
    │                Web Dashboard (Hono JSX + PWA)
    │
    └── Weekly Path (Sunday only)
        Generator ──► Queue ──► Consumer (waits for daily done)
                      (type:"weekly")    │
                                         ▼
                               Container Orchestrator
                         (reads 7 days of daily_summaries)
                                         │
                                         ▼
                                Container (Node.js)
                          (Weekly LLM Agent: synthesis only)
                                         │
                               ┌─────────┴─────────┐
                               ▼                   ▼
                         D1 weekly_summaries  Cloudflare Email Send
                               │
                               ▼
                       Web Dashboard (/reports/weekly/:date)
```

---

## Project Structure

```
trend-catcher/
├── cloudflare.config.ts       # Cloudflare CLI project config (bindings, triggers, container)
├── vite.config.mts            # Vite + Cloudflare Vite plugin bundler
├── Dockerfile
├── src/
│   ├── index.tsx              # Hono entry, queue/cron handlers, AggregatorContainer DO
│   ├── tasks/                 # Generator, consumer, scrapers
│   ├── aggregator/            # LLM setup, agent tools, daily + weekly agent loops, container orchestrator, web search
│   ├── container/             # Node.js HTTP server for Firecracker VM
│   ├── notifier/              # EmailSender interface + template builder (Cloudflare Email Send)
│   ├── routes/                # pages.tsx, api.ts, layout, home, report, newsletter, markdown renderer
│   ├── db/                    # schema.sql + query helpers
│   ├── pwa/                   # Manifest generator + tests
│   ├── i18n/                  # EN/ZH translations
│   └── utils/                 # Date formatting, HTTP fetcher
└── public/                    # Icons, SW, register-sw.js, pull-to-refresh.js
```

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Cloudflare Workers |
| Container | Cloudflare Containers (Firecracker VM) |
| Framework | Hono.js (JSX SSR) |
| Database | Cloudflare D1 (SQLite) |
| Queue | Cloudflare Queues |
| LLM | DeepSeek (`deepseek-v4-flash`, OpenAI SDK) |
| Email | Cloudflare Email Send (`bindings.sendEmail()`) |
| Media storage | Cloudflare R2 (`MEDIA` bucket) |
| CLI / build | Cloudflare CLI (`cf`) + Vite 8 / `@cloudflare/vite-plugin` 2.0 |
| Testing | Vitest (27 test files) |

---

## License

MIT © 2025
