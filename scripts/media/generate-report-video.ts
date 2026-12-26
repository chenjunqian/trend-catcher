#!/usr/bin/env bun
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import "../proxy";
import { dirname, resolve } from "node:path";
import {
  applySceneTimelineToIndexHtml,
  buildFfmpegMuxArgs,
  buildVideoPrompt,
  buildWebVtt,
  computeSceneTimings,
  extractShellExport,
  formatCstDate,
  formatCstTimestamp,
  formatLogLine,
  getCstWeekStartMonday,
  getNextScheduledRunMs,
  getOffPeakDeadlineMs,
  isDeepSeekPeak,
  mediaKeys,
  parseNarrationPlan,
  parseCliArgs,
  pickLatestReportDate,
  parseDotEnv,
  toCstParts,
  withRetry,
} from "./helpers";
import type { CliOptions } from "./helpers";
import { runCapture } from "./exec";
import { prefetchReportImages } from "./images";
import { resolveTtsConfig, synthesizeNarration } from "./tts";
import type { NarrationClip } from "./tts";

const ROOT = resolve(import.meta.dir, "../..");
const WORK_ROOT = resolve(ROOT, "tmp/media");
const DAILY_WEEKDAY_DEADLINE = { hour: 8, minute: 52 };
const SCHEDULE = { hour: 8, minute: 15 };
const DEFAULT_WAIT_SECONDS = 900;
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;

type ReportType = "daily" | "weekly";
type VideoLang = "zh" | "en";

interface MediaRow {
  lang: string;
  kind: string;
  status: string;
  r2_key: string;
}

interface InternalReportResponse {
  reportType: ReportType;
  reportDate: string;
  summary: {
    full_report_en?: string;
    full_report_zh?: string;
    site_summaries?: string;
    [key: string]: unknown;
  };
  media?: MediaRow[];
}

function loadLocalEnv(): void {
  const devVarsPath = resolve(ROOT, ".dev.vars");
  if (existsSync(devVarsPath)) {
    const parsed = parseDotEnv(readFileSync(devVarsPath, "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (!process.env[key]) process.env[key] = value;
    }
  }

  const zshLocal = resolve(homedir(), ".zshrc.local");
  if (existsSync(zshLocal)) {
    const content = readFileSync(zshLocal, "utf8");
    for (const key of [
      "MINIMAX_API_KEY",
      "MINIMAX_API_BASE",
      "MINIMAX_TTS_MODEL",
      "MINIMAX_VOICE_ZH",
      "MINIMAX_VOICE_EN",
      "TTS_PROVIDER",
      "EDGE_TTS_PYTHON",
      "EDGE_TTS_PROXY",
      "EDGE_VOICE_ZH",
      "EDGE_VOICE_EN",
      "EDGE_RATE_ZH",
      "EDGE_RATE_EN",
      "KOKORO_VOICE_ZH",
      "KOKORO_VOICE_EN",
    ]) {
      if (!process.env[key]) {
        const value = extractShellExport(content, key);
        if (value) process.env[key] = value;
      }
    }
  }
}

loadLocalEnv();

function getSiteUrl(): string {
  return (process.env.SITE_URL || "https://trendcatcher.guoshaotech.com").replace(/\/+$/, "");
}

function getBucket(): string {
  return process.env.R2_BUCKET_NAME || "trend-catcher-media";
}

function getLogFile(): string {
  const configured = process.env.MEDIA_LOG_FILE;
  if (configured) return resolve(ROOT, configured);
  return resolve(ROOT, "logs/media.log");
}

function appendLogText(text: string): void {
  try {
    const file = getLogFile();
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, text);
  } catch {
    return;
  }
}

function log(message: string): void {
  const line = formatLogLine(message, Date.now());
  console.log(line);
  appendLogText(`${line}\n`);
}

function logError(err: unknown): void {
  const message = `ERROR: ${errorMessage(err)}`;
  console.error(message);
  appendLogText(`${formatLogLine(message, Date.now())}\n`);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface TimelineResponse {
  items?: Array<{ type: string; display_date: string; created_at?: number }>;
}

async function fetchLatestReportDate(type: ReportType): Promise<string> {
  const res = await fetch(`${getSiteUrl()}/api/timeline`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`GET /api/timeline failed: HTTP ${res.status} ${body}`);
  }
  const data = (await res.json()) as TimelineResponse;
  const date = pickLatestReportDate(data.items ?? [], type);
  if (!date) throw new Error(`No ${type} report found in /api/timeline`);
  return date;
}

