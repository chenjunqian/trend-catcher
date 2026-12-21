import { describe, it, expect } from "vitest";
import {
  toCstParts,
  formatCstDate,
  formatCstTimestamp,
  formatLogLine,
  getNextScheduledRunMs,
  getOffPeakDeadlineMs,
  isDeepSeekPeak,
  getCstWeekStartMonday,
  getLatestWeeklyWeekStart,
  pickLatestReportDate,
  mediaKeys,
  parseDotEnv,
  extractShellExport,
  parseCliArgs,
  buildVideoPrompt,
  narratorVoice,
} from "./helpers";

function utc(year: number, month: number, day: number, hour: number, minute = 0) {
  return Date.UTC(year, month - 1, day, hour, minute, 0);
}

describe("CST date helpers", () => {
  it("converts UTC to Beijing time across midnight", () => {
    const ms = utc(2026, 12, 20, 23, 30);
    expect(formatCstDate(ms)).toBe("2026-12-21");
    expect(toCstParts(ms).dayOfWeek).toBe(1);
    expect(formatCstTimestamp(ms)).toBe("2026-12-21 07:30:00 CST");
    expect(formatLogLine("hello", ms)).toBe("[2026-12-21 07:30:00 CST] hello");
  });

  it("schedules the next 08:15 CST run later the same day", () => {
    const now = utc(2026, 12, 21, 0, 0);
    expect(getNextScheduledRunMs(now)).toBe(utc(2026, 12, 21, 0, 15));
  });

  it("rolls the next run to tomorrow when 08:15 CST has passed", () => {
    const now = utc(2026, 12, 21, 0, 15);
    expect(getNextScheduledRunMs(now)).toBe(utc(2026, 12, 22, 0, 15));
  });

  it("computes the off-peak deadline only on weekdays", () => {
    expect(getOffPeakDeadlineMs(utc(2026, 12, 21, 0, 0))).toBe(utc(2026, 12, 21, 0, 52));
    expect(getOffPeakDeadlineMs(utc(2026, 12, 20, 0, 0))).toBeNull();
    expect(getOffPeakDeadlineMs(utc(2026, 12, 19, 0, 0))).toBeNull();
  });

  it("detects DeepSeek peak windows in Beijing time", () => {
    expect(isDeepSeekPeak(utc(2026, 12, 21, 1, 0))).toBe(true);
    expect(isDeepSeekPeak(utc(2026, 12, 21, 3, 59))).toBe(true);
    expect(isDeepSeekPeak(utc(2026, 12, 21, 4, 0))).toBe(false);
    expect(isDeepSeekPeak(utc(2026, 12, 21, 6, 0))).toBe(true);
    expect(isDeepSeekPeak(utc(2026, 12, 21, 9, 59))).toBe(true);
    expect(isDeepSeekPeak(utc(2026, 12, 21, 10, 0))).toBe(false);
    expect(isDeepSeekPeak(utc(2026, 12, 20, 2, 0))).toBe(false);
  });

  it("computes the week start Monday for the Sunday weekly report", () => {
    expect(getCstWeekStartMonday(utc(2026, 12, 20, 0, 15))).toBe("2026-12-14");
    expect(getLatestWeeklyWeekStart(utc(2026, 12, 20, 0, 15))).toBe("2026-12-14");
    expect(getLatestWeeklyWeekStart(utc(2026, 12, 21, 0, 15))).toBe("2026-12-14");
    expect(getLatestWeeklyWeekStart(utc(2026, 12, 27, 0, 15))).toBe("2026-12-21");
  });
});

describe("pickLatestReportDate", () => {
  const items = [
    { type: "daily", display_date: "2026-12-19", created_at: 100 },
    { type: "weekly", display_date: "2026-12-14", created_at: 150 },
    { type: "daily", display_date: "2026-12-20", created_at: 200 },
  ];

  it("picks the newest item of the requested type", () => {
    expect(pickLatestReportDate(items, "daily")).toBe("2026-12-20");
    expect(pickLatestReportDate(items, "weekly")).toBe("2026-12-14");
  });

  it("returns null when no report of that type exists", () => {
    expect(pickLatestReportDate(items.filter((i) => i.type === "weekly"), "daily")).toBeNull();
    expect(pickLatestReportDate([], "daily")).toBeNull();
  });
});

