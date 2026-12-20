import { Hono } from "hono";
import type { Queue } from "@cloudflare/workers-types";
import {
  subscribeEmail,
  getHomeTimeline,
  getSummaryByDate,
  getWeeklySummaryByDate,
  getReportMediaForDate,
  upsertReportMedia,
  getExpiredReportMedia,
  deleteReportMediaBefore,
} from "../db/client";
import { sendDailyEmail, sendWeeklyEmail } from "../notifier/email";
import { getTodayDateString, getLastWeekMonday, getDateDaysAgo } from "../utils/date";
import { detectLang, t } from "../i18n";
import type { Bindings } from "../index";
import type { TaskMessage } from "../tasks/generator";

const BASE_URL = "https://trendcatcher.guoshaotech.com";
const PAGE_SIZE = 20;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const REPORT_TYPES = new Set(["daily", "weekly"]);
const MEDIA_LANGS = new Set(["en", "zh"]);
const MEDIA_STATUSES = new Set(["pending", "ready", "failed"]);
const DEFAULT_MEDIA_RETENTION_DAYS = 14;

interface MediaCallbackBody {
  reportType?: unknown;
  reportDate?: unknown;
  lang?: unknown;
  kind?: unknown;
  status?: unknown;
  r2Key?: unknown;
  posterR2Key?: unknown;
  captionsR2Key?: unknown;
  durationSeconds?: unknown;
  errorMessage?: unknown;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidMediaKey(value: unknown, prefix: string): value is string {
  return isNonEmptyString(value) && value.startsWith(prefix) && !value.includes("..");
}

function getRetentionDays(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MEDIA_RETENTION_DAYS;
}

async function pruneExpiredMedia(env: Bindings): Promise<number> {
  const cutoff = getDateDaysAgo(getRetentionDays(env.MEDIA_RETENTION_DAYS));
  const rows = (await getExpiredReportMedia(env.DB, cutoff)).results ?? [];
  if (rows.length === 0) return 0;

  if (env.MEDIA) {
    for (const row of rows) {
      for (const key of [row.r2_key, row.poster_r2_key, row.captions_r2_key]) {
        if (!key) continue;
        try {
          await env.MEDIA.delete(key);
        } catch (err) {
          console.error(`[media] Failed to delete R2 object ${key}:`, err);
        }
      }
    }
  }

  await deleteReportMediaBefore(env.DB, cutoff);
  return rows.length;
}

const api = new Hono<{ Bindings: Bindings }>();

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

api.get("/api/timeline", async (c) => {
  const { DB } = c.env;
  const cursorStr = c.req.query("cursor");
  const cursor = cursorStr ? parseInt(cursorStr, 10) : undefined;

  const result = await getHomeTimeline(DB, cursor, PAGE_SIZE);
  const rows = result.results ?? [];
  const hasMore = rows.length > PAGE_SIZE;
  const items = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const nextCursor = hasMore ? String(items[items.length - 1].created_at) : null;

  return c.json({ items, nextCursor });
});

api.post("/api/subscribe", async (c) => {
  const { DB, EMAIL } = c.env;
  const lang = detectLang(c.req.raw);

  let body: { email?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: t(lang, "newsletter.invalid_email") }, 400);
  }

  const email = (body.email ?? "").trim().toLowerCase();
  if (!email || !isValidEmail(email)) {
    return c.json({ error: t(lang, "newsletter.invalid_email") }, 400);
  }

  const token = crypto.randomUUID();

  try {
    await subscribeEmail(DB, email, lang, token);

    const confirmUrl = `${BASE_URL}/api/confirm?token=${encodeURIComponent(token)}&lang=${lang}`;
    await EMAIL.send({
      to: email,
      from: { email: "trendcatcher@guoshaotech.com", name: "Trend Catcher" },
      subject: t(lang, "email.confirm_subject"),
      html: `<div style="font-family: Charter, Georgia, 'TsangerJinKai02', 'Source Han Serif SC', 'Songti SC', Georgia, serif; background: #f5f4ed; color: #141413; padding: 24px; line-height: 1.55;"><p style="margin: 0 0 12px;">${lang === "zh" ? "请点击以下链接确认订阅猎趋：" : "Please click the link below to confirm your subscription:"}</p><p style="margin: 0;"><a href="${confirmUrl}" style="color: #1B365D;">${confirmUrl}</a></p></div>`,
      text: `${lang === "zh" ? "请点击以下链接确认订阅猎趋：" : "Please click the link below to confirm your subscription:"} ${confirmUrl}`,
    });
  } catch (err) {
    const e = err as Error;
    console.error("[subscribe] Failed:", e.message);
    return c.json({ error: t(lang, "newsletter.already_exists") }, 409);
  }

  return c.json({ ok: true, message: t(lang, "newsletter.sub_success") });
});

api.post("/internal/aggregate", async (c) => {
  const { DB, SCRAPE_QUEUE, INTERNAL_SECRET } = c.env;

  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const date = getTodayDateString();
  const queue = SCRAPE_QUEUE as unknown as Queue<TaskMessage>;

  let body: { date?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }

  const requestedDate = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : date;

  await queue.send({
    id: `manual_${requestedDate}_daily`,
    scheduled_date: requestedDate,
    website: "daily",
    item: "aggregate",
    type: "manual-daily",
  });

  return c.json({ ok: true, message: `Daily aggregation triggered for ${requestedDate}` });
});

