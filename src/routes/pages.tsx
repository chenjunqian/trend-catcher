import { Hono } from "hono";
import Home from "./home";
import Report from "./report";
import {
  ConfirmPage,
  UnsubscribePage,
  UnsubscribeSuccessPage,
  NotFoundPage,
  OfflinePage,
} from "./newsletter";
import { getSummaryByDate, getWeeklySummaryByDate, getHomeTimeline, getReportMedia } from "../db/client";
import { confirmSubscription, unsubscribeByToken, getSubscriberByToken } from "../db/client";
import { detectLang, t } from "../i18n";
import type { Lang } from "../i18n";
import { manifest } from "../pwa/manifest";
import { resolveReportVideo } from "../utils/media";
import type { ReportVideo } from "../utils/media";
import type { Bindings } from "../index";

const PAGE_SIZE = 20;

const pages = new Hono<{ Bindings: Bindings }>();

async function loadReportVideo(
  env: Bindings,
  reportType: "daily" | "weekly",
  date: string,
  lang: Lang
): Promise<ReportVideo | null> {
  const media = await getReportMedia(env.DB, reportType, date, lang);
  return resolveReportVideo(env.MEDIA_BASE_URL, media);
}

function parseRangeHeader(header: string, total: number): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return null;
  if (!startStr) {
    const suffix = parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const length = Math.min(suffix, total);
    return { offset: total - length, length };
  }
  const offset = parseInt(startStr, 10);
  if (!Number.isFinite(offset) || offset < 0 || offset >= total) return null;
  if (endStr) {
    const end = Math.min(parseInt(endStr, 10), total - 1);
    if (!Number.isFinite(end) || end < offset) return null;
    return { offset, length: end - offset + 1 };
  }
  return { offset, length: total - offset };
}

function contentTypeFor(key: string): string {
  if (key.endsWith(".mp4")) return "video/mp4";
  if (key.endsWith(".jpg") || key.endsWith(".jpeg")) return "image/jpeg";
  if (key.endsWith(".png")) return "image/png";
  if (key.endsWith(".vtt")) return "text/vtt; charset=utf-8";
  return "application/octet-stream";
}

pages.get("/media/*", async (c) => {
  const bucket = c.env.MEDIA;
  if (!bucket) return c.notFound();

  const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/+/, ""));
  if (!key.startsWith("media/") || key.includes("..")) return c.notFound();

  const rangeHeader = c.req.header("Range");
  if (!rangeHeader) {
    const object = await bucket.get(key);
    if (!object) return c.notFound();
    return new Response(object.body as unknown as BodyInit, {
      headers: {
        "Content-Type": object.httpMetadata?.contentType ?? contentTypeFor(key),
        "Content-Length": String(object.size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
        "ETag": object.httpEtag,
      },
    });
  }

  const head = await bucket.head(key);
  if (!head) return c.notFound();
  const range = parseRangeHeader(rangeHeader, head.size);
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${head.size}` },
    });
  }
  const object = await bucket.get(key, { range });
  if (!object) return c.notFound();
  return new Response(object.body as unknown as BodyInit, {
    status: 206,
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? contentTypeFor(key),
      "Content-Length": String(range.length),
      "Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=86400",
      "ETag": object.httpEtag,
    },
  });
});

pages.get("/", async (c) => {
  const { DB } = c.env;
  const lang = detectLang(c.req.raw);

  const result = await getHomeTimeline(DB, undefined, PAGE_SIZE);
  const rows = result.results ?? [];
  const hasMore = rows.length > PAGE_SIZE;
  const items = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const nextCursor = hasMore ? String(items[items.length - 1].created_at) : null;

  return c.html(
    <Home
      items={items}
      nextCursor={nextCursor}
      lang={lang}
      path={c.req.path}
    />
  );
});

pages.get("/reports/weekly/:date", async (c) => {
  const { DB } = c.env;
  const lang = detectLang(c.req.raw);
  const date = c.req.param("date");
  const summary = await getWeeklySummaryByDate(DB, date);

  if (!summary) {
    return c.notFound();
  }

  const video = await loadReportVideo(c.env, "weekly", date, lang);
  return c.html(<Report summary={summary} lang={lang} path={c.req.path} isWeekly={true} video={video} />);
});

pages.get("/reports/:date", async (c) => {
  const { DB } = c.env;
  const lang = detectLang(c.req.raw);
  const date = c.req.param("date");
  const summary = await getSummaryByDate(DB, date);

  if (!summary) {
    return c.notFound();
  }

  const video = await loadReportVideo(c.env, "daily", date, lang);
  return c.html(<Report summary={summary} lang={lang} path={c.req.path} video={video} />);
});

pages.get("/api/confirm", async (c) => {
  const { DB } = c.env;
  const lang = detectLang(c.req.raw);

  const token = c.req.query("token") ?? "";
  if (!token) {
    return c.html(
      <NotFoundPage
        lang={lang}
        path={c.req.path}
        message={t(lang, "newsletter.not_found")}
      />,
      404
    );
  }

  const result = await confirmSubscription(DB, token);
  if (!result.meta.changes) {
    return c.html(
      <NotFoundPage
        lang={lang}
        path={c.req.path}
        message={t(lang, "newsletter.not_found")}
      />,
      404
    );
  }

  return c.html(<ConfirmPage lang={lang} path={c.req.path} />);
});

pages.get("/unsubscribe", async (c) => {
  const { DB } = c.env;
  const lang = detectLang(c.req.raw);

  const token = c.req.query("token") ?? "";
  if (!token) {
    return c.html(
      <NotFoundPage
        lang={lang}
        path={c.req.path}
        message={t(lang, "newsletter.not_found")}
      />,
      404
    );
  }

  const subscriber = await getSubscriberByToken(DB, token);
  if (!subscriber) {
    return c.html(
      <NotFoundPage
        lang={lang}
        path={c.req.path}
        message={t(lang, "newsletter.not_found")}
      />,
      404
    );
  }

  return c.html(<UnsubscribePage lang={lang} path={c.req.path} token={token} />);
});

pages.post("/unsubscribe", async (c) => {
  const { DB } = c.env;
  const lang = detectLang(c.req.raw);

  let body: { token?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    try {
      const formData = await c.req.formData();
      body = { token: formData.get("token")?.toString() ?? "" };
    } catch {
      return c.html(
        <NotFoundPage
          lang={lang}
          path={c.req.path}
          message={t(lang, "newsletter.not_found")}
        />,
        404
      );
    }
  }

  const token = body.token ?? "";
  if (!token) {
    return c.html(
      <NotFoundPage
        lang={lang}
        path={c.req.path}
        message={t(lang, "newsletter.not_found")}
      />,
      404
    );
  }

  await unsubscribeByToken(DB, token);

  return c.html(<UnsubscribeSuccessPage lang={lang} path={c.req.path} />);
});

pages.get("/manifest.json", (c) => {
  return c.json(manifest);
});

pages.get("/offline", (c) => {
  const lang = detectLang(c.req.raw);
  return c.html(<OfflinePage lang={lang} path={c.req.path} />);
});

export default pages;
