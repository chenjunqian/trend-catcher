import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import api from "./api";
import { getTodayDateString } from "../utils/date";
import {
  getSummaryByDate,
  getWeeklySummaryByDate,
  getReportMediaForDate,
  upsertReportMedia,
  getExpiredReportMedia,
  deleteReportMediaBefore,
} from "../db/client";

vi.mock("../db/client", () => ({
  subscribeEmail: vi.fn(),
  getHomeTimeline: vi.fn().mockResolvedValue({ results: [] }),
  getSummaryByDate: vi.fn(),
  getWeeklySummaryByDate: vi.fn(),
  getReportMediaForDate: vi.fn().mockResolvedValue({ results: [] }),
  upsertReportMedia: vi.fn().mockResolvedValue({ success: true }),
  getExpiredReportMedia: vi.fn().mockResolvedValue({ results: [] }),
  deleteReportMediaBefore: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("../notifier/email", () => ({
  sendDailyEmail: vi.fn(),
  sendWeeklyEmail: vi.fn(),
}));

function makeApp() {
  const app = new Hono();
  app.route("/", api);
  return app;
}

function makeEnv() {
  return {
    DB: {},
    SCRAPE_QUEUE: { send: vi.fn().mockResolvedValue(undefined) },
    EMAIL: { send: vi.fn() },
    INTERNAL_SECRET: "test-secret",
    MEDIA: { delete: vi.fn().mockResolvedValue(undefined) },
    MEDIA_RETENTION_DAYS: "14",
  };
}

function jsonRequest(path: string, body: unknown, method = "POST") {
  return {
    method,
    headers: {
      Authorization: "Bearer test-secret",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  };
}

describe("POST /internal/aggregate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects requests without the internal secret", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/aggregate",
      { method: "POST" },
      env as never
    );

    expect(res.status).toBe(401);
    expect(env.SCRAPE_QUEUE.send).not.toHaveBeenCalled();
  });

  it("enqueues an aggregate message for an explicit date", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/aggregate",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer test-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ date: "2026-10-07" }),
      },
      env as never
    );

    expect(res.status).toBe(200);
    expect(env.SCRAPE_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "manual_2026-10-07_daily",
        scheduled_date: "2026-10-07",
        type: "manual-daily",
      })
    );
  });

  it("defaults to today when no date is provided", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/aggregate",
      {
        method: "POST",
        headers: { Authorization: "Bearer test-secret" },
      },
      env as never
    );

    expect(res.status).toBe(200);
    expect(env.SCRAPE_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ scheduled_date: getTodayDateString() })
    );
  });

  it("defaults to today when the date is malformed", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/aggregate",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer test-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ date: "not-a-date" }),
      },
      env as never
    );

    expect(res.status).toBe(200);
    expect(env.SCRAPE_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ scheduled_date: getTodayDateString() })
    );
  });
});

describe("POST /internal/media/callback", () => {
  const validBody = {
    reportType: "daily",
    reportDate: "2026-06-06",
    lang: "zh",
    status: "ready",
    r2Key: "media/daily/2026-06-06/zh/video.mp4",
    posterR2Key: "media/daily/2026-06-06/zh/poster.jpg",
    captionsR2Key: "media/daily/2026-06-06/zh/captions.vtt",
    durationSeconds: 68.4,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getExpiredReportMedia).mockResolvedValue({ results: [] } as any);
    vi.mocked(upsertReportMedia).mockResolvedValue({ success: true } as any);
  });

  it("rejects requests without the internal secret", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      { method: "POST", body: JSON.stringify(validBody) },
      env as never
    );
    expect(res.status).toBe(401);
    expect(upsertReportMedia).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      { method: "POST", headers: { Authorization: "Bearer test-secret" }, body: "not-json" },
      env as never
    );
    expect(res.status).toBe(400);
  });

  it("rejects an invalid report type", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", { ...validBody, reportType: "monthly" }),
      env as never
    );
    expect(res.status).toBe(400);
    expect(upsertReportMedia).not.toHaveBeenCalled();
  });

  it("rejects an invalid date", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", { ...validBody, reportDate: "06/06/2026" }),
      env as never
    );
    expect(res.status).toBe(400);
  });

  it("rejects an unsupported language", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", { ...validBody, lang: "fr" }),
      env as never
    );
    expect(res.status).toBe(400);
  });

  it("rejects an invalid status", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", { ...validBody, status: "done" }),
      env as never
    );
    expect(res.status).toBe(400);
  });

  it("rejects keys outside the expected report prefix", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", {
        ...validBody,
        r2Key: "media/daily/2026-06-06/en/video.mp4",
      }),
      env as never
    );
    expect(res.status).toBe(400);
    expect(upsertReportMedia).not.toHaveBeenCalled();
  });

  it("rejects path traversal in keys", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", {
        ...validBody,
        r2Key: "media/daily/2026-06-06/zh/../en/video.mp4",
      }),
      env as never
    );
    expect(res.status).toBe(400);
  });

  it("rejects a negative duration", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", { ...validBody, durationSeconds: -1 }),
      env as never
    );
    expect(res.status).toBe(400);
  });

  it("upserts a ready media row and returns ok", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", validBody),
      env as never
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json).toEqual({ ok: true, pruned: 0 });
    expect(upsertReportMedia).toHaveBeenCalledWith(
      env.DB,
      expect.objectContaining({
        report_type: "daily",
        report_date: "2026-06-06",
        lang: "zh",
        kind: "video",
        status: "ready",
        r2_key: "media/daily/2026-06-06/zh/video.mp4",
        poster_r2_key: "media/daily/2026-06-06/zh/poster.jpg",
        captions_r2_key: "media/daily/2026-06-06/zh/captions.vtt",
        duration_seconds: 68,
      })
    );
    expect(deleteReportMediaBefore).not.toHaveBeenCalled();
  });

  it("stores failed status with error message", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", {
        reportType: "weekly",
        reportDate: "2026-06-01",
        lang: "en",
        status: "failed",
        r2Key: "media/weekly/2026-06-01/en/video.mp4",
        errorMessage: "render failed",
      }),
      env as never
    );
    expect(res.status).toBe(200);
    expect(upsertReportMedia).toHaveBeenCalledWith(
      env.DB,
      expect.objectContaining({ status: "failed", error_message: "render failed" })
    );
  });

  it("prunes media older than the retention window and deletes R2 objects", async () => {
    const env = makeEnv();
    vi.mocked(getExpiredReportMedia).mockResolvedValue({
      results: [
        {
          id: 1,
          report_type: "daily",
          report_date: "2026-05-01",
          lang: "zh",
          kind: "video",
          status: "ready",
          r2_key: "media/daily/2026-05-01/zh/video.mp4",
          poster_r2_key: "media/daily/2026-05-01/zh/poster.jpg",
          captions_r2_key: null,
          duration_seconds: 60,
          error_message: null,
          created_at: 1,
          updated_at: 1,
        },
      ],
    } as any);

    const res = await makeApp().request(
      "/internal/media/callback",
      jsonRequest("/internal/media/callback", validBody),
      env as never
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).pruned).toBe(1);
    expect(env.MEDIA.delete).toHaveBeenCalledWith("media/daily/2026-05-01/zh/video.mp4");
    expect(env.MEDIA.delete).toHaveBeenCalledWith("media/daily/2026-05-01/zh/poster.jpg");
    expect(deleteReportMediaBefore).toHaveBeenCalledWith(env.DB, expect.any(String));
  });
});