api.post("/internal/weekly-aggregate", async (c) => {
  const { DB, SCRAPE_QUEUE, INTERNAL_SECRET } = c.env;

  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const weekStartDate = getLastWeekMonday();
  const queue = SCRAPE_QUEUE as unknown as Queue<TaskMessage>;

  await queue.send({
    id: `manual_${weekStartDate}_weekly`,
    scheduled_date: weekStartDate,
    website: "weekly",
    item: "aggregate",
    type: "manual-weekly",
  });

  return c.json({ ok: true, message: "Weekly aggregation triggered" });
});

api.post("/internal/send-email", async (c) => {
  const { DB, EMAIL, INTERNAL_SECRET } = c.env;

  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let body: { date?: string; type?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const { date, type } = body;

  if (!date || !type) {
    return c.json({ error: "date and type are required" }, 400);
  }
  if (type !== "daily" && type !== "weekly") {
    return c.json({ error: "type must be 'daily' or 'weekly'" }, 400);
  }

  console.log(`[internal] Manual send-email requested: type=${type} date=${date}`);

  const success = type === "daily"
    ? await sendDailyEmail(DB, EMAIL, date, BASE_URL)
    : await sendWeeklyEmail(DB, EMAIL, date, BASE_URL);

  if (!success) {
    return c.json({ ok: false, error: "Email send failed — check logs for details" }, 500);
  }

  return c.json({ ok: true, message: `Email sent for ${type} ${date}` });
});


api.post("/internal/media/callback", async (c) => {
  const { DB, INTERNAL_SECRET } = c.env;

  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  let body: MediaCallbackBody;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  if (!isNonEmptyString(body.reportType) || !REPORT_TYPES.has(body.reportType)) {
    return c.json({ error: "reportType must be 'daily' or 'weekly'" }, 400);
  }
  if (!isNonEmptyString(body.reportDate) || !DATE_PATTERN.test(body.reportDate)) {
    return c.json({ error: "reportDate must be YYYY-MM-DD" }, 400);
  }
  if (!isNonEmptyString(body.lang) || !MEDIA_LANGS.has(body.lang)) {
    return c.json({ error: "lang must be 'en' or 'zh'" }, 400);
  }
  if (!isNonEmptyString(body.status) || !MEDIA_STATUSES.has(body.status)) {
    return c.json({ error: "status must be 'pending', 'ready' or 'failed'" }, 400);
  }
  const kind = body.kind === undefined ? "video" : body.kind;
  if (!isNonEmptyString(kind)) {
    return c.json({ error: "kind must be a non-empty string" }, 400);
  }

  const reportType = body.reportType as "daily" | "weekly";
  const reportDate = body.reportDate;
  const lang = body.lang;
  const status = body.status as "pending" | "ready" | "failed";
  const prefix = `media/${reportType}/${reportDate}/${lang}/`;

  if (!isValidMediaKey(body.r2Key, prefix)) {
    return c.json({ error: `r2Key must start with ${prefix}` }, 400);
  }
  if (body.posterR2Key !== undefined && body.posterR2Key !== null && !isValidMediaKey(body.posterR2Key, prefix)) {
    return c.json({ error: `posterR2Key must start with ${prefix}` }, 400);
  }
  if (body.captionsR2Key !== undefined && body.captionsR2Key !== null && !isValidMediaKey(body.captionsR2Key, prefix)) {
    return c.json({ error: `captionsR2Key must start with ${prefix}` }, 400);
  }

  let durationSeconds: number | null = null;
  if (body.durationSeconds !== undefined && body.durationSeconds !== null) {
    if (typeof body.durationSeconds !== "number" || !Number.isFinite(body.durationSeconds) || body.durationSeconds < 0) {
      return c.json({ error: "durationSeconds must be a non-negative number" }, 400);
    }
    durationSeconds = Math.round(body.durationSeconds);
  }

  let errorMessage: string | null = null;
  if (body.errorMessage !== undefined && body.errorMessage !== null) {
    if (typeof body.errorMessage !== "string") {
      return c.json({ error: "errorMessage must be a string" }, 400);
    }
    errorMessage = body.errorMessage;
  }

  await upsertReportMedia(DB, {
    report_type: reportType,
    report_date: reportDate,
    lang,
    kind,
    status,
    r2_key: body.r2Key,
    poster_r2_key: typeof body.posterR2Key === "string" ? body.posterR2Key : null,
    captions_r2_key: typeof body.captionsR2Key === "string" ? body.captionsR2Key : null,
    duration_seconds: durationSeconds,
    error_message: errorMessage,
  });

  let pruned = 0;
  try {
    pruned = await pruneExpiredMedia(c.env);
  } catch (err) {
    console.error("[media] Failed to prune expired media:", err);
  }

  return c.json({ ok: true, pruned });
});

api.post("/internal/media/cleanup", async (c) => {
  const { INTERNAL_SECRET } = c.env;

  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const pruned = await pruneExpiredMedia(c.env);
  return c.json({ ok: true, pruned });
});

api.get("/internal/reports/:type/:date", async (c) => {
  const { DB, INTERNAL_SECRET } = c.env;

  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${INTERNAL_SECRET}`) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const reportType = c.req.param("type");
  const reportDate = c.req.param("date");
  if (!REPORT_TYPES.has(reportType) || !DATE_PATTERN.test(reportDate)) {
    return c.json({ error: "Invalid report type or date" }, 400);
  }

  const type = reportType as "daily" | "weekly";
  const summary =
    type === "daily"
      ? await getSummaryByDate(DB, reportDate)
      : await getWeeklySummaryByDate(DB, reportDate);
  if (!summary) {
    return c.json({ error: "Report not found" }, 404);
  }

  const media = (await getReportMediaForDate(DB, type, reportDate)).results ?? [];
  return c.json({ reportType: type, reportDate, summary, media });
});

export default api;