async function fetchReport(type: ReportType, date: string): Promise<InternalReportResponse | null> {
  const secret = process.env.INTERNAL_SECRET;
  if (!secret) throw new Error("INTERNAL_SECRET is not set");

  const res = await fetch(`${getSiteUrl()}/internal/reports/${type}/${date}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`GET /internal/reports/${type}/${date} failed: HTTP ${res.status} ${body}`);
  }
  return (await res.json()) as InternalReportResponse;
}

function isReportReady(report: InternalReportResponse | null): report is InternalReportResponse {
  if (!report?.summary) return false;
  const en = report.summary.full_report_en;
  const zh = report.summary.full_report_zh;
  return typeof en === "string" && en.trim().length > 0 && typeof zh === "string" && zh.trim().length > 0;
}

async function waitForReport(
  type: ReportType,
  date: string,
  waitSeconds: number
): Promise<InternalReportResponse> {
  const started = Date.now();
  const end = started + waitSeconds * 1000;
  while (true) {
    const report = await fetchReport(type, date);
    if (isReportReady(report)) return report;
    if (Date.now() >= end) {
      throw new Error(`Report ${type} ${date} not ready after ${waitSeconds}s`);
    }
    log(`report ${type} ${date} not ready yet, retrying in 15s...`);
    await Bun.sleep(Math.min(15000, Math.max(0, end - Date.now())));
  }
}

function buildPiArgs(prompt: string): string[] {
  const provider = process.env.PI_PROVIDER || "minimax-cn";
  const model = process.env.PI_MODEL || "DeepSeek-Flash";
  const thinking = process.env.PI_THINKING || "high";
  const skillNames = ["hyperframes", "hyperframes-cli", "hyperframes-registry", "media-use", "minimax-media"];
  const skills = skillNames.map((name) => resolve(ROOT, `.agents/skills/${name}`));

  const args = [
    "--print",
    "--approve",
    "--no-context-files",
    "--provider",
    provider,
    "--model",
    model,
    "--thinking",
    thinking,
    "--tools",
    "read,bash,edit,write,grep,find,ls",
  ];
  for (const skill of skills) args.push("--skill", skill);
  args.push(prompt);
  return args;
}

async function runPi(
  prompt: string,
  logFile: string,
  timeoutMs: number
): Promise<{ code: number; timedOut: boolean }> {
  const piBin = process.env.PI_BIN || "pi";
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const proc = Bun.spawn(
    ["timeout", "-k", "10s", `${seconds}s`, piBin, ...buildPiArgs(prompt)],
    {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    }
  );

  const pump = async (stream: ReadableStream<Uint8Array> | null) => {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (text) {
        appendFileSync(logFile, text);
        appendLogText(text);
        process.stdout.write(text);
      }
    }
  };

  await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
  const code = await proc.exited;
  const timedOut = code === 124 || code === 137;
  return { code, timedOut };
}

async function inspectVideo(file: string): Promise<{
  width: number;
  height: number;
  durationSeconds: number | null;
}> {
  const dims = await runCapture(
    [
      "ffprobe",
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=s=x:p=0",
      file,
    ],
    60000
  );
  if (dims.code !== 0) {
    throw new Error(`ffprobe failed for ${file}: ${dims.stderr.slice(0, 200)}`);
  }
  const [width, height] = dims.stdout.trim().split("x").map(Number);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new Error(`could not read video dimensions: ${dims.stdout}`);
  }

  const dur = await runCapture(
    [
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      file,
    ],
    60000
  );
  const parsed = dur.code === 0 ? Number(dur.stdout.trim()) : NaN;
  return {
    width,
    height,
    durationSeconds: Number.isFinite(parsed) ? Math.round(parsed) : null,
  };
}

async function uploadObject(key: string, file: string, contentType: string): Promise<void> {
  const cfBin = process.env.CF_BIN || "cf";
  const res = await withRetry(
    () =>
      runCapture(
        [
          cfBin,
          "r2",
          "objects",
          "put",
          key,
          "--bucket-name",
          getBucket(),
          "--file",
          file,
          "--content-type",
          contentType,
        ],
        300000
      ),
    (result) => result.code === 0
  );
  if (res.code !== 0) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 400);
    throw new Error(`cf r2 objects put ${key} failed: ${detail}`);
  }
  log(`uploaded ${key}`);
}

async function postCallback(payload: Record<string, unknown>): Promise<void> {
  const secret = process.env.INTERNAL_SECRET;
  if (!secret) throw new Error("INTERNAL_SECRET is not set");

  const result = await withRetry(
    async () => {
      try {
        const res = await fetch(`${getSiteUrl()}/internal/media/callback`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secret}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) {
          const body = (await res.text()).slice(0, 300);
          return { ok: false, error: `POST /internal/media/callback failed: HTTP ${res.status} ${body}` };
        }
        return { ok: true, error: "" };
      } catch (err) {
        return { ok: false, error: `POST /internal/media/callback failed: ${errorMessage(err)}` };
      }
    },
    (attempt) => attempt.ok
  );
  if (!result.ok) {
    throw new Error(result.error);
  }
}

function reportPageUrl(type: ReportType, date: string, lang: VideoLang): string {
  const path = type === "daily" ? `/reports/${date}` : `/reports/weekly/${date}`;
  return `${getSiteUrl()}${path}?lang=${lang}`;
}

function isLanguageReady(media: MediaRow[] | undefined, lang: VideoLang): boolean {
  return (media ?? []).some((row) => row.lang === lang && row.kind === "video" && row.status === "ready");
}

function parseCheckOk(stdout: string): boolean {
  try {
    const parsed = JSON.parse(stdout) as { ok?: unknown };
    return parsed.ok === true;
  } catch {
    return false;
  }
}

async function processReport(params: {
  type: ReportType;
  date: string;
  langs: VideoLang[];
  report: InternalReportResponse;
  force: boolean;
  keep: boolean;
  reuse: boolean;
  timeoutMs: number;
  deadlineMs: number | null;
}): Promise<boolean> {
  const { type, date, langs, report, force, keep, reuse, deadlineMs } = params;
  const pendingLangs = langs.filter((lang) => {
    if (isLanguageReady(report.media, lang) && !force) {
      log(`${type} ${date} ${lang}: media already ready, skipping`);
      return false;
    }
    return true;
  });
  if (pendingLangs.length === 0) return true;

  if (deadlineMs !== null && deadlineMs - Date.now() < 60000) {
    log(`${type} ${date}: off-peak deadline reached, skipping`);
    return false;
  }

  const timeoutMs =
    deadlineMs !== null
      ? Math.min(params.timeoutMs, Math.max(60000, deadlineMs - Date.now() - 30000))
      : params.timeoutMs;

  const workdir = resolve(WORK_ROOT, `${type}-${date}`);
  const narrationFile = resolve(workdir, "narration.json");
  const videoProject = resolve(workdir, "video");
  const indexPath = resolve(videoProject, "index.html");
  const reuseExisting =
    reuse &&
    existsSync(narrationFile) &&
    statSync(narrationFile).size > 0 &&
    existsSync(indexPath);
  if (existsSync(workdir) && !keep && !reuseExisting) {
    rmSync(workdir, { recursive: true, force: true });
  }
  mkdirSync(workdir, { recursive: true });

  const reportFile = resolve(workdir, "report.json");
  writeFileSync(
    reportFile,
    JSON.stringify(
      {
        reportType: type,
        reportDate: date,
        summary: report.summary,
        media: report.media ?? [],
      },
      null,
      2
    )
  );

  const imagesManifestFile = resolve(workdir, "source-images/manifest.json");
  let runError: Error | null = null;
  if (reuseExisting) {
    log(`${type} ${date}: reusing existing workdir ${workdir}`);
  } else {
    try {
      const manifest = await prefetchReportImages({
        report,
        outputDir: resolve(workdir, "source-images"),
        logger: log,
      });
      log(
        `${type} ${date}: prefetched ${manifest.images.length} images (${manifest.skipped.length} skipped)`
      );
    } catch (err) {
      log(`${type} ${date}: image prefetch failed: ${errorMessage(err)}`);
      mkdirSync(resolve(workdir, "source-images"), { recursive: true });
      writeFileSync(imagesManifestFile, JSON.stringify({ images: [], skipped: [] }, null, 2));
    }

    const prompt = buildVideoPrompt({ type, date, workdir, reportFile, imagesManifestFile });
    writeFileSync(resolve(workdir, "prompt.txt"), prompt);
    const piLog = resolve(workdir, "pi.log");
    writeFileSync(piLog, "");

    log(
      `${type} ${date}: starting shared pi in ${workdir} (timeout ${Math.round(timeoutMs / 60000)} min, peak=${isDeepSeekPeak(Date.now())})`
    );
    const { code, timedOut } = await runPi(prompt, piLog, timeoutMs);
    if (code !== 0 || timedOut) {
      runError = new Error(`pi exited with code ${code}${timedOut ? " (timeout)" : ""}; see ${piLog}`);
    }
  }

  try {
    if (runError) throw runError;

    if (!existsSync(narrationFile) || statSync(narrationFile).size === 0) {
      throw new Error(`missing narration plan: ${narrationFile}`);
    }
    const plan = parseNarrationPlan(readFileSync(narrationFile, "utf8"));
    if (!existsSync(indexPath)) {
      throw new Error(`missing HyperFrames composition: ${indexPath}`);
    }

    const ttsConfig = resolveTtsConfig();
    const clipsByLang = new Map<VideoLang, Map<string, NarrationClip>>();
    const audioDurations: Record<string, Record<string, number>> = {};
    let totalTtsCny = 0;
    for (const lang of langs) {
      const langDir = resolve(videoProject, "assets/narration", lang);
      const byScene = new Map<string, NarrationClip>();
      audioDurations[lang] = {};
      for (const scene of plan.scenes) {
        const clip = await synthesizeNarration({
          text: scene[lang],
          lang,
          id: scene.id,
          outDir: langDir,
          config: ttsConfig,
          rootDir: ROOT,
          log,
        });
        byScene.set(scene.id, clip);
        audioDurations[lang][scene.id] = clip.durationSeconds;
        if (clip.estimatedCny !== null) totalTtsCny += clip.estimatedCny;
      }
      clipsByLang.set(lang, byScene);
    }
    if (totalTtsCny > 0) {
      log(`${type} ${date}: narration TTS estimated cost CNY ${totalTtsCny.toFixed(4)}`);
    }

    const timings = computeSceneTimings({
      scenes: plan.scenes,
      audioDurations,
      langs,
      paddingSeconds: 0.6,
      roundSeconds: 0.1,
    });
    const totalDuration = timings.reduce((sum, timing) => sum + timing.duration, 0);
    const updatedIndex = applySceneTimelineToIndexHtml(readFileSync(indexPath, "utf8"), timings);
    writeFileSync(indexPath, updatedIndex);
    writeFileSync(
      resolve(workdir, "timeline.json"),
      JSON.stringify({ duration: totalDuration, scenes: timings, langs }, null, 2)
    );
    log(
      `${type} ${date}: shared timeline ${totalDuration.toFixed(1)}s across ${timings.length} scenes`
    );
    const hardMaxDuration = type === "daily" ? 90 : 120;
    if (totalDuration > hardMaxDuration) {
      log(
        `${type} ${date}: WARN shared timeline ${totalDuration.toFixed(1)}s exceeds the ${hardMaxDuration}s target`
      );
    }

    const check = await runCapture(
      ["npx", "--yes", "hyperframes", "check", videoProject, "--json"],
      180000,
      { cwd: ROOT }
    );
    if (check.code !== 0 || !parseCheckOk(check.stdout)) {
      const detail = (check.stderr || check.stdout).trim().slice(-400);
      throw new Error(`hyperframes check failed: ${detail}`);
    }

    const outDir = resolve(workdir, "out");
    mkdirSync(outDir, { recursive: true });
    const masterFile = resolve(outDir, "master.mp4");
    log(`${type} ${date}: rendering shared visual master...`);
    const render = await runCapture(
      ["npx", "--yes", "hyperframes", "render", videoProject, "--output", masterFile],
      15 * 60 * 1000,
      { cwd: ROOT }
    );
    if (
      render.code !== 0 ||
      render.timedOut ||
      !existsSync(masterFile) ||
      statSync(masterFile).size === 0
    ) {
      const detail = (render.stderr || render.stdout).trim().slice(-400);
      throw new Error(`hyperframes render failed: ${detail}`);
    }

    const meta = await inspectVideo(masterFile);
    if (meta.width !== 1280 || meta.height !== 720) {
      throw new Error(`video is ${meta.width}x${meta.height}, expected 1280x720 (1K 16:9)`);
    }

    const posterFile = resolve(outDir, "poster.jpg");
    const frame = await runCapture(
      ["ffmpeg", "-y", "-ss", "1", "-i", masterFile, "-frames:v", "1", "-q:v", "2", posterFile],
      120000,
      { cwd: ROOT }
    );
    if (frame.code !== 0 || !existsSync(posterFile) || statSync(posterFile).size === 0) {
      throw new Error(`could not generate poster: ${frame.stderr.slice(0, 200)}`);
    }

    let allOk = true;
    for (const lang of pendingLangs) {
      const keys = mediaKeys(type, date, lang);
      try {
        const byScene = clipsByLang.get(lang);
        if (!byScene) throw new Error(`missing narration clips for ${lang}`);

        const langOutDir = resolve(outDir, lang);
        mkdirSync(langOutDir, { recursive: true });
        const videoFile = resolve(langOutDir, "video.mp4");
        const captionsFile = resolve(langOutDir, "captions.vtt");

        const clips = timings.map((timing) => {
          const clip = byScene.get(timing.id);
          if (!clip) throw new Error(`missing narration clip for scene "${timing.id}" (${lang})`);
          return {
            id: timing.id,
            start: timing.start,
            duration: timing.duration,
            file: clip.file,
          };
        });
        const mux = await runCapture(
          buildFfmpegMuxArgs({ masterVideo: masterFile, clips, output: videoFile }),
          300000,
          { cwd: ROOT }
        );
        if (mux.code !== 0 || !existsSync(videoFile) || statSync(videoFile).size === 0) {
          const detail = (mux.stderr || mux.stdout).trim().slice(-400);
          throw new Error(`ffmpeg mux failed: ${detail}`);
        }

        const vttScenes = timings.map((timing) => {
          const scene = plan.scenes.find((entry) => entry.id === timing.id);
          if (!scene) throw new Error(`missing narration text for scene "${timing.id}"`);
          const clip = byScene.get(timing.id);
          let subtitles: unknown;
          if (clip?.subtitleFile && existsSync(clip.subtitleFile)) {
            try {
              subtitles = JSON.parse(readFileSync(clip.subtitleFile, "utf8"));
            } catch {
              subtitles = undefined;
            }
          }
          return {
            start: timing.start,
            duration: timing.duration,
            audioDuration: clip?.durationSeconds,
            text: scene[lang],
            subtitles,
          };
        });
        writeFileSync(captionsFile, buildWebVtt({ scenes: vttScenes, lang }));

        await uploadObject(keys.video, videoFile, "video/mp4");
        await uploadObject(keys.poster, posterFile, "image/jpeg");
        await uploadObject(keys.captions, captionsFile, "text/vtt");
        await postCallback({
          reportType: type,
          reportDate: date,
          lang,
          kind: "video",
          status: "ready",
          r2Key: keys.video,
          posterR2Key: keys.poster,
          captionsR2Key: keys.captions,
          durationSeconds: meta.durationSeconds ?? Math.round(totalDuration),
        });
        log(`${type} ${date} ${lang}: embedded at ${reportPageUrl(type, date, lang)}`);
      } catch (err) {
        allOk = false;
        const message = errorMessage(err);
        log(`${type} ${date} ${lang}: failed: ${message}`);
        try {
          await postCallback({
            reportType: type,
            reportDate: date,
            lang,
            kind: "video",
            status: "failed",
            r2Key: keys.video,
            errorMessage: message.slice(0, 800),
          });
        } catch (callbackErr) {
          log(`${type} ${date} ${lang}: failed to report failure status: ${errorMessage(callbackErr)}`);
        }
      }
    }
    return allOk;
  } catch (err) {
    const message = errorMessage(err);
    log(`${type} ${date}: shared media failed: ${message}`);
    for (const lang of pendingLangs) {
      const keys = mediaKeys(type, date, lang);
      try {
        await postCallback({
          reportType: type,
          reportDate: date,
          lang,
          kind: "video",
          status: "failed",
          r2Key: keys.video,
          errorMessage: message.slice(0, 800),
        });
      } catch (callbackErr) {
        log(`${type} ${date} ${lang}: failed to report failure status: ${errorMessage(callbackErr)}`);
      }
    }
    return false;
  }
}

async function runReport(
  type: ReportType,
  date: string,
  langs: VideoLang[],
  opts: {
    force: boolean;
    keep: boolean;
    reuse: boolean;
    waitSeconds: number;
    timeoutMs: number;
    deadlineMs: number | null;
  }
): Promise<boolean> {
  if (!process.env.INTERNAL_SECRET) {
    throw new Error("INTERNAL_SECRET is not set (add it to .dev.vars or the environment)");
  }
  const ttsConfig = resolveTtsConfig();
  if (ttsConfig.provider === "minimax" && !process.env.MINIMAX_API_KEY) {
    throw new Error(
      "MINIMAX_API_KEY is not set (export it or put it in ~/.zshrc.local, or unset TTS_PROVIDER to use Edge TTS)"
    );
  }

  const report = await waitForReport(type, date, opts.waitSeconds);
  return processReport({
    type,
    date,
    langs,
    report,
    force: opts.force,
    keep: opts.keep,
    reuse: opts.reuse,
    timeoutMs: opts.timeoutMs,
    deadlineMs: opts.deadlineMs,
  });
}

function printHelp(): void {
  console.log(`Usage:
  bun scripts/media/generate-report-video.ts
      Scheduler mode: runs every day at 08:15 Asia/Shanghai (daily report).
      On Sundays it also runs the weekly report (week ending that day).

  bun scripts/media/generate-report-video.ts --once [options]
      Run one job immediately.

Options:
  --once                     Run once instead of starting the scheduler.
  --type daily|weekly        Report type for --once (default: daily).
  --date YYYY-MM-DD          Report date; weekly uses the week's Monday date.
                             When omitted, --once picks the latest available
                             report of --type from /api/timeline.
  --lang all|zh|en           Language(s) to generate (default: all).
                             One shared visual master is rendered; each
                             language gets its own narration and subtitles.
  --force                    Regenerate even if media is already ready.
  --keep                     Keep the existing tmp/media work directory.
  --reuse                    Reuse the existing work directory (skip pi authoring)
                             for re-synthesis, timeline refresh and re-render.
  --wait-seconds N           Max seconds to wait for the report to be ready (default: 900).
  --timeout-minutes N        Max minutes for the shared pi authoring run (default: 20).
  -h, --help                 Show this help.

Environment:
  INTERNAL_SECRET            Required; read from .dev.vars automatically.
  MINIMAX_API_KEY            Required when TTS_PROVIDER=minimax.
  TTS_PROVIDER               edge (default, free Edge neural TTS), kokoro or minimax.
  MINIMAX_TTS_MODEL          Default: speech-2.8-hd (use speech-2.8-turbo to save 43%).
  MINIMAX_VOICE_ZH           Default: female-shaonv
  MINIMAX_VOICE_EN           Default: English_Graceful_Lady
  EDGE_VOICE_ZH              Default: zh-CN-XiaoxiaoNeural
  EDGE_VOICE_EN              Default: en-US-AriaNeural
  EDGE_RATE_ZH               Default: +8%
  EDGE_RATE_EN               Default: +6%
  EDGE_TTS_PYTHON            Python 3 with edge-tts (auto-detects ~/.venvs/edge-tts/bin/python).
  EDGE_TTS_PROXY             Optional proxy for Edge TTS (falls back to HTTPS_PROXY/HTTP_PROXY).
  KOKORO_VOICE_ZH            Default: zf_xiaobei
  KOKORO_VOICE_EN            Default: af_heart
  HYPERFRAMES_PYTHON         Python 3.10+ with kokoro-onnx and soundfile for kokoro
                             (auto-detects ~/.venvs/kokoro/bin/python when present).
  SITE_URL                   Default: https://trendcatcher.guoshaotech.com
  R2_BUCKET_NAME             Default: trend-catcher-media
  PI_PROVIDER                Default: minimax-cn
  PI_MODEL                   Default: DeepSeek-Flash
  PI_THINKING                Default: high
  PI_BIN                     Default: pi
  CF_BIN                     Default: cf
  MEDIA_LOG_FILE             Default: logs/media.log (relative to project root; gitignored)`);
}

async function runOnce(options: CliOptions): Promise<boolean> {
  const now = Date.now();
  const type = options.type;
  let date = options.date;
  if (!date) {
    date = await fetchLatestReportDate(type);
    log(`latest ${type} report: ${date}`);
  }
  const langs: VideoLang[] =
    options.lang === "all" ? ["zh", "en"] : [options.lang];

  log(`log file: ${getLogFile()}`);
  log(`once: type=${type} date=${date} langs=${langs.join(",")}`);
  if (isDeepSeekPeak(now)) {
    log("WARN: current time is inside DeepSeek peak pricing; LLM calls will cost double");
  }
  return runReport(type, date, langs, {
    force: options.force,
    keep: options.keep,
    reuse: options.reuse,
    waitSeconds: options.waitSeconds,
    timeoutMs: options.timeoutMs,
    deadlineMs: null,
  });
}

async function runScheduler(): Promise<void> {
  log(`log file: ${getLogFile()}`);
  log(
    `scheduler started: daily at ${String(SCHEDULE.hour).padStart(2, "0")}:${String(SCHEDULE.minute).padStart(2, "0")} CST; Sunday also runs weekly`
  );

  while (true) {
    const now = Date.now();
    const next = getNextScheduledRunMs(now, SCHEDULE.hour, SCHEDULE.minute);
    log(`next run: ${formatCstTimestamp(next)} (in ${Math.ceil((next - now) / 60000)} min)`);

    while (Date.now() < next) {
      await Bun.sleep(Math.min(30000, Math.max(0, next - Date.now())));
    }

    const runNow = Date.now();
    const date = formatCstDate(runNow);
    const dayOfWeek = toCstParts(runNow).dayOfWeek;
    const deadlineMs = getOffPeakDeadlineMs(
      runNow,
      DAILY_WEEKDAY_DEADLINE.hour,
      DAILY_WEEKDAY_DEADLINE.minute
    );

    try {
      log(`daily run started for ${date} (peak=${isDeepSeekPeak(runNow)})`);
      await runReport("daily", date, ["zh", "en"], {
        force: false,
        keep: false,
        reuse: false,
        waitSeconds: DEFAULT_WAIT_SECONDS,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        deadlineMs,
      });
    } catch (err) {
      log(`daily run ${date} failed: ${errorMessage(err)}`);
    }

    if (dayOfWeek === 0) {
      const weekStart = getCstWeekStartMonday(runNow);
      try {
        log(`weekly run started for ${weekStart}`);
        await runReport("weekly", weekStart, ["zh", "en"], {
          force: false,
          keep: false,
          reuse: false,
          waitSeconds: DEFAULT_WAIT_SECONDS,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          deadlineMs: null,
        });
      } catch (err) {
        log(`weekly run ${weekStart} failed: ${errorMessage(err)}`);
      }
    }
  }
}

let options: CliOptions;
try {
  options = parseCliArgs(process.argv.slice(2));
} catch (err) {
  logError(err);
  console.error("Run with --help for usage.");
  process.exit(2);
}

if (options.help) {
  printHelp();
} else if (options.once) {
  runOnce(options)
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => {
      logError(err);
      process.exit(1);
    });
} else {
  runScheduler().catch((err) => {
    logError(err);
    process.exit(1);
  });
}
