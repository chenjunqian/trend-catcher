import { Agent, ProxyAgent, setGlobalDispatcher } from "undici";

const DEFAULT_PROXY_URL = "http://127.0.0.1:7890";

const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "ECONNRESET",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export function detectProxyUrl(): string | null {
  const raw =
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY ||
    process.env.PROXY_URL ||
    DEFAULT_PROXY_URL;
  return raw.trim() || null;
}

export function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const causeCode = (err as Error & { cause?: { code?: unknown } }).cause?.code;
  const ownCode = (err as Error & { code?: unknown }).code;
  for (const code of [causeCode, ownCode]) {
    if (code && CONNECTION_ERROR_CODES.has(String(code))) return true;
  }
  return err.name === "TypeError" && /fetch failed/i.test(err.message);
}

export interface ProxyFallbackDeps {
  enableProxy?: () => void;
  disableProxy?: () => void;
  logger?: (message: string) => void;
}

export function wrapFetchWithProxyFallback(
  originalFetch: typeof fetch,
  proxyUrl: string | null,
  deps: ProxyFallbackDeps = {}
): typeof fetch {
  if (!proxyUrl) return originalFetch;

  let proxyEnabled = false;
  const enableProxy = deps.enableProxy ?? (() => {
    setGlobalDispatcher(
      new ProxyAgent({ uri: new URL(proxyUrl), requestTls: { rejectUnauthorized: false } })
    );
  });
  const disableProxy = deps.disableProxy ?? (() => {
    setGlobalDispatcher(new Agent());
  });
  const logger = deps.logger ?? ((message: string) => console.log(message));

  return async (input, init) => {
    if (proxyEnabled) return originalFetch(input, init);

    let directError: unknown;
    try {
      return await originalFetch(input, init);
    } catch (err) {
      directError = err;
      if (init?.signal?.aborted || !isConnectionError(err)) throw err;
    }

    enableProxy();
    logger(`[proxy] direct connection failed, retrying via ${proxyUrl}`);
    try {
      const response = await originalFetch(input, init);
      proxyEnabled = true;
      return response;
    } catch (proxyError) {
      disableProxy();
      const reason = proxyError instanceof Error ? proxyError.message : String(proxyError);
      logger(`[proxy] retry via ${proxyUrl} failed: ${reason}`);
      throw directError;
    }
  };
}

const proxyUrl = detectProxyUrl();
if (proxyUrl) {
  globalThis.fetch = wrapFetchWithProxyFallback(globalThis.fetch, proxyUrl);
}