describe("POST /internal/media/cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getExpiredReportMedia).mockResolvedValue({ results: [] } as any);
  });

  it("rejects requests without the internal secret", async () => {
    const env = makeEnv();
    const res = await makeApp().request("/internal/media/cleanup", { method: "POST" }, env as never);
    expect(res.status).toBe(401);
  });

  it("returns the number of pruned rows", async () => {
    const env = makeEnv();
    const res = await makeApp().request(
      "/internal/media/cleanup",
      { method: "POST", headers: { Authorization: "Bearer test-secret" } },
      env as never
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, pruned: 0 });
  });
});

describe("GET /internal/reports/:type/:date", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects requests without the internal secret", async () => {
    const env = makeEnv();
    const res = await makeApp().request("/internal/reports/daily/2026-06-06", {}, env as never);
    expect(res.status).toBe(401);
  });

  it("rejects invalid type or date", async () => {
    const env = makeEnv();
    const badType = await makeApp().request(
      "/internal/reports/monthly/2026-06-06",
      { headers: { Authorization: "Bearer test-secret" } },
      env as never
    );
    expect(badType.status).toBe(400);
    const badDate = await makeApp().request(
      "/internal/reports/daily/not-a-date",
      { headers: { Authorization: "Bearer test-secret" } },
      env as never
    );
    expect(badDate.status).toBe(400);
  });

  it("returns 404 when the report does not exist", async () => {
    const env = makeEnv();
    vi.mocked(getSummaryByDate).mockResolvedValue(null);
    const res = await makeApp().request(
      "/internal/reports/daily/2026-06-06",
      { headers: { Authorization: "Bearer test-secret" } },
      env as never
    );
    expect(res.status).toBe(404);
  });

  it("returns the report summary and media rows", async () => {
    const env = makeEnv();
    vi.mocked(getSummaryByDate).mockResolvedValue({
      id: 1,
      summary_date: "2026-06-06",
      full_report_en: "EN",
      full_report_zh: "ZH",
      site_summaries: "{}",
      is_notified: 0,
      created_at: 1,
      updated_at: 1,
    } as any);
    vi.mocked(getReportMediaForDate).mockResolvedValue({
      results: [{ id: 1, lang: "zh", status: "ready" }],
    } as any);

    const res = await makeApp().request(
      "/internal/reports/daily/2026-06-06",
      { headers: { Authorization: "Bearer test-secret" } },
      env as never
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.reportType).toBe("daily");
    expect(json.reportDate).toBe("2026-06-06");
    expect(json.summary.full_report_en).toBe("EN");
    expect(json.media).toHaveLength(1);
    expect(getReportMediaForDate).toHaveBeenCalledWith(env.DB, "daily", "2026-06-06");
  });

  it("fetches weekly reports via getWeeklySummaryByDate", async () => {
    const env = makeEnv();
    vi.mocked(getWeeklySummaryByDate).mockResolvedValue({
      id: 1,
      week_start_date: "2026-06-01",
      full_report_en: "WEN",
      full_report_zh: "WZH",
      site_summaries: "{}",
      is_notified: 0,
      created_at: 1,
      updated_at: 1,
    } as any);

    const res = await makeApp().request(
      "/internal/reports/weekly/2026-06-01",
      { headers: { Authorization: "Bearer test-secret" } },
      env as never
    );
    expect(res.status).toBe(200);
    expect(getWeeklySummaryByDate).toHaveBeenCalledWith(env.DB, "2026-06-01");
  });
});
