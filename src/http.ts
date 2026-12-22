/** Polite fetching, shared by the desktop app (Deno) and the web version (browser). */
import { USER_AGENT } from "./meta.ts";

function sleep(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal!.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}
const IN_BROWSER = typeof (globalThis as { document?: unknown }).document !== "undefined";

type Logger = (...parts: unknown[]) => void;
let logger: Logger = () => {};
let client: unknown;

/** Desktop wiring: the app's logger and an HTTP client that trusts the Windows certificate store. */
export function configureHttp(opts: { log?: Logger; client?: unknown }) {
  if (opts.log) logger = opts.log;
  if (opts.client) client = opts.client;
}

/** A caller can leave a shared or queued operation without cancelling work that others still need. */
export function waitFor<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Serialises requests to one host and keeps a minimum gap between them. */
class Gate {
  #readyAt = 0;
  #chain: Promise<unknown> = Promise.resolve();
  constructor(readonly gapMs: number) {}

  /** Retry-After is a host-wide pause, including requests already queued by other sources. */
  defer(header: string | null) {
    if (!header) return;
    const at = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
    if (Number.isFinite(at)) this.#readyAt = Math.max(this.#readyAt, Math.min(at, Date.now() + 60_000));
  }

  run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const next = this.#chain.then(async () => {
      signal?.throwIfAborted();
      const wait = this.#readyAt - Date.now();
      if (wait > 0) await sleep(wait, signal);
      signal?.throwIfAborted();
      try {
        return await fn();
      } finally {
        this.#readyAt = Math.max(this.#readyAt, Date.now() + this.gapMs);
      }
    });
    // Keep only the completion signal, never the last response body, in the queue.
    this.#chain = next.then(() => {}, () => {});
    return waitFor(next, signal);
  }
}

// Published etiquette: arXiv API ≤ 1 request / 3 s; Crossref public pool 1 request/s, concurrency 1.
const gates = new Map<string, Gate>([
  ["export.arxiv.org", new Gate(3100)],
  ["api.crossref.org", new Gate(1100)],
  ["api.datacite.org", new Gate(400)],
  ["api.openalex.org", new Gate(200)],
  ["arxiv.org", new Gate(1000)],
]);

function gateFor(host: string): Gate {
  let g = gates.get(host);
  if (!g) gates.set(host, g = new Gate(300));
  return g;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface FetchOpts {
  timeoutMs?: number;
  retries?: number;
  accept?: string;
  signal?: AbortSignal;
}

/** fetch() with a per-host rate limit, timeout, and retries on network errors, 429 and 5xx. */
async function request<T>(url: string, opts: FetchOpts, read: (response: Response) => Promise<T>): Promise<T> {
  const { timeoutMs = 25_000, retries = 2, accept, signal } = opts;
  const host = new URL(url).host;
  const gate = gateFor(host);
  // browsers forbid User-Agent and a custom Accept would force a CORS preflight
  const headers: Record<string, string> = IN_BROWSER
    ? {}
    : { "User-Agent": USER_AGENT, ...(accept ? { Accept: accept } : {}) };
  let lastErr: unknown = new Error("request failed");
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      logger(`retry ${attempt}/${retries} ${host}: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
    }
    try {
      return await gate.run(async () => {
        const timeout = AbortSignal.timeout(timeoutMs);
        const res = await fetch(url, {
          headers,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          ...(client ? { client } : {}),
        } as RequestInit);
        if (res.status === 429 || res.status >= 500) {
          gate.defer(res.headers.get("retry-after"));
          await res.body?.cancel();
          throw new HttpError(res.status, `HTTP ${res.status} from ${host}`);
        }
        return await read(res);
      }, signal);
    } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof HttpError && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
      if (attempt < retries) await sleep(1500 * 2 ** attempt, signal);
    }
  }
  throw lastErr;
}

export function politeFetch(url: string, opts: FetchOpts = {}): Promise<Response> {
  return request(url, opts, (res) => Promise.resolve(res));
}

async function readText(res: Response, url: string) {
  if (!res.ok) {
    await res.body?.cancel();
    throw new HttpError(res.status, `HTTP ${res.status} from ${new URL(url).host}`);
  }
  return await res.text();
}

export function fetchText(url: string, opts: FetchOpts = {}): Promise<string> {
  return request(url, opts, (res) => readText(res, url));
}

/** Crossref occasionally answers 200 with an empty body; treat that as transient. */
export function fetchJson<T = unknown>(url: string, opts: FetchOpts = {}): Promise<T> {
  return request(url, opts, async (res) => {
    const text = await readText(res, url);
    if (!text.trim()) throw new Error(`empty response from ${new URL(url).host}`);
    return JSON.parse(text) as T;
  });
}
