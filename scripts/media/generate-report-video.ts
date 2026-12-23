#!/usr/bin/env bun
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import "../proxy";
import { dirname, resolve } from "node:path";
import {
  buildDshArgs,
  buildVideoPrompt,
  extractShellExport,
  formatCstDate,
  formatLogLine,
  getCstWeekStartMonday,
  getLatestWeeklyWeekStart,
  getScheduledRunDeadlineMs,
  isDeepSeekPeak,
  mediaKeys,
  parseCliArgs,
  pickLatestReportDate,
  parseDotEnv,
  resolveDshProfilePatchPath,
  toCstParts,
  withRetry,
} from "./helpers";
import type { CliOptions } from "./helpers";
import { prefetchReportImages } from "./images";

const ROOT = resolve(import.meta.dir, "../..");
const WORK_ROOT = resolve(ROOT, "tmp/media");
const DSH_MEDIA_PATCH = resolve(ROOT, "scripts/media/dsh-media.patch.yml");
const DAILY_WEEKDAY_DEADLINE = { hour: 8, minute: 52 };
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
    for (const key of ["MINIMAX_API_KEY", "MINIMAX_API_BASE"]) {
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

async function runCapture(
  cmd: string[],
  timeoutMs = 120000
): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
  let timedOut = false;
  const proc = Bun.spawn(cmd, {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);

  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  clearTimeout(timer);
  return { code, stdout, stderr, timedOut };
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

async function runDsh(
  prompt: string,
  logFile: string,
  timeoutMs: number
): Promise<{ code: number; timedOut: boolean }> {
  const dshBin = process.env.DSH_BIN || "dsh";
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const profilePatch = resolveDshProfilePatchPath();
  const patchFiles = [DSH_MEDIA_PATCH];
  const hasProfilePatch = existsSync(profilePatch);
  if (hasProfilePatch) patchFiles.push(profilePatch);
  log(
    `${hasProfilePatch ? "using" : "missing"} DSH profile patch: ${profilePatch}`
  );
  const proc = Bun.spawn(
    ["timeout", "-k", "10s", `${seconds}s`, dshBin, ...buildDshArgs(prompt, patchFiles)],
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

async function processLanguage(params: {
  type: ReportType;
  date: string;
  lang: VideoLang;
  report: InternalReportResponse;
  force: boolean;
  keep: boolean;
  timeoutMs: number;
  deadlineMs: number | null;
}): Promise<boolean> {
  const { type, date, lang, report, force, keep, deadlineMs } = params;
  const existing = (report.media ?? []).find(
    (row) => row.lang === lang && row.kind === "video"
  );
  if (existing?.status === "ready" && !force) {
    log(`${type} ${date} ${lang}: media already ready, skipping`);
    return true;
  }

  if (deadlineMs !== null) {
    const remaining = deadlineMs - Date.now();
    if (remaining < 60000) {
      log(`${type} ${date} ${lang}: off-peak deadline reached, skipping`);
      return false;
    }
  }

  const timeoutMs =
    deadlineMs !== null
      ? Math.min(params.timeoutMs, Math.max(60000, deadlineMs - Date.now() - 30000))
      : params.timeoutMs;

  const workdir = resolve(WORK_ROOT, `${type}-${date}-${lang}`);
  if (existsSync(workdir) && !keep) {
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
        lang,
        summary: report.summary,
        media: report.media ?? [],
      },
      null,
      2
    )
  );

  const imagesManifestFile = resolve(workdir, "source-images/manifest.json");
  try {
    const manifest = await prefetchReportImages({
      report,
      outputDir: resolve(workdir, "source-images"),
      logger: log,
    });
    log(
      `${type} ${date} ${lang}: prefetched ${manifest.images.length} images (${manifest.skipped.length} skipped)`
    );
  } catch (err) {
    log(`${type} ${date} ${lang}: image prefetch failed: ${errorMessage(err)}`);
    mkdirSync(resolve(workdir, "source-images"), { recursive: true });
    writeFileSync(imagesManifestFile, JSON.stringify({ images: [], skipped: [] }, null, 2));
  }

  const prompt = buildVideoPrompt({ type, date, lang, workdir, reportFile, imagesManifestFile });
  writeFileSync(resolve(workdir, "prompt.txt"), prompt);
  const dshLog = resolve(workdir, "dsh.log");
  writeFileSync(dshLog, "");

  log(
    `${type} ${date} ${lang}: starting dsh in ${workdir} (timeout ${Math.round(timeoutMs / 60000)} min, peak=${isDeepSeekPeak(Date.now())})`
  );

  const keys = mediaKeys(type, date, lang);
  try {
    const { code, timedOut } = await runDsh(prompt, dshLog, timeoutMs);
    if (code !== 0 || timedOut) {
      throw new Error(`dsh exited with code ${code}${timedOut ? " (timeout)" : ""}; see ${dshLog}`);
    }

    const outDir = resolve(workdir, "out");
    const videoFile = resolve(outDir, "video.mp4");
    const posterFile = resolve(outDir, "video.cover.jpg");
    const captionsFile = resolve(outDir, "video.vtt");
    if (!existsSync(videoFile) || statSync(videoFile).size === 0) {
      throw new Error(`missing render output: ${videoFile}`);
    }
    if (!existsSync(posterFile) || statSync(posterFile).size === 0) {
      const frame = await runCapture(
        ["ffmpeg", "-y", "-ss", "1", "-i", videoFile, "-frames:v", "1", "-q:v", "2", posterFile],
        120000
      );
      if (frame.code !== 0) {
        throw new Error(`could not generate fallback poster: ${frame.stderr.slice(0, 200)}`);
      }
    }
    for (const file of [videoFile, posterFile, captionsFile]) {
      if (!existsSync(file) || statSync(file).size === 0) {
        throw new Error(`missing render output: ${file}`);
      }
    }

    const meta = await inspectVideo(videoFile);
    if (meta.width !== 1280 || meta.height !== 720) {
      throw new Error(`video is ${meta.width}x${meta.height}, expected 1280x720 (1K 16:9)`);
    }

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
      durationSeconds: meta.durationSeconds,
    });

    log(`${type} ${date} ${lang}: embedded at ${reportPageUrl(type, date, lang)}`);
    return true;
  } catch (err) {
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
    waitSeconds: number;
    timeoutMs: number;
    deadlineMs: number | null;
  }
): Promise<boolean> {
  if (!process.env.INTERNAL_SECRET) {
    throw new Error("INTERNAL_SECRET is not set (add it to .dev.vars or the environment)");
  }
  if (!process.env.MINIMAX_API_KEY) {
    throw new Error("MINIMAX_API_KEY is not set (export it or put it in ~/.zshrc.local)");
  }

  const report = await waitForReport(type, date, opts.waitSeconds);
  let allOk = true;
  for (const lang of langs) {
    const ok = await processLanguage({
      type,
      date,
      lang,
      report,
      force: opts.force,
      keep: opts.keep,
      timeoutMs: opts.timeoutMs,
      deadlineMs: opts.deadlineMs,
    });
    if (!ok) allOk = false;
  }
  return allOk;
}

