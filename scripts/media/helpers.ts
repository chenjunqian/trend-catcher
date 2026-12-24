import { homedir } from "node:os";
import { resolve } from "node:path";

export const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface CliOptions {
  once: boolean;
  scheduled: boolean;
  help: boolean;
  type: "daily" | "weekly";
  date?: string;
  lang: "all" | "zh" | "en";
  force: boolean;
  keep: boolean;
  waitSeconds: number;
  timeoutMs: number;
}

export interface MediaKeys {
  video: string;
  poster: string;
  captions: string;
}

export interface NarrationScene {
  id: string;
  duration?: number;
  zh: string;
  en: string;
}

export interface NarrationPlan {
  scenes: NarrationScene[];
}

export interface SceneTiming {
  id: string;
  start: number;
  duration: number;
}

export interface VttSceneInput {
  start: number;
  duration: number;
  text: string;
  audioDuration?: number;
  subtitles?: unknown;
}

export interface SubtitleSegment {
  text: string;
  start: number;
  end: number;
}

export interface MuxAudioClip {
  id: string;
  start: number;
  duration: number;
  file: string;
}

export function toCstParts(nowMs: number) {
  const d = new Date(nowMs + CST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dayOfWeek: d.getUTCDay(),
  };
}

export function formatCstDate(nowMs: number): string {
  const p = toCstParts(nowMs);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function formatCstTimestamp(nowMs: number): string {
  const p = toCstParts(nowMs);
  const date = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  const time = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}:${String(p.second).padStart(2, "0")}`;
  return `${date} ${time} CST`;
}

export function formatLogLine(message: string, nowMs: number): string {
  return `[${formatCstTimestamp(nowMs)}] ${message}`;
}

export function getOffPeakDeadlineMs(nowMs: number, hour = 8, minute = 52): number | null {
  const p = toCstParts(nowMs);
  if (p.dayOfWeek === 0 || p.dayOfWeek === 6) return null;
  return Date.UTC(p.year, p.month - 1, p.day, hour - 8, minute, 0);
}

export function getScheduledRunDeadlineMs(nowMs: number, hour = 8, minute = 52): number | null {
  const deadlineMs = getOffPeakDeadlineMs(nowMs, hour, minute);
  return deadlineMs !== null && deadlineMs > nowMs ? deadlineMs : null;
}

export function isDeepSeekPeak(nowMs: number): boolean {
  const p = toCstParts(nowMs);
  if (p.dayOfWeek === 0 || p.dayOfWeek === 6) return false;
  const minutes = p.hour * 60 + p.minute;
  return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60);
}

export function getCstWeekStartMonday(nowMs: number): string {
  const p = toCstParts(nowMs);
  const daysSinceMonday = p.dayOfWeek === 0 ? 6 : p.dayOfWeek - 1;
  return formatCstDate(nowMs - daysSinceMonday * 24 * 60 * 60 * 1000);
}

export interface TimelineEntry {
  type: string;
  display_date: string;
  created_at?: number;
}

export function pickLatestReportDate(items: TimelineEntry[], type: "daily" | "weekly"): string | null {
  const matches = items.filter(
    (item) => item.type === type && typeof item.display_date === "string" && item.display_date.length > 0
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const byCreated = (b.created_at ?? 0) - (a.created_at ?? 0);
    if (byCreated !== 0) return byCreated;
    return b.display_date.localeCompare(a.display_date);
  });
  return matches[0].display_date;
}

export function getLatestWeeklyWeekStart(nowMs: number): string {
  const p = toCstParts(nowMs);
  const daysSinceSunday = p.dayOfWeek;
  const sundayMs = nowMs - daysSinceSunday * 24 * 60 * 60 * 1000;
  return formatCstDate(sundayMs - 6 * 24 * 60 * 60 * 1000);
}

export function mediaKeys(type: "daily" | "weekly", date: string, lang: string): MediaKeys {
  const prefix = `media/${type}/${date}/${lang}`;
  return {
    video: `${prefix}/video.mp4`,
    poster: `${prefix}/poster.jpg`,
    captions: `${prefix}/captions.vtt`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function formatSeconds(value: number): string {
  return String(normalizeSeconds(value));
}

export function parseNarrationPlan(jsonText: string): NarrationPlan {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error("narration.json is not valid JSON");
  }
  if (!isRecord(raw) || !Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    throw new Error("narration.json must contain a non-empty scenes array");
  }

  const seen = new Set<string>();
  const scenes = raw.scenes.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`narration scene #${index + 1} must be an object`);
    }
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`narration scene #${index + 1} has an invalid id`);
    }
    if (seen.has(id)) {
      throw new Error(`narration scene id "${id}" is duplicated`);
    }
    seen.add(id);

    const zh = typeof entry.zh === "string" ? entry.zh.trim() : "";
    const en = typeof entry.en === "string" ? entry.en.trim() : "";
    if (!zh || !en) {
      throw new Error(`narration scene "${id}" must have both zh and en text`);
    }

    let duration: number | undefined;
    if (entry.duration !== undefined) {
      if (typeof entry.duration !== "number" || !Number.isFinite(entry.duration) || entry.duration <= 0) {
        throw new Error(`narration scene "${id}" has an invalid duration`);
      }
      duration = entry.duration;
    }

    return { id, duration, zh, en };
  });

  return { scenes };
}

