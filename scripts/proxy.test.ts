import { describe, it, expect, vi, afterEach } from "vitest";
import {
  detectProxyUrl,
  isConnectionError,
  wrapFetchWithProxyFallback,
} from "./proxy";

function connectionError(code = "ECONNREFUSED"): Error {
  const err = new TypeError("fetch failed");
  (err as Error & { cause: { code: string } }).cause = { code };
  return err;
}

describe("detectProxyUrl", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("prefers https_proxy then HTTPS_PROXY", () => {
    process.env.https_proxy = "http://127.0.0.1:8888";
    process.env.HTTPS_PROXY = "http://127.0.0.1:7777";
    expect(detectProxyUrl()).toBe("http://127.0.0.1:8888");
  });

  it("falls back to the local 7890 proxy when no env var is set", () => {
    delete process.env.https_proxy;
    delete process.env.HTTPS_PROXY;
    delete process.env.http_proxy;
    delete process.env.HTTP_PROXY;
    delete process.env.PROXY_URL;
    expect(detectProxyUrl()).toBe("http://127.0.0.1:7890");
  });

  it("returns null when the proxy value is explicitly blank (proxy fallback disabled)", () => {
    process.env.https_proxy = "   ";
    expect(detectProxyUrl()).toBeNull();
  });
});

describe("isConnectionError", () => {
  it("recognises undici fetch failures", () => {
    expect(isConnectionError(connectionError("ECONNREFUSED"))).toBe(true);
    expect(isConnectionError(connectionError("ENOTFOUND"))).toBe(true);
    expect(isConnectionError(new TypeError("fetch failed"))).toBe(true);
  });

  it("rejects HTTP and unrelated errors", () => {
    expect(isConnectionError(new Error("HTTP 500"))).toBe(false);
    expect(isConnectionError(new TypeError("invalid url"))).toBe(false);
    expect(isConnectionError("nope")).toBe(false);
  });
});

describe("wrapFetchWithProxyFallback", () => {
  it("returns the original fetch when no proxy is configured", () => {
    const original = vi.fn() as unknown as typeof fetch;
    expect(wrapFetchWithProxyFallback(original, null)).toBe(original);
  });

  it("stays direct when the first request succeeds", async () => {
    const original = vi.fn().mockResolvedValue(new Response("ok")) as unknown as typeof fetch;
    const enableProxy = vi.fn();
    const fetchWithFallback = wrapFetchWithProxyFallback(original, "http://127.0.0.1:7890", {
      enableProxy,
      logger: vi.fn(),
    });

    const res = await fetchWithFallback("https://example.com");
    expect(await res.text()).toBe("ok");
    expect(original).toHaveBeenCalledTimes(1);
    expect(enableProxy).not.toHaveBeenCalled();
  });

  it("retries through the proxy after a connection failure", async () => {
    const original = vi
      .fn()
      .mockRejectedValueOnce(connectionError())
      .mockResolvedValueOnce(new Response("via-proxy")) as unknown as typeof fetch;
    const enableProxy = vi.fn();
    const logger = vi.fn();
    const fetchWithFallback = wrapFetchWithProxyFallback(original, "http://127.0.0.1:7890", {
      enableProxy,
      logger,
    });

    const res = await fetchWithFallback("https://example.com");
    expect(await res.text()).toBe("via-proxy");
    expect(enableProxy).toHaveBeenCalledTimes(1);
    expect(logger).toHaveBeenCalledWith(expect.stringContaining("[proxy] direct connection failed"));
    expect(original).toHaveBeenCalledTimes(2);

    await fetchWithFallback("https://example.com");
    expect(original).toHaveBeenCalledTimes(3);
    expect(enableProxy).toHaveBeenCalledTimes(1);
  });

  it("keeps the direct error when the proxy retry also fails", async () => {
    const direct = connectionError();
    const original = vi
      .fn()
      .mockRejectedValueOnce(direct)
      .mockRejectedValueOnce(new Error("proxy down")) as unknown as typeof fetch;
    const enableProxy = vi.fn();
    const disableProxy = vi.fn();
    const logger = vi.fn();
    const fetchWithFallback = wrapFetchWithProxyFallback(original, "http://127.0.0.1:7890", {
      enableProxy,
      disableProxy,
      logger,
    });

    await expect(fetchWithFallback("https://example.com")).rejects.toBe(direct);
    expect(disableProxy).toHaveBeenCalledTimes(1);
    expect(logger).toHaveBeenCalledWith(expect.stringContaining("retry via"));
  });

  it("does not fall back for aborted requests", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException("aborted", "AbortError");
    const original = vi.fn().mockRejectedValue(abortError) as unknown as typeof fetch;
    const enableProxy = vi.fn();
    const fetchWithFallback = wrapFetchWithProxyFallback(original, "http://127.0.0.1:7890", {
      enableProxy,
    });

    await expect(
      fetchWithFallback("https://example.com", { signal: controller.signal })
    ).rejects.toBe(abortError);
    expect(enableProxy).not.toHaveBeenCalled();
  });

  it("does not fall back for non-connection errors", async () => {
    const err = new Error("bad request");
    const original = vi.fn().mockRejectedValue(err) as unknown as typeof fetch;
    const enableProxy = vi.fn();
    const fetchWithFallback = wrapFetchWithProxyFallback(original, "http://127.0.0.1:7890", {
      enableProxy,
    });

    await expect(fetchWithFallback("https://example.com")).rejects.toBe(err);
    expect(enableProxy).not.toHaveBeenCalled();
  });
});
