import { describe, it, expect, vi } from "vitest";
import {
  getReportMedia,
  getReportMediaForDate,
  upsertReportMedia,
  getExpiredReportMedia,
  deleteReportMediaBefore,
  getHomeTimeline,
} from "./client";
import { mockD1, newStmt } from "../test-utils/d1-mock";

describe("report media queries", () => {
  it("getReportMedia looks up the row for type, date, lang and kind", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;

    stmt.first.mockResolvedValue({
      id: 1,
      report_type: "daily",
      report_date: "2026-06-06",
      lang: "zh",
      kind: "video",
      status: "ready",
    });

    const row = await getReportMedia(db, "daily", "2026-06-06", "zh");

    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("FROM report_media"));
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("WHERE report_type = ? AND report_date = ? AND lang = ? AND kind = ?"));
    expect(stmt.bind).toHaveBeenCalledWith("daily", "2026-06-06", "zh", "video");
    expect(row?.status).toBe("ready");
  });

  it("getReportMedia accepts a custom kind", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await getReportMedia(db, "weekly", "2026-06-01", "en", "audio");
    expect(stmt.bind).toHaveBeenCalledWith("weekly", "2026-06-01", "en", "audio");
  });

  it("getReportMediaForDate lists all language rows ordered", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await getReportMediaForDate(db, "daily", "2026-06-06");
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("ORDER BY lang ASC, kind ASC"));
    expect(stmt.bind).toHaveBeenCalledWith("daily", "2026-06-06");
    expect(stmt.all).toHaveBeenCalled();
  });

  it("upsertReportMedia inserts or updates on the natural key", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await upsertReportMedia(db, {
      report_type: "daily",
      report_date: "2026-06-06",
      lang: "zh",
      status: "ready",
      r2_key: "media/daily/2026-06-06/zh/video.mp4",
      poster_r2_key: "media/daily/2026-06-06/zh/poster.jpg",
      captions_r2_key: "media/daily/2026-06-06/zh/captions.vtt",
      duration_seconds: 68,
    });

    const sql = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(sql).toContain("INSERT INTO report_media");
    expect(sql).toContain("ON CONFLICT(report_type, report_date, lang, kind) DO UPDATE");
    expect(stmt.bind).toHaveBeenCalledWith(
      "daily",
      "2026-06-06",
      "zh",
      "video",
      "ready",
      "media/daily/2026-06-06/zh/video.mp4",
      "media/daily/2026-06-06/zh/poster.jpg",
      "media/daily/2026-06-06/zh/captions.vtt",
      68,
      null,
      expect.any(Number),
      expect.any(Number)
    );
  });

  it("upsertReportMedia defaults kind to video and nulls optional fields", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await upsertReportMedia(db, {
      report_type: "weekly",
      report_date: "2026-06-01",
      lang: "en",
      status: "failed",
      r2_key: "media/weekly/2026-06-01/en/video.mp4",
      error_message: "render failed",
    });
    expect(stmt.bind).toHaveBeenCalledWith(
      "weekly",
      "2026-06-01",
      "en",
      "video",
      "failed",
      "media/weekly/2026-06-01/en/video.mp4",
      null,
      null,
      null,
      "render failed",
      expect.any(Number),
      expect.any(Number)
    );
  });

  it("getExpiredReportMedia selects rows older than the cutoff", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await getExpiredReportMedia(db, "2026-06-01");
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("WHERE report_date < ?"));
    expect(stmt.bind).toHaveBeenCalledWith("2026-06-01");
  });

  it("deleteReportMediaBefore removes rows older than the cutoff", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await deleteReportMediaBefore(db, "2026-06-01");
    expect(db.prepare).toHaveBeenCalledWith("DELETE FROM report_media WHERE report_date < ?");
    expect(stmt.bind).toHaveBeenCalledWith("2026-06-01");
    expect(stmt.run).toHaveBeenCalled();
  });
});

describe("getHomeTimeline media flags", () => {
  it("selects ready video flags per language for daily and weekly rows", async () => {
    const stmt = newStmt();
    const db = mockD1(stmt) as unknown as D1Database;
    await getHomeTimeline(db, undefined, 20);
    const sql = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(sql).toContain("AS has_video_en");
    expect(sql).toContain("AS has_video_zh");
    expect(sql).toContain("m.status = 'ready'");
    expect(sql).toContain("m.lang = 'zh'");
    expect(stmt.bind).toHaveBeenCalledWith(21);
  });
});