describe("media keys", () => {
  it("builds deterministic R2 keys per type, date and language", () => {
    expect(mediaKeys("daily", "2026-12-20", "zh")).toEqual({
      video: "media/daily/2026-12-20/zh/video.mp4",
      poster: "media/daily/2026-12-20/zh/poster.jpg",
      captions: "media/daily/2026-12-20/zh/captions.vtt",
    });
  });
});

describe("env parsing", () => {
  it("parses KEY=VALUE lines and ignores comments and quotes", () => {
    const parsed = parseDotEnv('# comment\nA="hello world"\nB=123\n\nD=\'x\'');
    expect(parsed).toEqual({ A: "hello world", B: "123", D: "x" });
  });

  it("extracts exported values from a shell file", () => {
    const content = 'export FOO=bar\nexport MINIMAX_API_KEY="quoted"\n';
    expect(extractShellExport(content, "MINIMAX_API_KEY")).toBe("quoted");
    expect(extractShellExport(content, "FOO")).toBe("bar");
    expect(extractShellExport(content, "MISSING")).toBeNull();
  });
});

describe("parseCliArgs", () => {
  it("defaults to scheduler mode with daily, all languages and hyperframes", () => {
    expect(parseCliArgs([])).toEqual({
      once: false,
      help: false,
      type: "daily",
      lang: "all",
      force: false,
      keep: false,
      waitSeconds: 900,
      timeoutMs: 20 * 60 * 1000,
    });
  });

  it("parses once mode options", () => {
    const opts = parseCliArgs([
      "--once",
      "--type", "weekly",
      "--date", "2026-12-14",
      "--lang", "zh",
      "--force",
      "--keep",
      "--wait-seconds", "60",
      "--timeout-minutes", "5",
    ]);
    expect(opts).toMatchObject({
      once: true,
      type: "weekly",
      date: "2026-12-14",
      lang: "zh",
      force: true,
      keep: true,
      waitSeconds: 60,
      timeoutMs: 300000,
    });
  });

  it("rejects invalid values", () => {
    expect(() => parseCliArgs(["--type", "monthly"])).toThrow();
    expect(() => parseCliArgs(["--date", "2026/12/20"])).toThrow();
    expect(() => parseCliArgs(["--lang", "fr"])).toThrow();
    expect(() => parseCliArgs(["--unknown"])).toThrow();
  });
});

describe("narratorVoice", () => {
  it("picks a bright female voice for both languages", () => {
    expect(narratorVoice("zh")).toBe("female-shaonv");
    expect(narratorVoice("en")).toBe("English_Graceful_Lady");
  });
});

describe("buildVideoPrompt", () => {
  const prompt = buildVideoPrompt({
    type: "daily",
    date: "2026-12-20",
    lang: "zh",
    workdir: "/repo/tmp/media/daily-2026-12-20-zh",
    reportFile: "/repo/tmp/media/daily-2026-12-20-zh/report.json",
    imagesManifestFile:
      "/repo/tmp/media/daily-2026-12-20-zh/source-images/manifest.json",
  });

  it("defaults to a HyperFrames composition with smaller captions and MiniMax TTS", () => {
    expect(prompt.startsWith("/skill:hyperframes ")).toBe(true);
    expect(prompt).toContain("2026-12-20");
    expect(prompt).toContain("1280");
    expect(prompt).toContain("720");
    expect(prompt).toContain("hyperframes render");
    expect(prompt).toContain("mmx_tts.py");
    expect(prompt).toContain("--voice female-shaonv");
    expect(prompt).toContain("--subtitle");
    expect(prompt).toContain("/repo/tmp/media/daily-2026-12-20-zh/out/video.mp4");
    expect(prompt).toContain("source-images/manifest.json");
    expect(prompt).toContain("3D");
    expect(prompt).toContain("不要上传 R2");
    expect(prompt).toContain("不要调用 /internal/media/callback");
    expect(prompt).toContain("telemetry");
    expect(prompt).not.toContain("explainroo");
  });

  it("uses English narration settings for en", () => {
    const enPrompt = buildVideoPrompt({
      type: "weekly",
      date: "2026-12-14",
      lang: "en",
      workdir: "/w",
      reportFile: "/w/report.json",
    });
    expect(enPrompt).toContain("English");
    expect(enPrompt).toContain("--voice English_Graceful_Lady --lang English");
    expect(enPrompt).toContain("90-120 秒");
  });
});
