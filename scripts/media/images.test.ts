import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectImageType,
  extractCandidateLinks,
  parseImageDimensions,
  parseOgImage,
  prefetchReportImages,
  slugify,
} from "./images";

function makePng(width: number, height: number, size = 4096): Uint8Array {
  const buf = new Uint8Array(Math.max(size, 32));
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

function makeJpeg(width: number, height: number, size = 4096): Uint8Array {
  const buf = new Uint8Array(Math.max(size, 64));
  buf.set([0xff, 0xd8], 0);
  buf.set([0xff, 0xc0, 0x00, 0x11, 0x08], 2);
  const view = new DataView(buf.buffer);
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  return buf;
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "trend-catcher-images-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("extractCandidateLinks", () => {
  it("extracts, dedupes and prioritises links from reports and site summaries", () => {
    const report = {
      summary: {
        full_report_en:
          "**[anarlog](https://github.com/fastrepl/anarlog)** and [Circul](https://www.producthunt.com/products/circul). [image](https://lemmy.ml/pictrs/image/abc.jpeg).",
        full_report_zh:
          "[anarlog](https://github.com/fastrepl/anarlog) [search](https://www.google.com/search?q=granola) [HN](https://news.ycombinator.com/item?id=1)",
        site_summaries: JSON.stringify({
          github: {
            en: "- [VoiceStudio](https://github.com/debpalash/VoiceStudio) — local voice",
            zh: "- [VoiceStudio](https://github.com/debpalash/VoiceStudio)",
          },
          hackernews: {
            en: "- [Luxir](https://luxir.org/) — search",
          },
        }),
      },
    };

    const links = extractCandidateLinks(report);
    const urls = links.map((link) => link.url);
    expect(urls).toContain("https://github.com/fastrepl/anarlog");
    expect(urls).toContain("https://github.com/debpalash/VoiceStudio");
    expect(urls).toContain("https://lemmy.ml/pictrs/image/abc.jpeg");
    expect(urls).toContain("https://luxir.org/");
    expect(urls).not.toContain("https://www.google.com/search?q=granola");
    expect(urls).not.toContain("https://news.ycombinator.com/item?id=1");
    expect(urls.filter((url) => url === "https://github.com/fastrepl/anarlog")).toHaveLength(1);
    expect(links.find((link) => link.url.includes("abc.jpeg"))?.kind).toBe("image");
    expect(links[0].kind).not.toBe("article");
  });

  it("accepts site_summaries as an object and ignores malformed input", () => {
    const report = {
      summary: {
        full_report_en: "[A](not-a-url) [B](https://example.com/b)",
        site_summaries: {
          producthunt: { en: "[C](https://www.producthunt.com/products/c)" },
        },
      },
    };
    const links = extractCandidateLinks(report);
    expect(links.map((link) => link.url)).toEqual([
      "https://example.com/b",
      "https://www.producthunt.com/products/c",
    ]);
    expect(extractCandidateLinks({})).toEqual([]);
    expect(extractCandidateLinks({ summary: { site_summaries: "{invalid" } })).toEqual([]);
  });

  it("respects the limit", () => {
    const body = Array.from({ length: 10 }, (_, i) => `[P${i}](https://example.com/p${i})`).join(" ");
    expect(extractCandidateLinks({ summary: { full_report_en: body } }, 3)).toHaveLength(3);
  });
});

describe("parseOgImage", () => {
  it("reads og:image, twitter:image and relative URLs", () => {
    expect(
      parseOgImage(
        '<html><head><meta property="og:image" content="https://cdn.example.com/a.png?x=1&amp;y=2"></head></html>',
        "https://example.com/page"
      )
    ).toBe("https://cdn.example.com/a.png?x=1&y=2");

    expect(
      parseOgImage(
        '<meta content="/assets/hero.jpg" name="twitter:image"><meta name="twitter:card" content="summary">',
        "https://example.com/blog/post"
      )
    ).toBe("https://example.com/assets/hero.jpg");

    expect(
      parseOgImage(
        "<meta property='og:image' content='https://cdn.example.com/b.webp'>",
        "https://example.com/"
      )
    ).toBe("https://cdn.example.com/b.webp");
  });

  it("returns null when no usable image meta exists", () => {
    expect(parseOgImage("<html><head><title>x</title></head></html>", "https://example.com/")).toBeNull();
    expect(parseOgImage('<meta property="og:image" content="javascript:alert(1)">', "https://example.com/")).toBeNull();
    expect(parseOgImage('<meta property="og:image" content="">', "https://example.com/")).toBeNull();
  });
});

