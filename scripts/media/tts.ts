import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { probeDuration, runCapture } from "./exec";
import { narratorVoice, withRetry } from "./helpers";

export type NarrationLang = "zh" | "en";
export type TtsProvider = "edge" | "minimax" | "kokoro";

export interface TtsConfig {
  provider: TtsProvider;
  edgePython: string;
  edgeVoices: Record<NarrationLang, string>;
  edgeRates: Record<NarrationLang, string>;
  minimaxModel: string;
  minimaxVoices: Record<NarrationLang, string>;
  kokoroVoices: Record<NarrationLang, string>;
}

export interface MinimaxTtsResult {
  usageCharacters: number | null;
  estimatedCny: number | null;
  audioLengthMs: number | null;
}

export interface NarrationClip {
  file: string;
  subtitleFile: string | null;
  durationSeconds: number;
  usageCharacters: number | null;
  estimatedCny: number | null;
}

function resolveProvider(value: string | undefined): TtsProvider {
  if (value === "minimax" || value === "kokoro") return value;
  return "edge";
}

export function resolveTtsConfig(env: Record<string, string | undefined> = process.env): TtsConfig {
  const provider: TtsProvider = resolveProvider(env.TTS_PROVIDER);
  return {
    provider,
    edgePython: env.EDGE_TTS_PYTHON || "",
    edgeVoices: {
      zh: env.EDGE_VOICE_ZH || "zh-CN-XiaoxiaoNeural",
      en: env.EDGE_VOICE_EN || "en-US-AriaNeural",
    },
    edgeRates: {
      zh: env.EDGE_RATE_ZH || "+8%",
      en: env.EDGE_RATE_EN || "+6%",
    },
    minimaxModel: env.MINIMAX_TTS_MODEL || "speech-2.8-hd",
    minimaxVoices: {
      zh: env.MINIMAX_VOICE_ZH || narratorVoice("zh"),
      en: env.MINIMAX_VOICE_EN || narratorVoice("en"),
    },
    kokoroVoices: {
      zh: env.KOKORO_VOICE_ZH || "zf_xiaobei",
      en: env.KOKORO_VOICE_EN || "af_heart",
    },
  };
}

export function buildEdgeTtsArgs(params: {
  pythonBin: string;
  textFile: string;
  audioFile: string;
  subtitlesFile: string;
  voice: string;
  rate: string;
  proxy?: string;
}): string[] {
  return [
    params.pythonBin,
    "-m",
    "edge_tts",
    "--voice",
    params.voice,
    `--rate=${params.rate}`,
    "--file",
    params.textFile,
    "--write-media",
    params.audioFile,
    "--write-subtitles",
    params.subtitlesFile,
    "--no-progress",
    ...(params.proxy ? ["--proxy", params.proxy] : []),
  ];
}

function parseSrtTimestamp(value: string): number | null {
  const match = value.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4].padEnd(3, "0");
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + Number(fraction);
}

export function parseSrtSubtitles(content: string): {
  segments: Array<{ text: string; start: number; end: number }>;
} {
  const segments: Array<{ text: string; start: number; end: number }> = [];
  const blocks = content.replace(/\r\n/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length < 3) continue;
    const timing = lines[1].split(/-->/);
    if (timing.length !== 2) continue;
    const start = parseSrtTimestamp(timing[0]);
    const end = parseSrtTimestamp(timing[1]);
    if (start === null || end === null || end <= start) continue;
    const text = lines.slice(2).join(" ").trim();
    if (!text) continue;
    segments.push({ text, start, end });
  }
  return { segments };
}

function resolveEdgePython(config: TtsConfig): string {
  if (config.edgePython) return config.edgePython;
  const defaultEdgePython = resolve(homedir(), ".venvs/edge-tts/bin/python");
  if (existsSync(defaultEdgePython)) return defaultEdgePython;
  return "python3";
}

function resolveEdgeProxy(): string | undefined {
  const proxy = process.env.EDGE_TTS_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  return proxy ? proxy : undefined;
}

export function buildMinimaxTtsArgs(params: {
  pythonBin: string;
  scriptPath: string;
  textFile: string;
  audioFile: string;
  lang: NarrationLang;
  voice: string;
  model: string;
}): string[] {
  return [
    params.pythonBin,
    params.scriptPath,
    "-f",
    params.textFile,
    "-o",
    params.audioFile,
    "--model",
    params.model,
    "--voice",
    params.voice,
    "--lang",
    params.lang === "zh" ? "Chinese" : "English",
    "--normalize",
    "basic",
    "--format",
    "mp3",
    "--subtitle",
    "--json",
  ];
}

export function buildKokoroTtsArgs(params: {
  textFile: string;
  audioFile: string;
  lang: NarrationLang;
  voice: string;
}): string[] {
  return [
    "npx",
    "--yes",
    "hyperframes",
    "tts",
    "--text-file",
    params.textFile,
    "--voice",
    params.voice,
    "--lang",
    params.lang === "zh" ? "zh" : "en-us",
    "-o",
    params.audioFile,
    "--json",
  ];
}

function findJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const candidates = [trimmed, ...trimmed.split(/\r?\n/).reverse()];
  for (const candidate of candidates) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end <= start) continue;
    try {
      const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function parseMinimaxTtsResult(stdout: string): MinimaxTtsResult {
  const parsed = findJsonObject(stdout);
  const readNumber = (key: string): number | null => {
    const value = parsed?.[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  return {
    usageCharacters: readNumber("usage_characters"),
    estimatedCny: readNumber("estimated_cny"),
    audioLengthMs: readNumber("audio_length_ms"),
  };
}

function captureFailure(label: string, result: { code: number; stdout: string; stderr: string; timedOut: boolean }): Error {
  const detail = (result.stderr || result.stdout).trim().slice(-400);
  return new Error(
    `${label} failed${result.timedOut ? " (timeout)" : ""} with exit ${result.code}: ${detail || "no output"}`
  );
}

export async function synthesizeNarration(params: {
  text: string;
  lang: NarrationLang;
  id: string;
  outDir: string;
  config: TtsConfig;
  rootDir: string;
  log?: (message: string) => void;
}): Promise<NarrationClip> {
  const { text, lang, id, outDir, config, rootDir, log } = params;
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error(`invalid narration scene id: ${id}`);
  }
  const textValue = text.trim();
  if (!textValue) {
    throw new Error(`empty narration for scene "${id}" (${lang})`);
  }

  mkdirSync(outDir, { recursive: true });
  const textFile = resolve(outDir, `scene-${id}.txt`);
  writeFileSync(textFile, textValue);
  const extension = config.provider === "kokoro" ? "wav" : "mp3";
  const audioFile = resolve(outDir, `scene-${id}.${extension}`);

  let minimaxResult: MinimaxTtsResult = {
    usageCharacters: null,
    estimatedCny: null,
    audioLengthMs: null,
  };

  if (config.provider === "edge") {
    writeFileSync(textFile, textValue.replace(/<#\d+(?:\.\d+)?#>/g, ""));
    const srtFile = resolve(outDir, `scene-${id}.srt`);
    const args = buildEdgeTtsArgs({
      pythonBin: resolveEdgePython(config),
      textFile,
      audioFile,
      subtitlesFile: srtFile,
      voice: config.edgeVoices[lang],
      rate: config.edgeRates[lang],
      proxy: resolveEdgeProxy(),
    });
    const result = await withRetry(
      () => runCapture(args, 5 * 60 * 1000, { cwd: rootDir }),
      (attempt) => attempt.code === 0 && existsSync(audioFile)
    );
    if (result.code !== 0 || !existsSync(audioFile)) {
      throw captureFailure(`edge tts (${lang}/${id})`, result);
    }
    const subtitleFile = resolve(outDir, `scene-${id}.subtitles.json`);
    if (existsSync(srtFile) && statSync(srtFile).size > 0) {
      const parsed = parseSrtSubtitles(readFileSync(srtFile, "utf8"));
      writeFileSync(subtitleFile, JSON.stringify(parsed));
    }
  } else if (config.provider === "kokoro") {
    const textForKokoro = textValue.replace(/<#\d+(?:\.\d+)?#>/g, "");
    writeFileSync(textFile, textForKokoro);
    const args = buildKokoroTtsArgs({
      textFile,
      audioFile,
      lang,
      voice: config.kokoroVoices[lang],
    });
    const env: Record<string, string | undefined> = { ...process.env };
    if (!env.HYPERFRAMES_PYTHON) {
      const defaultKokoroPython = resolve(homedir(), ".venvs/kokoro/bin/python");
      if (existsSync(defaultKokoroPython)) env.HYPERFRAMES_PYTHON = defaultKokoroPython;
    }
    const result = await withRetry(
      () => runCapture(args, 5 * 60 * 1000, { cwd: rootDir, env }),
      (attempt) => attempt.code === 0 && existsSync(audioFile)
    );
    if (result.code !== 0 || !existsSync(audioFile)) {
      throw captureFailure(`kokoro tts (${lang}/${id})`, result);
    }
  } else {
    const scriptPath = resolve(rootDir, ".agents/skills/minimax-media/scripts/mmx_tts.py");
    const args = buildMinimaxTtsArgs({
      pythonBin: process.env.PYTHON_BIN || "python3",
      scriptPath,
      textFile,
      audioFile,
      lang,
      voice: config.minimaxVoices[lang],
      model: config.minimaxModel,
    });
    const result = await withRetry(
      () => runCapture(args, 3 * 60 * 1000, { cwd: rootDir }),
      (attempt) => attempt.code === 0 && existsSync(audioFile)
    );
    if (result.code !== 0 || !existsSync(audioFile)) {
      throw captureFailure(`minimax tts (${lang}/${id})`, result);
    }
    minimaxResult = parseMinimaxTtsResult(result.stdout);
  }

  const subtitleFile = resolve(outDir, `scene-${id}.subtitles.json`);
  const hasSubtitles = existsSync(subtitleFile) && statSync(subtitleFile).size > 0;
  let durationSeconds = await probeDuration(audioFile);
  if (durationSeconds === null && minimaxResult.audioLengthMs !== null) {
    durationSeconds = minimaxResult.audioLengthMs / 1000;
  }
  if (durationSeconds === null || durationSeconds <= 0) {
    throw new Error(`could not read narration duration for scene "${id}" (${lang})`);
  }

  if (log) {
    const cost = minimaxResult.estimatedCny;
    const usage = minimaxResult.usageCharacters;
    log(
      `tts ${lang}/${id}: ${durationSeconds.toFixed(2)}s${usage !== null ? `, ${usage} characters` : ""}${cost !== null ? `, CNY ${cost.toFixed(4)}` : ""}`
    );
  }

  return {
    file: audioFile,
    subtitleFile: hasSubtitles ? subtitleFile : null,
    durationSeconds,
    usageCharacters: minimaxResult.usageCharacters,
    estimatedCny: minimaxResult.estimatedCny,
  };
}
