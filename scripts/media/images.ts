import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export interface ReportLike {
  summary?: {
    full_report_en?: string;
    full_report_zh?: string;
    site_summaries?: string | Record<string, { en?: string; zh?: string } | string>;
    [key: string]: unknown;
  };
}

export interface CandidateLink {
  url: string;
  title: string;
  kind: "image" | "github" | "article";
}

export interface DownloadedImage {
  id: string;
  file: string;
  path: string;
  sourcePage: string;
  sourceUrl: string;
  title: string;
  width: number | null;
  height: number | null;
  bytes: number;
  contentType: string;
}

export interface SkippedLink {
  url: string;
  reason: string;
}

export interface ImageManifest {
  images: DownloadedImage[];
  skipped: SkippedLink[];
}

interface ImagePayload extends Omit<DownloadedImage, "id" | "file" | "path"> {
  data: Uint8Array;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif)(?:$|[?#])/i;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 180;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_HTML_CHARS = 500_000;
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

function safelyParseUrl(raw: string, base?: string): URL | null {
  try {
    const url = base ? new URL(raw, base) : new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

function isExcludedUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host === "google.com" || host.endsWith(".google.com")) return true;
  if (host === "news.ycombinator.com" && url.pathname.startsWith("/item")) return true;
  return false;
}

function classifyLink(url: URL): CandidateLink["kind"] {
  if (IMAGE_EXT_RE.test(url.pathname) || IMAGE_EXT_RE.test(url.href)) return "image";
  const host = url.hostname.toLowerCase();
  if ((host === "github.com" || host === "www.github.com") && url.pathname.split("/").filter(Boolean).length >= 2) {
    return "github";
  }
  return "article";
}

function collectReportTexts(report: ReportLike): string[] {
  const summary = report.summary;
  if (!summary) return [];
  const texts: string[] = [];
  for (const key of ["full_report_en", "full_report_zh"] as const) {
    const value = summary[key];
    if (typeof value === "string" && value.trim()) texts.push(value);
  }

  let siteSummaries: unknown = summary.site_summaries;
  if (typeof siteSummaries === "string") {
    try {
      siteSummaries = JSON.parse(siteSummaries);
    } catch {
      siteSummaries = null;
    }
  }
  if (siteSummaries && typeof siteSummaries === "object" && !Array.isArray(siteSummaries)) {
    for (const value of Object.values(siteSummaries as Record<string, unknown>)) {
      if (typeof value === "string") {
        texts.push(value);
      } else if (value && typeof value === "object") {
        for (const langValue of Object.values(value as Record<string, unknown>)) {
          if (typeof langValue === "string") texts.push(langValue);
        }
      }
    }
  }
  return texts;
}

export function extractCandidateLinks(report: ReportLike, limit = 12): CandidateLink[] {
  const seen = new Set<string>();
  const candidates: Array<CandidateLink & { order: number }> = [];

  const addCandidate = (rawUrl: string, title: string) => {
    const clean = rawUrl.replace(/[.,;:]+$/, "");
    const url = safelyParseUrl(clean);
    if (!url || isExcludedUrl(url)) return;
    const href = url.toString();
    if (seen.has(href)) return;
    seen.add(href);
    candidates.push({
      url: href,
      title: title.trim() || url.hostname,
      kind: classifyLink(url),
      order: candidates.length,
    });
  };

  for (const text of collectReportTexts(report)) {
    const markdownLink = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = markdownLink.exec(text)) !== null) {
      addCandidate(match[2], match[1]);
    }
    const bareUrl = /https?:\/\/[^\s<>()\[\]"]+/g;
    while ((match = bareUrl.exec(text)) !== null) {
      addCandidate(match[0], "");
    }
  }

  const rank: Record<CandidateLink["kind"], number> = { image: 0, github: 1, article: 2 };
  candidates.sort((a, b) => rank[a.kind] - rank[b.kind] || a.order - b.order);
  return candidates.slice(0, limit).map(({ order: _order, ...rest }) => rest);
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tag)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtml(value);
  }
  return attrs;
}

