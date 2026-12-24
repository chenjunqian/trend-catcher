import { describe, it, expect } from "vitest";
import {
  buildKokoroTtsArgs,
  buildMinimaxTtsArgs,
  parseMinimaxTtsResult,
  resolveTtsConfig,
} from "./tts";

describe("resolveTtsConfig", () => {
  it("defaults to the free local Kokoro provider", () => {
    const config = resolveTtsConfig({});
    expect(config.provider).toBe("kokoro");
    expect(config.kokoroVoices).toEqual({ zh: "zf_xiaobei", en: "af_heart" });
  });

  it("keeps MiniMax HD with the bright female voices available as an override", () => {
    const config = resolveTtsConfig({
      TTS_PROVIDER: "minimax",
      MINIMAX_TTS_MODEL: "speech-2.8-hd",
    });
    expect(config.provider).toBe("minimax");
    expect(config.minimaxModel).toBe("speech-2.8-hd");
    expect(config.minimaxVoices).toEqual({
      zh: "female-shaonv",
      en: "English_Graceful_Lady",
    });
  });

  it("supports model and voice overrides", () => {
    const config = resolveTtsConfig({
      TTS_PROVIDER: "minimax",
      MINIMAX_TTS_MODEL: "speech-2.8-turbo",
      MINIMAX_VOICE_ZH: "presenter_female",
      MINIMAX_VOICE_EN: "English_Kind_Lady",
    });
    expect(config.minimaxModel).toBe("speech-2.8-turbo");
    expect(config.minimaxVoices).toEqual({
      zh: "presenter_female",
      en: "English_Kind_Lady",
    });
  });
});

describe("TTS command builders", () => {
  it("requests MiniMax subtitles and JSON output", () => {
    const args = buildMinimaxTtsArgs({
      pythonBin: "python3",
      scriptPath: "/repo/.agents/skills/minimax-media/scripts/mmx_tts.py",
      textFile: "/w/scene.txt",
      audioFile: "/w/scene.mp3",
      lang: "zh",
      voice: "female-shaonv",
      model: "speech-2.8-hd",
    });
    expect(args).toContain("--subtitle");
    expect(args).toContain("--json");
    expect(args).toContain("--voice");
    expect(args).toContain("female-shaonv");
    expect(args).toContain("--lang");
    expect(args).toContain("Chinese");
    expect(args[args.indexOf("--model") + 1]).toBe("speech-2.8-hd");
    expect(args[args.indexOf("-o") + 1]).toBe("/w/scene.mp3");
  });

  it("runs local Kokoro TTS with the matching language and voice", () => {
    const args = buildKokoroTtsArgs({
      textFile: "/w/scene.txt",
      audioFile: "/w/scene.wav",
      lang: "en",
      voice: "af_heart",
    });
    expect(args).toEqual([
      "npx",
      "--yes",
      "hyperframes",
      "tts",
      "--text-file",
      "/w/scene.txt",
      "--voice",
      "af_heart",
      "--lang",
      "en-us",
      "-o",
      "/w/scene.wav",
      "--json",
    ]);
  });
});

describe("parseMinimaxTtsResult", () => {
  it("reads usage and cost from the JSON result", () => {
    const result = parseMinimaxTtsResult(
      JSON.stringify({
        file: "/w/scene.mp3",
        usage_characters: 512,
        estimated_cny: 0.1792,
        audio_length_ms: 12345,
      })
    );
    expect(result).toEqual({
      usageCharacters: 512,
      estimatedCny: 0.1792,
      audioLengthMs: 12345,
    });
  });

  it("tolerates surrounding log lines and missing fields", () => {
    const result = parseMinimaxTtsResult("log line\n{\"usage_characters\": 7}\n");
    expect(result).toEqual({
      usageCharacters: 7,
      estimatedCny: null,
      audioLengthMs: null,
    });
    expect(parseMinimaxTtsResult("not json")).toEqual({
      usageCharacters: null,
      estimatedCny: null,
      audioLengthMs: null,
    });
  });
});
