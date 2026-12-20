import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import pages from "./pages";
import type { Bindings } from "../index";

function makeApp() {
  const app = new Hono<{ Bindings: Bindings }>();
  app.route("/", pages);
  return app;
}

function fakeBucket(size = 1000) {
  const object = {
    body: "media-bytes",
    size,
    httpEtag: '"etag-1"',
    httpMetadata: { contentType: "video/mp4" },
  };
  return {
    get: vi.fn().mockResolvedValue(object),
    head: vi.fn().mockResolvedValue({ size }),
    delete: vi.fn().mockResolvedValue(undefined),
  };
}

function makeEnv(bucket?: unknown) {
  return { DB: {}, MEDIA: bucket } as unknown as Bindings;
}

describe("GET /media/*", () => {
  it("returns 404 when there is no R2 binding", async () => {
    const res = await makeApp().request("/media/daily/2026-06-06/zh/video.mp4", {}, makeEnv());
    expect(res.status).toBe(404);
  });

  it("serves the full object with cache and range headers", async () => {
    const bucket = fakeBucket(1000);
    const res = await makeApp().request("/media/daily/2026-06-06/zh/video.mp4", {}, makeEnv(bucket));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Content-Length")).toBe("1000");
    expect(res.headers.get("Accept-Ranges")).toBe("bytes");
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(bucket.get).toHaveBeenCalledWith("media/daily/2026-06-06/zh/video.mp4");
  });

  it("infers content type from the key when metadata is missing", async () => {
    const bucket = fakeBucket(100);
    bucket.get.mockResolvedValue({
      body: "vtt",
      size: 100,
      httpEtag: '"e"',
      httpMetadata: {},
    } as any);
    const res = await makeApp().request("/media/daily/2026-06-06/zh/captions.vtt", {}, makeEnv(bucket));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
  });

  it("serves byte ranges with 206 and Content-Range", async () => {
    const bucket = fakeBucket(1000);
    const res = await makeApp().request(
      "/media/daily/2026-06-06/zh/video.mp4",
      { headers: { Range: "bytes=100-199" } },
      makeEnv(bucket)
    );
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe("bytes 100-199/1000");
    expect(res.headers.get("Content-Length")).toBe("100");
    expect(bucket.get).toHaveBeenCalledWith("media/daily/2026-06-06/zh/video.mp4", {
      range: { offset: 100, length: 100 },
    });
  });

  it("serves open-ended and suffix ranges", async () => {
    const bucket = fakeBucket(1000);
    const open = await makeApp().request(
      "/media/daily/2026-06-06/zh/video.mp4",
      { headers: { Range: "bytes=900-" } },
      makeEnv(bucket)
    );
    expect(open.status).toBe(206);
    expect(open.headers.get("Content-Range")).toBe("bytes 900-999/1000");

    const suffix = await makeApp().request(
      "/media/daily/2026-06-06/zh/video.mp4",
      { headers: { Range: "bytes=-100" } },
      makeEnv(bucket)
    );
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("Content-Range")).toBe("bytes 900-999/1000");
  });

  it("returns 416 for an unsatisfiable range", async () => {
    const bucket = fakeBucket(1000);
    const res = await makeApp().request(
      "/media/daily/2026-06-06/zh/video.mp4",
      { headers: { Range: "bytes=5000-6000" } },
      makeEnv(bucket)
    );
    expect(res.status).toBe(416);
    expect(res.headers.get("Content-Range")).toBe("bytes */1000");
  });

  it("rejects keys outside the media prefix", async () => {
    const bucket = fakeBucket();
    const res = await makeApp().request("/media/%2e%2e/secret.txt", {}, makeEnv(bucket));
    expect(res.status).toBe(404);
    expect(bucket.get).not.toHaveBeenCalled();
  });
});