function printHelp(): void {
  console.log(`Usage:
  bun scripts/media/generate-report-video.ts --once [options]
      Run one job immediately.

  bun scripts/media/generate-report-video.ts --scheduled
      Run the scheduled job once for today's Asia/Shanghai date:
      the daily report video, plus the weekly report video on Sundays.
      Triggered by the DSH automation task at 08:15 Asia/Shanghai.

Options:
  --once                     Run one job immediately.
  --scheduled                Run the scheduled daily/weekly job once.
  --type daily|weekly        Report type for --once (default: daily).
  --date YYYY-MM-DD          Report date; weekly uses the week's Monday date.
                             When omitted, --once picks the latest available
                             report of --type from /api/timeline.
  --lang all|zh|en           Language(s) to generate (default: all).
  --force                    Regenerate even if media is already ready.
  --keep                     Keep the existing tmp/media work directory.
  --wait-seconds N           Max seconds to wait for the report to be ready (default: 900).
  --timeout-minutes N        Max minutes per language for dsh (default: 20).
  -h, --help                 Show this help.

Environment:
  INTERNAL_SECRET            Required; read from .dev.vars automatically.
  MINIMAX_API_KEY            Required; read from env or ~/.zshrc.local.
  SITE_URL                   Default: https://trendcatcher.guoshaotech.com
  R2_BUCKET_NAME             Default: trend-catcher-media
  DSH_BIN                    Default: dsh
  DSH_PROFILE                Source profile whose cordis.patch.yml supplies model config (default: web)
  DSH_HOME                   Default: ~/.dsh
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
    waitSeconds: options.waitSeconds,
    timeoutMs: options.timeoutMs,
    deadlineMs: null,
  });
}

async function runScheduledOnce(): Promise<boolean> {
  const runNow = Date.now();
  const date = formatCstDate(runNow);
  const dayOfWeek = toCstParts(runNow).dayOfWeek;
  const deadlineMs = getScheduledRunDeadlineMs(
    runNow,
    DAILY_WEEKDAY_DEADLINE.hour,
    DAILY_WEEKDAY_DEADLINE.minute
  );
  log(`log file: ${getLogFile()}`);
  log(`scheduled run started for ${date} (peak=${isDeepSeekPeak(runNow)})`);

  let allOk = true;
  try {
    const ok = await runReport("daily", date, ["zh", "en"], {
      force: false,
      keep: false,
      waitSeconds: DEFAULT_WAIT_SECONDS,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      deadlineMs,
    });
    if (!ok) allOk = false;
  } catch (err) {
    log(`daily run ${date} failed: ${errorMessage(err)}`);
    allOk = false;
  }

  if (dayOfWeek === 0) {
    const weekStart = getCstWeekStartMonday(runNow);
    try {
      log(`weekly run started for ${weekStart}`);
      const ok = await runReport("weekly", weekStart, ["zh", "en"], {
        force: false,
        keep: false,
        waitSeconds: DEFAULT_WAIT_SECONDS,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        deadlineMs: null,
      });
      if (!ok) allOk = false;
    } catch (err) {
      log(`weekly run ${weekStart} failed: ${errorMessage(err)}`);
      allOk = false;
    }
  }

  return allOk;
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
} else if (options.scheduled) {
  runScheduledOnce()
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => {
      logError(err);
      process.exit(1);
    });
} else if (options.once) {
  runOnce(options)
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((err) => {
      logError(err);
      process.exit(1);
    });
} else {
  printHelp();
  process.exit(2);
}
