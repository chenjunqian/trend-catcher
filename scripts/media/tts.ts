import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { probeDuration, runCapture } from "./exec";
import { narratorVoice, withRetry } from "./helpers";

export type NarrationLang = "zh" | "en";
export type TtsProvider = "minimax" | "kokoro";

export interface TtsConfig {
  provider: TtsProvider;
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

export function resolveTtsConfig(env: Record<string, string | undefined> = process.env): TtsConfig {
  const provider: TtsProvider = env.TTS_PROVIDER === "minimax" ? "minimax" : "kokoro";
  return {
    provider,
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

  if (config.provider === "kokoro") {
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
