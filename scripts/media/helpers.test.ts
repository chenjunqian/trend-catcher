import { describe, it, expect } from "vitest";
import {
  toCstParts,
  formatCstDate,
  formatCstTimestamp,
  formatLogLine,
  getOffPeakDeadlineMs,
  getScheduledRunDeadlineMs,
  isDeepSeekPeak,
  getCstWeekStartMonday,
  getLatestWeeklyWeekStart,
  pickLatestReportDate,
  mediaKeys,
  parseDotEnv,
  extractShellExport,
  parseCliArgs,
  applySceneTimelineToIndexHtml,
  buildVideoPrompt,
  buildFfmpegMuxArgs,
  buildWebVtt,
  buildDshArgs,
  computeSceneTimings,
  parseNarrationPlan,
  resolveDshProfilePatchPath,
  withRetry,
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

  it("computes the off-peak deadline only on weekdays", () => {
    expect(getOffPeakDeadlineMs(utc(2026, 12, 21, 0, 0))).toBe(utc(2026, 12, 21, 0, 52));
    expect(getOffPeakDeadlineMs(utc(2026, 12, 20, 0, 0))).toBeNull();
    expect(getOffPeakDeadlineMs(utc(2026, 12, 19, 0, 0))).toBeNull();
  });

  it("drops a deadline that has already passed for a late scheduled run", () => {
    expect(getScheduledRunDeadlineMs(utc(2026, 12, 21, 0, 15))).toBe(utc(2026, 12, 21, 0, 52));
    expect(getScheduledRunDeadlineMs(utc(2026, 12, 21, 0, 52))).toBeNull();
    expect(getScheduledRunDeadlineMs(utc(2026, 12, 21, 1, 10))).toBeNull();
    expect(getScheduledRunDeadlineMs(utc(2026, 12, 20, 0, 15))).toBeNull();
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
  it("defaults to no run with daily, all languages and hyperframes", () => {
    expect(parseCliArgs([])).toEqual({
      once: false,
      scheduled: false,
      help: false,
      type: "daily",
      lang: "all",
      force: false,
      keep: false,
      waitSeconds: 900,
      timeoutMs: 20 * 60 * 1000,
    });
  });

  it("parses scheduled mode", () => {
    expect(parseCliArgs(["--scheduled"])).toMatchObject({
      once: false,
      scheduled: true,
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
    workdir: "/repo/tmp/media/daily-2026-12-20",
    reportFile: "/repo/tmp/media/daily-2026-12-20/report.json",
    imagesManifestFile:
      "/repo/tmp/media/daily-2026-12-20/source-images/manifest.json",
  });

  it("builds one shared language-neutral composition with a narration plan", () => {
    expect(prompt.startsWith("/hyperframes ")).toBe(true);
    expect(prompt).toContain("2026-12-20");
    expect(prompt).toContain("中英文共用");
    expect(prompt).toContain("narration.json");
    expect(prompt).toContain('"zh"');
    expect(prompt).toContain('"en"');
    expect(prompt).toContain("1280");
    expect(prompt).toContain("720");
    expect(prompt).toContain("read_image");
    expect(prompt).toContain("source-images/manifest.json");
    expect(prompt).toContain("3D");
    expect(prompt).toContain("不要上传 R2");
    expect(prompt).toContain("不要调用 /internal/media/callback");
    expect(prompt).toContain("telemetry");
    expect(prompt).not.toContain("mmx_tts.py");
    expect(prompt).not.toContain("--voice");
    expect(prompt).not.toContain("explainroo");
  });

  it("plans a longer shared timeline for the weekly report", () => {
    const weeklyPrompt = buildVideoPrompt({
      type: "weekly",
      date: "2026-12-14",
      workdir: "/w",
      reportFile: "/w/report.json",
    });
    expect(weeklyPrompt).toContain("周报");
    expect(weeklyPrompt).toContain("100-110 秒");
    expect(weeklyPrompt).toContain("不要渲染");
  });
});

describe("parseNarrationPlan", () => {
  it("parses shared scenes and keeps optional durations", () => {
    const plan = parseNarrationPlan(
      JSON.stringify({
        scenes: [
          { id: "intro", duration: 12.5, zh: "你好", en: "Hello" },
          { id: "outro", zh: "再见", en: "Bye" },
        ],
      })
    );
    expect(plan.scenes).toEqual([
      { id: "intro", duration: 12.5, zh: "你好", en: "Hello" },
      { id: "outro", duration: undefined, zh: "再见", en: "Bye" },
    ]);
  });

  it("rejects malformed or incomplete plans", () => {
    expect(() => parseNarrationPlan("not json")).toThrow();
    expect(() => parseNarrationPlan(JSON.stringify({ scenes: [] }))).toThrow();
    expect(() =>
      parseNarrationPlan(JSON.stringify({ scenes: [{ id: "a", zh: "x" }] }))
    ).toThrow();
    expect(() =>
      parseNarrationPlan(
        JSON.stringify({
          scenes: [
            { id: "a", zh: "x", en: "y" },
            { id: "a", zh: "x", en: "y" },
          ],
        })
      )
    ).toThrow();
    expect(() =>
      parseNarrationPlan(JSON.stringify({ scenes: [{ id: "bad id", zh: "x", en: "y" }] }))
    ).toThrow();
    expect(() =>
      parseNarrationPlan(
        JSON.stringify({ scenes: [{ id: "a", duration: -1, zh: "x", en: "y" }] })
      )
    ).toThrow();
  });
});

describe("computeSceneTimings", () => {
  it("extends each scene to the longer narration and rounds up", () => {
    const timings = computeSceneTimings({
      scenes: [
        { id: "intro", duration: 10, zh: "x", en: "y" },
        { id: "body", duration: 5, zh: "x", en: "y" },
      ],
      audioDurations: {
        zh: { intro: 8, body: 6 },
        en: { intro: 12.1, body: 3 },
      },
      langs: ["zh", "en"],
      paddingSeconds: 0.6,
      roundSeconds: 0.1,
    });
    expect(timings).toEqual([
      { id: "intro", start: 0, duration: 12.7 },
      { id: "body", start: 12.7, duration: 6.6 },
    ]);
  });

  it("keeps the planned duration when it is longer than both narrations", () => {
    const timings = computeSceneTimings({
      scenes: [{ id: "intro", duration: 20, zh: "x", en: "y" }],
      audioDurations: { zh: { intro: 5 }, en: { intro: 6 } },
      langs: ["zh", "en"],
      paddingSeconds: 0.6,
      roundSeconds: 0.1,
    });
    expect(timings).toEqual([{ id: "intro", start: 0, duration: 20 }]);
  });

  it("fails when a narration clip is missing", () => {
    expect(() =>
      computeSceneTimings({
        scenes: [{ id: "intro", duration: 10, zh: "x", en: "y" }],
        audioDurations: { zh: { intro: 5 } },
        langs: ["zh", "en"],
      })
    ).toThrow(/en/);
  });
});

describe("applySceneTimelineToIndexHtml", () => {
  const html = `<div id="root" data-composition-id="main" data-start="0" data-duration="30" data-width="1280" data-height="720">
  <div id="intro" data-composition-id="intro" data-composition-src="compositions/intro.html" data-start="0" data-duration="10" data-width="1280" data-height="720"></div>
  <div data-start="10" data-duration="20" data-composition-id="body" data-composition-src="compositions/body.html" id="body"></div>
</div>`;

  it("updates root and scene host timings while preserving other attributes", () => {
    const updated = applySceneTimelineToIndexHtml(html, [
      { id: "intro", start: 0, duration: 12.7 },
      { id: "body", start: 12.7, duration: 6.6 },
    ]);
    expect(updated).toContain(
      'data-composition-id="main" data-start="0" data-duration="19.3"'
    );
    expect(updated).toContain(
      'data-composition-id="intro" data-composition-src="compositions/intro.html" data-start="0" data-duration="12.7"'
    );
    expect(updated).toContain(
      '<div data-start="12.7" data-duration="6.6" data-composition-id="body" data-composition-src="compositions/body.html" id="body">'
    );
  });

  it("fails when a scene host is missing", () => {
    expect(() =>
      applySceneTimelineToIndexHtml(html, [
        { id: "intro", start: 0, duration: 12.7 },
        { id: "body", start: 12.7, duration: 6.6 },
        { id: "outro", start: 19.3, duration: 4 },
      ])
    ).toThrow(/outro/);
  });

  it("fails when index.html has a scene host without narration", () => {
    expect(() =>
      applySceneTimelineToIndexHtml(html, [{ id: "intro", start: 0, duration: 12.7 }])
    ).toThrow(/body/);
  });
});

describe("buildWebVtt", () => {
  it("uses narration timestamps with the scene offset", () => {
    const vtt = buildWebVtt({
      lang: "en",
      scenes: [
        {
          start: 10,
          duration: 5,
          audioDuration: 4.5,
          text: "Ignored fallback",
          subtitles: [
            { text: "Hello world, this is a test.", time_begin: 500, time_end: 2500 },
          ],
        },
      ],
    });
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain("00:00:10.500 --> 00:00:12.500");
    expect(vtt).toContain("Hello world, this is a test.");
  });

  it("splits long cues by punctuation", () => {
    const vtt = buildWebVtt({
      lang: "zh",
      scenes: [
        {
          start: 0,
          duration: 6,
          audioDuration: 5,
          text: "第一句很短。第二句分成两段，第三句也在这里。",
        },
      ],
    });
    expect(vtt).toContain("第一句很短。");
    expect(vtt).toContain("第二句分成两段，");
    expect(vtt).toContain("第三句也在这里。");
  });
});

describe("buildFfmpegMuxArgs", () => {
  it("muxes a silent master with slot-aligned narration clips", () => {
    const args = buildFfmpegMuxArgs({
      masterVideo: "/tmp/master.mp4",
      clips: [
        { id: "intro", start: 0, duration: 2.5, file: "/tmp/intro.mp3" },
        { id: "body", start: 2.5, duration: 3, file: "/tmp/body.mp3" },
      ],
      output: "/tmp/video.mp4",
    });
    const filter = args[args.indexOf("-filter_complex") + 1];
    expect(args).toContain("/tmp/master.mp4");
    expect(args).toContain("/tmp/intro.mp3");
    expect(args).toContain("/tmp/body.mp3");
    expect(filter).toContain("apad=whole_dur=2.5");
    expect(filter).toContain("concat=n=2:v=0:a=1[narr]");
    expect(args).toContain("0:v:0");
    expect(args[args.length - 1]).toBe("/tmp/video.mp4");
  });

  it("fails when clips leave a gap", () => {
    expect(() =>
      buildFfmpegMuxArgs({
        masterVideo: "/tmp/master.mp4",
        clips: [
          { id: "intro", start: 0, duration: 2.5, file: "/tmp/intro.mp3" },
          { id: "body", start: 3, duration: 3, file: "/tmp/body.mp3" },
        ],
        output: "/tmp/video.mp4",
      })
    ).toThrow(/contiguous/);
  });
});

describe("buildDshArgs", () => {
  it("runs DSH headless unattended with the media and active profile overlays", () => {
    expect(
      buildDshArgs("render the video", [
        "/repo/scripts/media/dsh-media.patch.yml",
        "/home/me/.dsh/profiles/web/cordis.patch.yml",
      ])
    ).toEqual([
      "--profile",
      "headless",
      "--patch",
      "/repo/scripts/media/dsh-media.patch.yml",
      "--patch",
      "/home/me/.dsh/profiles/web/cordis.patch.yml",
      "--permission-mode",
      "danger-full-access",
      "--approval-policy",
      "never",
      "render the video",
    ]);
  });
});

describe("resolveDshProfilePatchPath", () => {
  it("uses the active DSH home and profile", () => {
    expect(
      resolveDshProfilePatchPath(
        { DSH_HOME: "/tmp/dsh-home", DSH_PROFILE: "web" },
        "/home/me"
      )
    ).toBe("/tmp/dsh-home/profiles/web/cordis.patch.yml");
  });

  it("falls back to the web profile under the default DSH home", () => {
    expect(resolveDshProfilePatchPath({}, "/home/me")).toBe(
      "/home/me/.dsh/profiles/web/cordis.patch.yml"
    );
  });
});

describe("withRetry", () => {
  it("returns on first success without sleeping", async () => {
    const delays: number[] = [];
    const result = await withRetry(
      async () => "ok",
      (value) => value === "ok",
      { sleep: async (ms) => { delays.push(ms); } }
    );
    expect(result).toBe("ok");
    expect(delays).toEqual([]);
  });

  it("retries failed attempts with increasing delays", async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await withRetry(
      async () => ++calls,
      (value) => value === 3,
      {
        attempts: 3,
        delayMs: 100,
        sleep: async (ms) => { delays.push(ms); },
      }
    );
    expect(result).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  it("returns the last failed result after attempts run out", async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await withRetry(
      async () => ++calls,
      () => false,
      {
        attempts: 2,
        delayMs: 50,
        sleep: async (ms) => { delays.push(ms); },
      }
    );
    expect(result).toBe(2);
    expect(delays).toEqual([50]);
  });
});
