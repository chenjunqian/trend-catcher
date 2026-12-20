/** @jsxImportSource hono/jsx */
import { describe, it, expect } from "vitest";
import Home from "./home";
import type { HomeTimelineItem } from "../db/client";

describe("Home — paginated timeline", () => {
  const items: HomeTimelineItem[] = [
    {
      type: "daily",
      display_date: "2026-06-06",
      full_report_en: "## Saturday Report\nSome content here for Saturday",
      full_report_zh: "## 周六报告",
      created_at: 1000,
    },
    {
      type: "weekly",
      display_date: "2026-06-01",
      full_report_en: "## Weekly Report\nWeekly overview content",
      full_report_zh: "## 周报",
      created_at: 750,
    },
    {
      type: "daily",
      display_date: "2026-06-05",
      full_report_en: "## Friday Report",
      full_report_zh: "## 周五报告",
      created_at: 500,
    },
  ];

  function render(props: Partial<Parameters<typeof Home>[0]> = {}) {
    const html = (
      <Home
        items={props.items ?? items}
        nextCursor={props.nextCursor ?? null}
        lang={props.lang ?? "en"}
        path={props.path ?? "/"}
      />
    );
    return String(html);
  }

  it("renders a heading", () => {
    const html = render();
    expect(html).toContain("Daily Trend Reports");
  });

  it("shows weekly badge for weekly items", () => {
    const html = render();
    expect(html).toContain("Weekly");
  });

  it("shows daily badge for daily items", () => {
    const html = render();
    expect(html).toContain("Daily");
  });

  it("links weekly items to /reports/weekly/:date", () => {
    const html = render();
    expect(html).toContain('href="/reports/weekly/2026-06-01');
  });

  it("links daily items to /reports/:date", () => {
    const html = render();
    expect(html).toContain('href="/reports/2026-06-06');
  });

  it("renders items in the order provided (server-sorted)", () => {
    const html = render();
    const idx0606 = html.indexOf("2026-06-06");
    const idx0601 = html.indexOf("2026-06-01");
    const idx0605 = html.indexOf("2026-06-05");
    expect(idx0606).toBeLessThan(idx0601);
    expect(idx0601).toBeLessThan(idx0605);
  });

  it("shows empty state when items array is empty", () => {
    const html = render({ items: [] });
    expect(html).toContain("No reports yet");
  });

  it("renders with Chinese locale", () => {
    const html = render({ lang: "zh" });
    expect(html).toContain("周报");
    expect(html).toContain("日报");
  });

  it("renders markdown preview stripped", () => {
    const html = render();
    expect(html).toContain("Saturday Report");
  });

  it("shows load more button when nextCursor is provided", () => {
    const html = render({ nextCursor: "500" });
    expect(html).toContain('id="load-more"');
    expect(html).toContain('data-cursor="500"');
    expect(html).toContain("Load more");
  });

  it("shows load more button in Chinese", () => {
    const html = render({ nextCursor: "500", lang: "zh" });
    expect(html).toContain("加载更多");
  });

  it("does not show load more button when nextCursor is null", () => {
    const html = render({ nextCursor: null });
    expect(html).not.toContain('id="load-more"');
  });

  it("wraps items in container div for AJAX append", () => {
    const html = render();
    expect(html).toContain('id="items-container"');
  });

  it("shows a video badge when the current language has a ready video", () => {
    const withVideo: HomeTimelineItem[] = [
      { ...items[0], has_video_en: 1, has_video_zh: 0 },
    ];
    const html = render({ items: withVideo, lang: "en" });
    expect(html).toContain('class="tag tag--video"');
    expect(html).toContain("Video");
  });

  it("does not show the video badge when only the other language has a video", () => {
    const zhOnly: HomeTimelineItem[] = [
      { ...items[0], has_video_en: 0, has_video_zh: 1 },
    ];
    expect(render({ items: zhOnly, lang: "en" })).not.toContain('class="tag tag--video"');
    const zhHtml = render({ items: zhOnly, lang: "zh" });
    expect(zhHtml).toContain('class="tag tag--video"');
    expect(zhHtml).toContain("视频");
  });

  it("does not show a video badge when no video exists", () => {
    const html = render({ items: [items[2]], lang: "en" });
    expect(html).not.toContain('class="tag tag--video"');
  });

  it("renders kami site header with serif wordmark", () => {
    const html = render();
    expect(html).toContain('class="site-header"');
    expect(html).toContain('class="brand-title"');
    expect(html).not.toContain('class="masthead"');
  });

  it("renders page head with eyebrow and title", () => {
    const html = render();
    expect(html).toContain('class="page-head"');
    expect(html).toContain('class="page-title"');
    expect(html).toContain('class="eyebrow"');
  });

  it("structures entries as hairline editorial rows", () => {
    const html = render();
    expect(html).toContain('class="entry"');
    expect(html).toContain('class="entry-top"');
    expect(html).toContain('class="entry-date"');
    expect(html).toContain('class="entry-preview"');
  });

  it("marks weekly items with the weekly tag modifier", () => {
    const html = render();
    expect(html).toContain('class="tag tag--weekly"');
  });

  it("renders load more as a ghost pill button", () => {
    const html = render({ nextCursor: "500" });
    expect(html).toContain('class="btn-ghost"');
  });

  it("serves raw css without html-escaped quotes", () => {
    const html = render();
    const style = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>"));
    expect(style).toContain('--serif: Charter, Georgia, Palatino, "Times New Roman", serif');
    expect(style).not.toContain("&quot;");
  });
});
