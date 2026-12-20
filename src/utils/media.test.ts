import { describe, it, expect } from "vitest";
import { buildMediaUrl, resolveReportVideo } from "./media";

describe("buildMediaUrl", () => {
  it("joins the base URL and key", () => {
    expect(buildMediaUrl("https://media.example.com", "media/daily/2026-06-06/zh/video.mp4"))
      .toBe("https://media.example.com/media/daily/2026-06-06/zh/video.mp4");
  });

  it("trims trailing slashes from the base and leading slashes from the key", () => {
    expect(buildMediaUrl("https://media.example.com///", "/media/a.mp4"))
      .toBe("https://media.example.com/media/a.mp4");
  });

  it("falls back to a same-origin /media path when base is empty", () => {
    expect(buildMediaUrl("", "media/daily/2026-06-06/en/video.mp4"))
      .toBe("/media/daily/2026-06-06/en/video.mp4");
    expect(buildMediaUrl(undefined, "media/a.mp4")).toBe("/media/a.mp4");
  });

  it("appends a version query parameter when provided", () => {
    expect(buildMediaUrl("https://media.example.com", "media/a.mp4", 1700000000))
      .toBe("https://media.example.com/media/a.mp4?v=1700000000");
  });

  it("does not append a version for empty values", () => {
    expect(buildMediaUrl("https://media.example.com", "media/a.mp4", "")).toBe(
      "https://media.example.com/media/a.mp4"
    );
  });
});

describe("resolveReportVideo", () => {
  const baseRow = {
    status: "ready",
    r2_key: "media/daily/2026-06-06/zh/video.mp4",
    poster_r2_key: "media/daily/2026-06-06/zh/poster.jpg",
    captions_r2_key: "media/daily/2026-06-06/zh/captions.vtt",
    updated_at: 1234,
  };

  it("returns null for missing or non-ready rows", () => {
    expect(resolveReportVideo("https://media.example.com", null)).toBeNull();
    expect(resolveReportVideo("https://media.example.com", { ...baseRow, status: "pending" }))
      .toBeNull();
    expect(resolveReportVideo("https://media.example.com", { ...baseRow, status: "failed" }))
      .toBeNull();
  });

  it("builds versioned video, poster and caption URLs", () => {
    expect(resolveReportVideo("https://media.example.com", baseRow)).toEqual({
      src: "https://media.example.com/media/daily/2026-06-06/zh/video.mp4?v=1234",
      poster: "https://media.example.com/media/daily/2026-06-06/zh/poster.jpg?v=1234",
      captions: "https://media.example.com/media/daily/2026-06-06/zh/captions.vtt?v=1234",
    });
  });

  it("omits optional poster and captions when absent", () => {
    const row = { ...baseRow, poster_r2_key: null, captions_r2_key: null };
    expect(resolveReportVideo("https://media.example.com", row)).toEqual({
      src: "https://media.example.com/media/daily/2026-06-06/zh/video.mp4?v=1234",
      poster: undefined,
      captions: undefined,
    });
  });
});