export function computeSceneTimings(params: {
  scenes: NarrationScene[];
  audioDurations: Record<string, Record<string, number>>;
  langs: string[];
  paddingSeconds?: number;
  roundSeconds?: number;
}): SceneTiming[] {
  const padding = params.paddingSeconds ?? 0.6;
  const round = params.roundSeconds ?? 0.1;
  if (params.langs.length === 0) {
    throw new Error("at least one narration language is required");
  }
  if (round <= 0) {
    throw new Error("roundSeconds must be > 0");
  }

  let cursor = 0;
  return params.scenes.map((scene) => {
    const planned = scene.duration ?? 0;
    let required = 0;
    for (const lang of params.langs) {
      const audio = params.audioDurations[lang]?.[scene.id];
      if (typeof audio !== "number" || !Number.isFinite(audio) || audio <= 0) {
        throw new Error(`missing audio duration for scene "${scene.id}" (${lang})`);
      }
      required = Math.max(required, audio + padding);
    }

    const minimum = Math.max(planned, required);
    const duration = normalizeSeconds(Math.max(round, Math.ceil(minimum / round - 1e-9) * round));
    const start = normalizeSeconds(cursor);
    cursor = start + duration;
    return { id: scene.id, start, duration };
  });
}

function readHtmlAttr(tag: string, name: string): string | null {
  const pattern = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = tag.match(pattern);
  if (!match) return null;
  return match[1] ?? match[2] ?? "";
}

function setHtmlAttr(tag: string, name: string, value: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(\\s${escaped}\\s*=\\s*)(?:"[^"]*"|'[^']*')`);
  if (pattern.test(tag)) {
    return tag.replace(pattern, `$1"${value}"`);
  }
  const closeIndex = tag.lastIndexOf(">");
  const selfClosing = /\/\s*>$/.test(tag);
  const insertIndex = selfClosing ? tag.lastIndexOf("/", closeIndex) : closeIndex;
  return `${tag.slice(0, insertIndex)} ${name}="${value}"${tag.slice(insertIndex)}`;
}

export function applySceneTimelineToIndexHtml(indexHtml: string, timings: SceneTiming[]): string {
  const timingById = new Map(timings.map((timing) => [timing.id, timing]));
  const seenHosts = new Set<string>();
  let rootFound = false;
  const total = normalizeSeconds(timings.reduce((sum, timing) => sum + timing.duration, 0));

  const updated = indexHtml.replace(/<[a-zA-Z][^<>]*>/g, (tag) => {
    const compositionId = readHtmlAttr(tag, "data-composition-id");
    if (!compositionId) return tag;

    if (compositionId === "main" && readHtmlAttr(tag, "id") === "root") {
      if (rootFound) {
        throw new Error("index.html has more than one root composition host");
      }
      rootFound = true;
      const withStart = setHtmlAttr(tag, "data-start", "0");
      return setHtmlAttr(withStart, "data-duration", formatSeconds(total));
    }

    if (readHtmlAttr(tag, "data-composition-src") === null) return tag;
    const timing = timingById.get(compositionId);
    if (!timing) {
      throw new Error(`scene host "${compositionId}" is not present in narration.json`);
    }
    if (seenHosts.has(compositionId)) {
      throw new Error(`scene host "${compositionId}" is duplicated in index.html`);
    }
    seenHosts.add(compositionId);
    const withStart = setHtmlAttr(tag, "data-start", formatSeconds(timing.start));
    return setHtmlAttr(withStart, "data-duration", formatSeconds(timing.duration));
  });

  if (!rootFound) {
    throw new Error('index.html is missing the root composition host (id="root", data-composition-id="main")');
  }
  for (const timing of timings) {
    if (!seenHosts.has(timing.id)) {
      throw new Error(`index.html is missing scene host "${timing.id}"`);
    }
  }
  return updated;
}