export function parseOgImage(html: string, pageUrl: string): string | null {
  const priorities = [
    "og:image",
    "og:image:secure_url",
    "og:image:url",
    "twitter:image",
    "twitter:image:src",
  ];
  const found = new Map<string, string>();

  const metaRe = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(match[0]);
    const key = (attrs.property || attrs.name || attrs.itemprop || "").toLowerCase();
    const content = attrs.content?.trim();
    if (key && content && !found.has(key)) found.set(key, content);
  }

  const linkRe = /<link\b[^>]*>/gi;
  while ((match = linkRe.exec(html)) !== null) {
    const attrs = parseAttributes(match[0]);
    const rel = (attrs.rel || "").toLowerCase();
    const href = attrs.href?.trim();
    if (rel.split(/\s+/).includes("image_src") && href && !found.has("image_src")) {
      found.set("image_src", href);
    }
  }

  for (const key of [...priorities, "image_src"]) {
    const raw = found.get(key);
    if (!raw) continue;
    const resolved = safelyParseUrl(raw, pageUrl);
    if (resolved) return resolved.toString();
  }
  return null;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.slice(start, end));
}

export function detectImageType(
  bytes: Uint8Array,
  contentType?: string | null
): { ext: string; contentType: string } | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 4) === "PNG") {
    return { ext: "png", contentType: "image/png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "GIF8") {
    return { ext: "gif", contentType: "image/gif" };
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return { ext: "webp", contentType: "image/webp" };
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(bytes, 8, 12))) {
    return { ext: "avif", contentType: "image/avif" };
  }

  const normalized = (contentType ?? "").split(";")[0].trim().toLowerCase();
  const byType: Record<string, { ext: string; contentType: string }> = {
    "image/png": { ext: "png", contentType: "image/png" },
    "image/jpeg": { ext: "jpg", contentType: "image/jpeg" },
    "image/jpg": { ext: "jpg", contentType: "image/jpeg" },
    "image/gif": { ext: "gif", contentType: "image/gif" },
    "image/webp": { ext: "webp", contentType: "image/webp" },
    "image/avif": { ext: "avif", contentType: "image/avif" },
  };
  return byType[normalized] ?? null;
}

function parseJpegDimensions(bytes: Uint8Array, view: DataView): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = bytes[offset + 1];
    while (marker === 0xff && offset + 2 < bytes.length) {
      offset += 1;
      marker = bytes[offset + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    if (offset + 4 >= bytes.length) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      const height = view.getUint16(offset + 5, false);
      const width = view.getUint16(offset + 7, false);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2) return null;
    offset += 2 + segmentLength;
  }
  return null;
}

export function parseImageDimensions(
  bytes: Uint8Array,
  ext: string
): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ext === "png") {
    if (bytes.length < 24) return null;
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (ext === "gif") {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (ext === "jpg") {
    return parseJpegDimensions(bytes, view);
  }
  return null;
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "image";
}

function githubRepo(url: URL): { owner: string; repo: string } | null {
  const host = url.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const owner = decodeURIComponent(segments[0]);
  const repo = decodeURIComponent(segments[1]).replace(/\.git$/, "");
  if (!owner || !repo) return null;
  return { owner, repo };
}

function isImageContentType(value: string | null): boolean {
  return Boolean(value && value.toLowerCase().startsWith("image/"));
}

async function downloadImage(params: {
  fetchImpl: FetchLike;
  url: string;
  title: string;
  sourcePage: string;
  timeoutMs: number;
}): Promise<ImagePayload> {
  const { fetchImpl, url, title, sourcePage, timeoutMs } = params;
  const res = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length === 0) throw new Error("empty image");
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("image too large");

  const contentTypeHeader = res.headers.get("content-type");
  const detected = detectImageType(bytes, contentTypeHeader);
  if (!detected) throw new Error(`not an image (${contentTypeHeader ?? "unknown content-type"})`);

  const dimensions = parseImageDimensions(bytes, detected.ext);
  if (dimensions) {
    if (dimensions.width < MIN_WIDTH || dimensions.height < MIN_HEIGHT) {
      throw new Error(`image too small (${dimensions.width}x${dimensions.height})`);
    }
  } else if (bytes.length < 2048) {
    throw new Error("image too small");
  }

  return {
    sourcePage,
    sourceUrl: url,
    title,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    bytes: bytes.length,
    contentType: detected.contentType,
    data: bytes,
  };
}