describe("image detection and dimensions", () => {
  it("detects image types from magic bytes and content types", () => {
    expect(detectImageType(makePng(1200, 600), null)).toEqual({ ext: "png", contentType: "image/png" });
    expect(detectImageType(makeJpeg(1200, 600), "image/jpeg")).toEqual({ ext: "jpg", contentType: "image/jpeg" });
    expect(detectImageType(new TextEncoder().encode("<html>blocked</html>"), "text/html")).toBeNull();
    expect(
      detectImageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), "image/webp")
    ).toEqual({ ext: "webp", contentType: "image/webp" });
  });

  it("parses PNG, JPEG and GIF dimensions", () => {
    expect(parseImageDimensions(makePng(1280, 720), "png")).toEqual({ width: 1280, height: 720 });
    expect(parseImageDimensions(makeJpeg(1200, 600), "jpg")).toEqual({ width: 1200, height: 600 });
    const gif = new Uint8Array(16);
    gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
    gif[6] = 0x40;
    gif[7] = 0x01;
    gif[8] = 0xf0;
    gif[9] = 0x00;
    expect(parseImageDimensions(gif, "gif")).toEqual({ width: 320, height: 240 });
    expect(parseImageDimensions(new Uint8Array(4), "png")).toBeNull();
  });

  it("slugifies titles for filenames", () => {
    expect(slugify("fastrepl/anarlog — local AI notepad")).toBe("fastrepl-anarlog-local-ai-notepad");
    expect(slugify("中文标题")).toBe("image");
    expect(slugify("")).toBe("image");
  });
});

describe("prefetchReportImages", () => {
  it("downloads GitHub social previews, direct images and og:image targets", async () => {
    const dir = makeTempDir();
    const png = makePng(1200, 600, 8192);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://opengraph.githubassets.com/1/fastrepl/anarlog") {
        return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (url === "https://lemmy.ml/pictrs/image/abc.jpeg") {
        return new Response(makeJpeg(1200, 800, 8192), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      if (url === "https://luxir.org/") {
        return new Response(
          '<html><head><meta property="og:image" content="https://luxir.org/hero.png"></head></html>',
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (url === "https://luxir.org/hero.png") {
        return new Response(makePng(1400, 800, 8192), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("blocked", { status: 403 });
    });

    const manifest = await prefetchReportImages({
      report: {
        summary: {
          full_report_en:
            "[anarlog](https://github.com/fastrepl/anarlog) [image](https://lemmy.ml/pictrs/image/abc.jpeg) [Luxir](https://luxir.org/)",
        },
      },
      outputDir: dir,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxLinks: 5,
      maxImages: 5,
    });

    expect(manifest.images).toHaveLength(3);
    expect(manifest.images.map((image) => image.sourcePage)).toEqual(
      expect.arrayContaining([
        "https://github.com/fastrepl/anarlog",
        "https://lemmy.ml/pictrs/image/abc.jpeg",
        "https://luxir.org/",
      ])
    );
    for (const image of manifest.images) {
      expect(existsSync(image.path)).toBe(true);
      expect(image.width).toBeGreaterThanOrEqual(320);
      expect(readFileSync(image.path).length).toBeGreaterThan(1000);
    }
    const onDisk = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    expect(onDisk.images).toHaveLength(3);
  });

  it("skips blocked, tiny and non-image responses without throwing", async () => {
    const dir = makeTempDir();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://blocked.example.com/") {
        return new Response("Just a moment...", { status: 403 });
      }
      if (url === "https://tiny.example.com/") {
        return new Response(
          '<meta property="og:image" content="https://tiny.example.com/icon.png">',
          { status: 200 }
        );
      }
      if (url === "https://tiny.example.com/icon.png") {
        return new Response(makePng(64, 64, 2048), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      if (url === "https://bad.example.com/") {
        return new Response(
          '<meta property="og:image" content="https://bad.example.com/fake.png">',
          { status: 200 }
        );
      }
      return new Response("<html>not an image</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });

    const manifest = await prefetchReportImages({
      report: {
        summary: {
          full_report_en:
            "[blocked](https://blocked.example.com/) [tiny](https://tiny.example.com/) [bad](https://bad.example.com/)",
        },
      },
      outputDir: dir,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(manifest.images).toEqual([]);
    expect(manifest.skipped.length).toBeGreaterThanOrEqual(3);
    expect(existsSync(join(dir, "manifest.json"))).toBe(true);
  });

  it("writes an empty manifest when the report has no links", async () => {
    const dir = makeTempDir();
    const manifest = await prefetchReportImages({
      report: { summary: { full_report_en: "No links here." } },
      outputDir: dir,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(manifest).toEqual({ images: [], skipped: [] });
    expect(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))).toEqual({
      images: [],
      skipped: [],
    });
  });
});