export function parseSubtitleSegments(raw: unknown): SubtitleSegment[] {
  let entries: unknown = raw;
  if (isRecord(raw)) {
    if (Array.isArray(raw.segments)) entries = raw.segments;
    else if (Array.isArray(raw.subtitles)) entries = raw.subtitles;
    else entries = [];
  }
  if (!Array.isArray(entries)) return [];

  const segments: SubtitleSegment[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const text = typeof entry.text === "string" ? entry.text.trim() : "";
    const begin =
      typeof entry.time_begin === "number"
        ? entry.time_begin
        : typeof entry.start === "number"
          ? entry.start
          : NaN;
    const end =
      typeof entry.time_end === "number"
        ? entry.time_end
        : typeof entry.end === "number"
          ? entry.end
          : NaN;
    if (!text || !Number.isFinite(begin) || !Number.isFinite(end)) continue;
    const start = begin / 1000;
    const stop = end / 1000;
    if (stop <= start) continue;
    segments.push({ text, start, end: stop });
  }
  return segments;
}

function stripNarrationMarkers(text: string): string {
  return text.replace(/<#\d+(?:\.\d+)?#>/g, "");
}

function splitSentences(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    current += ch;
    const next = text[i + 1];
    const strongPause = "。！？；!?;".includes(ch);
    const englishPeriod = ch === "." && (next === undefined || /\s/.test(next));
    if (strongPause || englishPeriod) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = "";
    }
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function splitOversizedChunk(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  if (/\s/.test(trimmed)) {
    const chunks: string[] = [];
    let current = "";
    for (const word of trimmed.split(/\s+/)) {
      if (!word) continue;
      if (current && current.length + 1 + word.length > maxChars) {
        chunks.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  const chunks: string[] = [];
  for (let i = 0; i < trimmed.length; i += maxChars) {
    chunks.push(trimmed.slice(i, i + maxChars));
  }
  return chunks;
}

function splitIntoCaptionCues(text: string, maxChars: number): string[] {
  const cues: string[] = [];
  for (const sentence of splitSentences(text)) {
    if (sentence.length <= maxChars) {
      cues.push(sentence);
      continue;
    }

    const clauses = sentence.match(/[^，,、：:]+[，,、：:]?\s*/g) ?? [sentence];
    let current = "";
    for (const clause of clauses) {
      const trimmed = clause.trim();
      if (!trimmed) continue;
      if (trimmed.length > maxChars) {
        if (current.trim()) {
          cues.push(current.trim());
          current = "";
        }
        cues.push(...splitOversizedChunk(trimmed, maxChars));
        continue;
      }
      if (current && (current + clause).length > maxChars) {
        cues.push(current.trim());
        current = clause;
      } else {
        current += clause;
      }
    }
    if (current.trim()) cues.push(current.trim());
  }
  return cues;
}

function speechWeight(text: string): number {
  let weight = 0;
  for (const ch of text) {
    if (/[\u3400-\u4dbf\u4e00-\u9fff]/.test(ch)) weight += 1;
    else if (/[A-Za-z0-9]/.test(ch)) weight += 0.55;
    else if (/\s/.test(ch)) weight += 0.1;
    else weight += 0.3;
  }
  return Math.max(1, weight);
}

function allocateCueTimes(
  cues: string[],
  windowStart: number,
  windowEnd: number
): Array<{ text: string; start: number; end: number }> {
  const weights = cues.map(speechWeight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = windowStart;
  return cues.map((text, index) => {
    const span = (windowEnd - windowStart) * (weights[index] / totalWeight);
    const start = cursor;
    const end = index === cues.length - 1 ? windowEnd : Math.min(windowEnd, cursor + span);
    cursor = end;
    return { text, start, end };
  });
}

function formatVttTime(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

function escapeVttText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildWebVtt(params: { scenes: VttSceneInput[]; lang: "zh" | "en" }): string {
  const maxChars = params.lang === "zh" ? 40 : 90;
  const cues: Array<{ text: string; start: number; end: number }> = [];

  for (const scene of params.scenes) {
    const speechEnd = Math.max(0, Math.min(scene.audioDuration ?? scene.duration, scene.duration));
    const segments = parseSubtitleSegments(scene.subtitles);
    if (segments.length > 0) {
      for (const segment of segments) {
        const localStart = Math.max(0, Math.min(segment.start, speechEnd));
        const localEnd = Math.max(localStart, Math.min(segment.end, speechEnd));
        if (localEnd <= localStart) continue;
        const pieces = splitIntoCaptionCues(segment.text, maxChars);
        if (pieces.length === 0) continue;
        for (const cue of allocateCueTimes(pieces, localStart, localEnd)) {
          cues.push({
            text: cue.text,
            start: scene.start + cue.start,
            end: scene.start + cue.end,
          });
        }
      }
      continue;
    }

    const pieces = splitIntoCaptionCues(stripNarrationMarkers(scene.text), maxChars);
    if (pieces.length === 0) continue;
    for (const cue of allocateCueTimes(pieces, 0, speechEnd)) {
      cues.push({
        text: cue.text,
        start: scene.start + cue.start,
        end: scene.start + cue.end,
      });
    }
  }

  cues.sort((a, b) => a.start - b.start);
  const blocks = cues.map(
    (cue, index) =>
      `${index + 1}\n${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${escapeVttText(cue.text)}`
  );
  return `WEBVTT\n\n${blocks.join("\n\n")}${blocks.length > 0 ? "\n" : ""}`;
}

export function buildFfmpegMuxArgs(params: {
  masterVideo: string;
  clips: MuxAudioClip[];
  output: string;
}): string[] {
  if (params.clips.length === 0) {
    throw new Error("at least one audio clip is required");
  }

  let expectedStart = 0;
  const filters: string[] = [];
  const labels: string[] = [];
  params.clips.forEach((clip, index) => {
    if (Math.abs(clip.start - expectedStart) > 0.001) {
      throw new Error(`audio clip "${clip.id}" is not contiguous at ${clip.start}`);
    }
    expectedStart += clip.duration;
    const slot = formatSeconds(clip.duration);
    filters.push(
      `[${index + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${slot},atrim=duration=${slot},asetpts=PTS-STARTPTS[a${index}]`
    );
    labels.push(`[a${index}]`);
  });
  filters.push(`${labels.join("")}concat=n=${params.clips.length}:v=0:a=1[narr]`);

  return [
    "ffmpeg",
    "-y",
    "-i",
    params.masterVideo,
    ...params.clips.flatMap((clip) => ["-i", clip.file]),
    "-filter_complex",
    filters.join(";"),
    "-map",
    "0:v:0",
    "-map",
    "[narr]",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-shortest",
    "-movflags",
    "+faststart",
    params.output,
  ];
}

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return result;
}

export function extractShellExport(content: string, name: string): string | null {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}=(.+)$`, "m");
  const match = content.match(pattern);
  if (!match) return null;
  let value = match[1].trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value || null;
}

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    once: false,
    scheduled: false,
    help: false,
    type: "daily",
    lang: "all",
    force: false,
    keep: false,
    waitSeconds: 900,
    timeoutMs: 20 * 60 * 1000,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--once") opts.once = true;
    else if (arg === "--scheduled") opts.scheduled = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--keep") opts.keep = true;
    else if (arg === "--type") {
      const value = argv[++i];
      if (value !== "daily" && value !== "weekly") throw new Error("--type must be daily or weekly");
      opts.type = value;
    } else if (arg === "--date") {
      const value = argv[++i];
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("--date must be YYYY-MM-DD");
      opts.date = value;
    } else if (arg === "--lang") {
      const value = argv[++i];
      if (value !== "all" && value !== "zh" && value !== "en") throw new Error("--lang must be all, zh or en");
      opts.lang = value;
    } else if (arg === "--wait-seconds") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) throw new Error("--wait-seconds must be a non-negative number");
      opts.waitSeconds = value;
    } else if (arg === "--timeout-minutes") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) throw new Error("--timeout-minutes must be > 0");
      opts.timeoutMs = Math.round(value * 60 * 1000);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

export interface BuildVideoPromptParams {
  type: "daily" | "weekly";
  date: string;
  workdir: string;
  reportFile: string;
  imagesManifestFile?: string;
}

export function narratorVoice(lang: "zh" | "en"): string {
  return lang === "zh" ? "female-shaonv" : "English_Graceful_Lady";
}

export function buildVideoPrompt(params: BuildVideoPromptParams): string {
  return buildHyperframesVideoPrompt(params);
}

export function buildDshArgs(prompt: string, patchFiles: string[]): string[] {
  return [
    "--profile",
    "headless",
    ...patchFiles.flatMap((patchFile) => ["--patch", patchFile]),
    "--permission-mode",
    "danger-full-access",
    "--approval-policy",
    "never",
    prompt,
  ];
}

export function resolveDshProfilePatchPath(
  env: Record<string, string | undefined> = process.env,
  homeDir: string = homedir()
): string {
  const dshHome = env.DSH_HOME || resolve(homeDir, ".dsh");
  const profile = env.DSH_PROFILE || "web";
  return resolve(dshHome, "profiles", profile, "cordis.patch.yml");
}

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  isSuccess: (result: T) => boolean,
  options: RetryOptions = {}
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const delayMs = Math.max(0, options.delayMs ?? 2000);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let result!: T;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    result = await operation(attempt);
    if (isSuccess(result) || attempt === attempts) return result;
    await sleep(delayMs * attempt);
  }
  return result;
}

function buildHyperframesVideoPrompt(params: BuildVideoPromptParams): string {
  const { type, date, workdir, reportFile } = params;
  const videoProject = `${workdir}/video`;
  const narrationFile = `${workdir}/narration.json`;
  const imagesManifestFile = params.imagesManifestFile ?? `${workdir}/source-images/manifest.json`;
  const targetDuration = type === "daily" ? "70-80 秒" : "100-110 秒";
  const hardMaxDuration = type === "daily" ? "90 秒" : "120 秒";
  const scenes = type === "daily" ? "3-4 个场景" : "4-6 个场景";
  const fontHint =
    "英文与数字优先使用 HyperFrames 内置字体；如必须显示中文项目名，可声明本机已安装的 '@font-face { font-family: 'Noto Sans CJK SC'; src: local('Noto Sans CJK SC'); }'（本地渲染可接受 font_face_local_only 警告）；不要引用远程字体。";

  return `/hyperframes 为 Trend Catcher 的${type === "daily" ? "日报" : "周报"} ${date} 制作一条中英文共用的视频画面。只负责在指定工作目录内制作 HyperFrames 项目并写出配音文稿；不要生成任何音频，不要渲染视频，不要上传 R2，不要调用 /internal/media/callback，不要修改 ${workdir} 以外的任何文件，不要执行 git 命令。

输入文件：${reportFile}（JSON，包含 summary.full_report_en、summary.full_report_zh、summary.site_summaries）
图片清单：${imagesManifestFile}（可能不存在或无图片；若存在，images[].path 是已下载到本地的真实项目/文章图片，含 title、sourcePage、sourceUrl）
工作目录：${workdir}
视频项目目录：${videoProject}
配音文稿：${narrationFile}（必须产出；外层脚本会根据它生成中英文配音、字幕并完成渲染）

硬性要求：
1. 工具与自动化：先运行 'npx --yes hyperframes telemetry disable'。完整按 hyperframes skill 的合同与工作流执行，但全程无人值守：不要询问用户、不要选择 storyline、不要打开或等待 preview、不要运行 preview --background、不要执行 npx hyperframes events、不要 auth login / share / publish / cloud，不要调用任何付费 HeyGen / Pro / 第三方媒体服务，不生成或添加音乐、音效、旁白音频。只使用本地渲染所需素材。
2. 中英文共用：只制作一套画面和一条时间线，中英文视频共用完全相同的画面。屏幕文字只使用项目名、数字、日期和简短英文标签，不写长句、不要出现中文句子，不要烧录字幕；不要生成 VTT 或封面。中文/英文的差异只体现在外层脚本生成的两套配音和 VTT 字幕上。
3. 规格：16:9 且精确 1280x720、30fps。HyperFrames 项目（index.html 和各 scene root）必须设置 data-width="1280" data-height="720"；目标总时长 ${targetDuration}，任何情况下不超过 ${hardMaxDuration}。可用 'npx --yes hyperframes init video --skip-skills --skill=hyperframes --non-interactive' 初始化，然后按 1280x720 调整所有 composition 尺寸；渲染时不要传 --resolution（否则会被放大）。
4. 内容：只能使用 ${reportFile} 中的事实、数字、项目名与链接，严禁编造。面向独立开发者，突出当日/当周最值得关注的产品、开源项目与搜索趋势；结构建议 ${scenes}，不要做成纯文字幻灯片。
5. 场景与时间线：
   - 场景必须严格按顺序、首尾相接、无重叠、无空隙地铺满整条时间线。index.html 的 root 为 <div id="root" data-composition-id="main" data-start="0" data-duration="..." data-width="1280" data-height="720">，root 下只放 scene host 和必要的静态背景，不要放 <audio>。
   - 每个 scene host 使用 <div id="<sceneId>" data-composition-id="<sceneId>" data-composition-src="compositions/<sceneId>.html" data-start="..." data-duration="..." data-width="1280" data-height="720" data-track-index="0" data-track-kind="graphics">；scene host 的 id 必须与 ${narrationFile} 中 scenes[].id 完全一致。
   - 外层脚本会在配音生成后按实际时长延长（不会缩短）每个 scene 的 data-duration，并重新计算 data-start 与 root data-duration。请按目标时长规划：场景动画在计划时长内完成并保持最终画面，结尾不要淡出到空画面。
6. 配音文稿 ${narrationFile}：JSON，格式 {"scenes":[{"id":"intro","duration":15,"zh":"...","en":"..."},...]}。id 使用简短的英文小写名称（如 intro、security），并与 index.html 的 scene host 保持一致。每个 scene 的 zh/en 必须一一对应、内容相同、事实/数字/顺序一致、长度相近；zh 用自然普通话，en 用自然英文；不要使用 <#0.4#> 之类的停顿标记，用标点表达停顿。duration 为计划秒数（数字），按 zh 约 4.2 字/秒、en 约 2.6 词/秒估算，取两者较大值加约 0.6 秒；所有 scene 的 duration 之和对齐目标总时长 ${targetDuration}。每个 scene 的口播控制在约 15-25 秒（日报 3-4 个场景）或约 20-30 秒（周报 4-6 个场景）。
7. 画面与图片：优先使用图片清单中的真实图片（最多选 4 张，给视频重点讲述的项目/内容配图）。把选中的本地图片复制到 ${videoProject}/assets/images/，在 HTML 中用相对路径 'assets/images/...' 引用；禁止在 composition 里使用 http(s) 图片地址或任何运行时网络请求。图片卡片旁标注项目名/来源域名，保持 16:9 版式和可读性，不拉伸、不遮挡。
   - 如果某个重点内容缺少可用图片，或清单为空/下载失败：用代码生成 3D 模型或程序化图形/动画作为替代（例如 CSS 3D、Canvas/WebGL、Three.js 等本地确定性绘制，按 hyperframes 的 hf-seek 协议或 GSAP 时间轴从时间推导画面），不要退回纯文字堆叠；禁止 AI 生图、mmx_image.py 或任何远程素材服务；除 HyperFrames 内置或自动本地化的 GSAP 等库外，不要加载其他远程脚本/字体/模型。
   - 字体：${fontHint}
   - 画面文字字号克制：正文/标签约 22-32px、标题约 48-72px（按 1280x720）；不要烧录字幕。
8. 流程：遵循 hyperframes skill：编写 index.html + compositions/*.html + assets/ → 写出 ${narrationFile} → 'npx --yes hyperframes check --json' 修复所有 error 并权衡 warning → 'npx --yes hyperframes snapshot --review' 并用 read_image 工具查看图片，至少检查一轮画面/排版/图片清晰度。不要运行 render，不要运行 npx hyperframes tts / transcribe，不要生成 VTT 或封面。
9. 完成标准：${videoProject}/index.html 与 compositions/*.html 就绪，${narrationFile} 存在且格式正确，check 无 error。最后只输出一行 JSON：{"ok":true,"videoProject":"${videoProject}","narration":"${narrationFile}"}`;
}
