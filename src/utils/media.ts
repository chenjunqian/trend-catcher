export interface ReportVideo {
  src: string;
  poster?: string;
  captions?: string;
}

export interface MediaAssetRow {
  status: string;
  r2_key: string;
  poster_r2_key?: string | null;
  captions_r2_key?: string | null;
  updated_at?: number;
}

export function buildMediaUrl(
  mediaBaseUrl: string | undefined,
  key: string,
  version?: number | string
): string {
  const base = (mediaBaseUrl ?? "").trim().replace(/\/+$/, "");
  const path = key.replace(/^\/+/, "");
  const url = base ? `${base}/${path}` : `/${path}`;
  if (version === undefined || version === null || version === "") return url;
  return `${url}?v=${encodeURIComponent(String(version))}`;
}

export function resolveReportVideo(
  mediaBaseUrl: string | undefined,
  row: MediaAssetRow | null
): ReportVideo | null {
  if (!row || row.status !== "ready" || !row.r2_key) return null;
  const version = row.updated_at;
  return {
    src: buildMediaUrl(mediaBaseUrl, row.r2_key, version),
    poster: row.poster_r2_key
      ? buildMediaUrl(mediaBaseUrl, row.poster_r2_key, version)
      : undefined,
    captions: row.captions_r2_key
      ? buildMediaUrl(mediaBaseUrl, row.captions_r2_key, version)
      : undefined,
  };
}
