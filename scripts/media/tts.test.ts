import { describe, it, expect } from "vitest";
import {
  buildEdgeTtsArgs,
  buildKokoroTtsArgs,
  buildMinimaxTtsArgs,
  parseMinimaxTtsResult,
  parseSrtSubtitles,
  resolveTtsConfig,
} from "./tts";

describe("resolveTtsConfig", () => {
  it("defaults to the free Edge neural TTS provider", () => {
    const config = resolveTtsConfig({});
    expect(config.provider).toBe("edge");
    expect(config.edgeVoices).toEqual({
      zh: "zh-CN-XiaoxiaoNeural",
      en: "en-US-AriaNeural",
    });
    expect(config.edgeRates).toEqual({ zh: "+8%", en: "+6%" });
  });

  it("keeps the offline local Kokoro provider selectable", () => {
    const config = resolveTtsConfig({ TTS_PROVIDER: "kokoro" });
    expect(config.provider).toBe("kokoro");
    expect(config.kokoroVoices).toEqual({ zh: "zf_xiaobei", en: "af_heart" });
  });

  it("supports Edge voice, rate and python overrides", () => {
    const config = resolveTtsConfig({
      EDGE_VOICE_ZH: "zh-CN-XiaoyiNeural",
      EDGE_VOICE_EN: "en-US-JennyNeural",
      EDGE_RATE_ZH: "+0%",
      EDGE_RATE_EN: "+10%",
      EDGE_TTS_PYTHON: "/opt/edge/bin/python",
    });
    expect(config.edgeVoices).toEqual({
      zh: "zh-CN-XiaoyiNeural",
      en: "en-US-JennyNeural",
    });
    expect(config.edgeRates).toEqual({ zh: "+0%", en: "+10%" });
    expect(config.edgePython).toBe("/opt/edge/bin/python");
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

  it("runs Edge TTS with voice, rate and sentence subtitles", () => {
    const args = buildEdgeTtsArgs({
      pythonBin: "/opt/edge/bin/python",
      textFile: "/w/scene.txt",
      audioFile: "/w/scene.mp3",
      subtitlesFile: "/w/scene.srt",
      voice: "zh-CN-XiaoxiaoNeural",
      rate: "+8%",
    });
    expect(args).toEqual([
      "/opt/edge/bin/python",
      "-m",
      "edge_tts",
      "--voice",
      "zh-CN-XiaoxiaoNeural",
      "--rate=+8%",
      "--file",
      "/w/scene.txt",
      "--write-media",
      "/w/scene.mp3",
      "--write-subtitles",
      "/w/scene.srt",
      "--no-progress",
    ]);
  });

  it("passes an explicit proxy to Edge TTS when configured", () => {
    const args = buildEdgeTtsArgs({
      pythonBin: "python3",
      textFile: "/w/scene.txt",
      audioFile: "/w/scene.mp3",
      subtitlesFile: "/w/scene.srt",
      voice: "en-US-AriaNeural",
      rate: "+6%",
      proxy: "http://127.0.0.1:7890",
    });
    expect(args).toContain("--proxy");
    expect(args[args.indexOf("--proxy") + 1]).toBe("http://127.0.0.1:7890");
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

describe("parseSrtSubtitles", () => {
  it("converts SRT cues to millisecond subtitle segments", () => {
    const srt = [
      "1",
      "00:00:00,100 --> 00:00:03,001",
      "2026年12月26日日报。",
      "",
      "2",
      "00:00:02,951 --> 00:00:10,740",
      "t3code 11.2万星、dsh-Go 7.76万星同日爆发，今日新增2375。",
      "",
    ].join("\n");
    expect(parseSrtSubtitles(srt)).toEqual({
      segments: [
        { text: "2026年12月26日日报。", start: 100, end: 3001 },
        {
          text: "t3code 11.2万星、dsh-Go 7.76万星同日爆发，今日新增2375。",
          start: 2951,
          end: 10740,
        },
      ],
    });
  });

  it("returns no segments for empty or malformed input", () => {
    expect(parseSrtSubtitles("")).toEqual({ segments: [] });
    expect(parseSrtSubtitles("garbage\nnot a cue")).toEqual({ segments: [] });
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