export async function prefetchReportImages(params: {
  report: ReportLike;
  outputDir: string;
  fetchImpl?: FetchLike;
  maxLinks?: number;
  maxImages?: number;
  timeoutMs?: number;
  logger?: (message: string) => void;
}): Promise<ImageManifest> {
  const fetchImpl = params.fetchImpl ?? (globalThis.fetch as FetchLike);
  const maxLinks = params.maxLinks ?? 12;
  const maxImages = params.maxImages ?? 6;
  const timeoutMs = params.timeoutMs ?? 12000;
  const logger = params.logger ?? (() => undefined);
  const links = extractCandidateLinks(params.report, maxLinks);
  const images: DownloadedImage[] = [];
  const skipped: SkippedLink[] = [];

  for (const link of links) {
    if (images.length >= maxImages) break;
    try {
      if (link.kind === "github") {
        const url = safelyParseUrl(link.url);
        const repo = url ? githubRepo(url) : null;
        if (!repo) throw new Error("not a GitHub repository URL");
        const targets = [
          `https://opengraph.githubassets.com/1/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`,
          `https://github.com/${encodeURIComponent(repo.owner)}.png?size=512`,
        ];
        let downloaded: ImagePayload | null = null;
        let lastError: unknown = null;
        for (const target of targets) {
          try {
            downloaded = await downloadImage({
              fetchImpl,
              url: target,
              title: link.title || `${repo.owner}/${repo.repo}`,
              sourcePage: link.url,
              timeoutMs,
            });
            break;
          } catch (err) {
            lastError = err;
          }
        }
        if (!downloaded) throw lastError ?? new Error("no image found");
        addImage(images, params.outputDir, downloaded);
        logger(`image: ${link.url} -> ${downloaded.sourceUrl}`);
        continue;
      }

      if (link.kind === "image") {
        const downloaded = await downloadImage({
          fetchImpl,
          url: link.url,
          title: link.title,
          sourcePage: link.url,
          timeoutMs,
        });
        addImage(images, params.outputDir, downloaded);
        logger(`image: ${link.url}`);
        continue;
      }

      const res = await fetchImpl(link.url, {
        headers: {
          "user-agent": USER_AGENT,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/*;q=0.8,*/*;q=0.7",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const contentType = res.headers.get("content-type");
      if (isImageContentType(contentType)) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length === 0) throw new Error("empty image");
        if (bytes.length > MAX_IMAGE_BYTES) throw new Error("image too large");
        const detected = detectImageType(bytes, contentType);
        if (!detected) throw new Error(`not an image (${contentType ?? "unknown content-type"})`);
        const dimensions = parseImageDimensions(bytes, detected.ext);
        if (dimensions && (dimensions.width < MIN_WIDTH || dimensions.height < MIN_HEIGHT)) {
          throw new Error(`image too small (${dimensions.width}x${dimensions.height})`);
        }
        if (!dimensions && bytes.length < 2048) throw new Error("image too small");
        addImage(images, params.outputDir, {
          sourcePage: link.url,
          sourceUrl: link.url,
          title: link.title,
          width: dimensions?.width ?? null,
          height: dimensions?.height ?? null,
          bytes: bytes.length,
          contentType: detected.contentType,
          data: bytes,
        });
        logger(`image: ${link.url}`);
        continue;
      }

      const html = (await res.text()).slice(0, MAX_HTML_CHARS);
      const imageUrl = parseOgImage(html, link.url);
      if (!imageUrl) throw new Error("no og:image found");
      const downloaded = await downloadImage({
        fetchImpl,
        url: imageUrl,
        title: link.title,
        sourcePage: link.url,
        timeoutMs,
      });
      addImage(images, params.outputDir, downloaded);
      logger(`image: ${link.url} -> ${imageUrl}`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      skipped.push({ url: link.url, reason: reason.slice(0, 200) });
      logger(`skip image: ${link.url} (${reason})`);
    }
  }

  mkdirSync(params.outputDir, { recursive: true });
  const manifest: ImageManifest = { images, skipped };
  writeFileSync(resolve(params.outputDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

function addImage(
  images: DownloadedImage[],
  outputDir: string,
  payload: ImagePayload
): void {
  const index = images.length + 1;
  const id = String(index).padStart(2, "0");
  const detected = detectImageType(payload.data, payload.contentType);
  const ext = detected?.ext ?? "jpg";
  const file = `${id}-${slugify(payload.title)}.${ext}`;
  const path = resolve(outputDir, file);
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(path, Buffer.from(payload.data));
  const { data: _data, ...rest } = payload;
  images.push({ ...rest, id, file, path });
}
