/** @jsxImportSource hono/jsx */
import { describe, it, expect } from "vitest";
import Report from "./report";

const dailySummary = {
  id: 1,
  summary_date: "2026-06-06",
  full_report_en: "## Daily Report\nContent here",
  full_report_zh: "## 日报\n内容",
  site_summaries: JSON.stringify({
    producthunt: { en: "PH summary EN", zh: "PH summary ZH" },
    github: { en: "GH summary EN", zh: "GH summary ZH" },
    googletrends: { en: "GT summary EN", zh: "GT summary ZH" },
  }),
  is_notified: 0,
  created_at: 1000,
  updated_at: 1000,
};

const weeklySummary = {
  id: 1,
  week_start_date: "2026-06-01",
  full_report_en: "## Weekly Report\nWeekly content here",
  full_report_zh: "## 周报\n周内容",
  site_summaries: JSON.stringify({
    producthunt: { en: "Weekly PH EN", zh: "Weekly PH ZH" },
  }),
  is_notified: 0,
  created_at: 1000,
  updated_at: 1000,
};

function render(props: Parameters<typeof Report>[0]) {
  return String(<Report {...props} />);
}

describe("Report — daily", () => {
  it("renders daily heading with date", () => {
    const html = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain("Daily Trend Report");
    expect(html).toContain("2026-06-06");
  });

  it("renders report head block", () => {
    const html = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain('class="report-head"');
    expect(html).toContain('class="report-date"');
    expect(html).not.toContain('class="story-head"');
  });

  it("renders site summaries in a kami card grid", () => {
    const html = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain('class="site-grid"');
    expect(html).toContain('class="site-card"');
    expect(html).not.toContain('class="columns"');
  });

  it("shows site summaries section with supply and demand dual zones", () => {
    const html = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain("Site Summaries");
    expect(html).toContain("Launch &amp; Tech Ecosystem");
    expect(html).toContain("Search Demand &amp; Niche Radar");
    expect(html).toContain('class="site-card demand-card"');
    expect(html).toContain("Product Hunt");
    expect(html).toContain("GitHub Trending");
    expect(html).toContain("Google Trends");
  });

  it("renders dual-zone section titles in Chinese", () => {
    const html = render({ summary: dailySummary, lang: "zh", path: "/reports/2026-06-06" });
    expect(html).toContain("各站摘要");
    expect(html).toContain("行业动态与产品供给");
    expect(html).toContain("全网搜索需求与利基雷达");
  });

  it("renders only supply section when googletrends is absent", () => {
    const withoutGTSummary = {
      ...dailySummary,
      site_summaries: JSON.stringify({
        producthunt: { en: "PH", zh: "PH" },
        github: { en: "GH", zh: "GH" },
      }),
    };
    const html = render({ summary: withoutGTSummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain("Launch &amp; Tech Ecosystem");
    expect(html).not.toContain("demand-zone");
  });

  it("renders only demand section when only googletrends is present", () => {
    const onlyGTSummary = {
      ...dailySummary,
      site_summaries: JSON.stringify({
        googletrends: { en: "GT", zh: "GT" },
      }),
    };
    const html = render({ summary: onlyGTSummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain("Search Demand &amp; Niche Radar");
    expect(html).toContain('class="site-card demand-card"');
    expect(html).not.toContain("Launch &amp; Tech Ecosystem");
  });

  it("renders full report depending on lang", () => {
    const enHtml = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(enHtml).toContain("Daily Report");

    const zhHtml = render({ summary: dailySummary, lang: "zh", path: "/reports/2026-06-06" });
    expect(zhHtml).toContain("日报");
  });

  it("shows empty state when report content is missing", () => {
    const empty = { ...dailySummary, full_report_en: "", full_report_zh: "" };
    const html = render({ summary: empty, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toContain("Report content is empty");
  });
});

describe("Report — weekly", () => {
  it("renders weekly heading with date", () => {
    const html = render({
      summary: weeklySummary as any,
      lang: "en",
      path: "/reports/weekly/2026-06-01",
      isWeekly: true,
    });
    expect(html).toContain("Weekly Trend Report");
    expect(html).toContain("2026-06-01");
  });

  it("renders weekly heading in Chinese", () => {
    const html = render({
      summary: weeklySummary as any,
      lang: "zh",
      path: "/reports/weekly/2026-06-01",
      isWeekly: true,
    });
    expect(html).toContain("每周趋势报告");
  });

  it("shows site summaries for weekly", () => {
    const html = render({
      summary: weeklySummary as any,
      lang: "en",
      path: "/reports/weekly/2026-06-01",
      isWeekly: true,
    });
    expect(html).toContain("Product Hunt");
    expect(html).toContain("Weekly PH EN");
  });

  it("renders full weekly report", () => {
    const html = render({
      summary: weeklySummary as any,
      lang: "en",
      path: "/reports/weekly/2026-06-01",
      isWeekly: true,
    });
    expect(html).toContain("Weekly Report");
  });

  it("has back link", () => {
    const html = render({
      summary: weeklySummary as any,
      lang: "en",
      path: "/reports/weekly/2026-06-01",
      isWeekly: true,
    });
    expect(html).toContain("Back to reports");
  });
});

describe("Report — video", () => {
  const video = {
    src: "https://media.example.com/media/daily/2026-06-06/en/video.mp4?v=123",
    poster: "https://media.example.com/media/daily/2026-06-06/en/poster.jpg?v=123",
    captions: "https://media.example.com/media/daily/2026-06-06/en/captions.vtt?v=123",
  };

  it("does not render a video section without media", () => {
    const html = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).not.toContain("<video");
    expect(html).not.toContain('class="report-video"');
  });

  it("renders video, poster, source and subtitles track", () => {
    const html = render({ summary: dailySummary, lang: "en", path: "/reports/2026-06-06", video });
    expect(html).toContain('class="report-video"');
    expect(html).toContain("<video");
    expect(html).toContain("controls");
    expect(html).toContain("playsinline");
    expect(html).toContain("preload=\"metadata\"");
    expect(html).toContain(`poster="${video.poster}"`);
    expect(html).toContain(`src="${video.src}"`);
    expect(html).toContain('type="video/mp4"');
    expect(html).toContain('kind="subtitles"');
    expect(html).toContain(`src="${video.captions}"`);
    expect(html).toContain('srclang="en"');
    expect(html).toContain('label="English"');
    expect(html).not.toContain("您的浏览器不支持视频播放");
  });

  it("renders Chinese labels and srclang for zh pages", () => {
    const html = render({
      summary: dailySummary,
      lang: "zh",
      path: "/reports/2026-06-06",
      video: {
        src: "https://media.example.com/media/daily/2026-06-06/zh/video.mp4",
        captions: "https://media.example.com/media/daily/2026-06-06/zh/captions.vtt",
      },
    });
    expect(html).toContain('aria-label="报告视频"');
    expect(html).toContain('srclang="zh"');
    expect(html).toContain('label="中文"');
    expect(html).toContain("您的浏览器不支持视频播放。");
    expect(html).not.toContain('poster="undefined"');
  });

  it("omits the track element when captions are missing", () => {
    const html = render({
      summary: dailySummary,
      lang: "en",
      path: "/reports/2026-06-06",
      video: { src: "https://media.example.com/media/daily/2026-06-06/en/video.mp4" },
    });
    expect(html).toContain("<video");
    expect(html).not.toContain("<track");
  });

  it("renders video on weekly reports too", () => {
    const html = render({
      summary: weeklySummary as any,
      lang: "en",
      path: "/reports/weekly/2026-06-01",
      isWeekly: true,
      video,
    });
    expect(html).toContain('class="report-video"');
    expect(html).toContain(video.src);
  });
});

describe("Report — malformed site_summaries", () => {
  it("handles invalid JSON gracefully", () => {
    const badSummary = {
      ...dailySummary,
      site_summaries: "not-valid-json",
    };
    const html = render({ summary: badSummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toBeTruthy();
  });

  it("handles empty site_summaries", () => {
    const emptySummary = {
      ...dailySummary,
      site_summaries: "{}",
    };
    const html = render({ summary: emptySummary, lang: "en", path: "/reports/2026-06-06" });
    expect(html).toBeTruthy();
  });
});
