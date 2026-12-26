import { describe, it, expect } from "vitest";
import { buildEdgeTtsArgs, buildKokoroTtsArgs, parseSrtSubtitles, resolveTtsConfig } from "./tts";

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

  it("falls back to Edge for unknown provider values", () => {
    const config = resolveTtsConfig({ TTS_PROVIDER: "minimax" });
    expect(config.provider).toBe("edge");
  });
});

describe("TTS command builders", () => {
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
