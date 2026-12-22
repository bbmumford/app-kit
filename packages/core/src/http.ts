// HTTP for every outbound call: a host allow-list (SSRF-safe), https only, a timeout, Retry-After backoff on 429 and
// 503, a bearer token per call when asked, and failures mapped to a status and a stable code. The upstream body never
// goes into an error's message (people and logs see the code); callers that must read it get it from `upstream`.
import type { TokenProvider } from './tokens.js';

/** The part of `fetch` the kit uses, so tests and other runtimes can bring their own. */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> }>;

export type HttpCode =
  | 'invalid_input' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'precondition_failed' | 'too_large'
  | 'rate_limited' | 'upstream_unavailable' | 'upstream_rejected' | 'timeout' | 'network' | 'host_not_allowed';

/** What a failed call rejects with: a status and a stable code, never the upstream body in the message. */
export interface HttpFailure { status: number; code: HttpCode; message: string; retryable: boolean; retryAfterMs?: number }

export class HttpError extends Error implements HttpFailure {
  readonly status: number;
  readonly code: HttpCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  /** The upstream body, for callers that must read a product's error shape. Never logged by the kit. */
  readonly upstream?: unknown;
  constructor(f: HttpFailure, upstream?: unknown) {
    super(f.message);
    this.name = 'HttpError';
    this.status = f.status; this.code = f.code; this.retryable = f.retryable;
    if (f.retryAfterMs !== undefined) this.retryAfterMs = f.retryAfterMs;
    if (upstream !== undefined) Object.defineProperty(this, 'upstream', { value: upstream, enumerable: false });
  }
}
export const isHttpError = (e: unknown): e is HttpError => e instanceof HttpError;

export interface HttpRequest {
  method: string;
  url: string;
  /** An object is sent as JSON; a string as it is. */
  body?: unknown;
  /** Sent as application/x-www-form-urlencoded (token endpoints). */
  form?: Record<string, string>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Adds `Authorization: Bearer <token for this scope>` from the client's TokenProvider. */
  scope?: string;
  /** Retries on these statuses (default 429 and 503), at most `max` times (default 1). */
  retry?: { max: number; on?: number[] };
  signal?: AbortSignal;
  /** Read the answer as bytes (a Uint8Array), at most this many; a larger answer is refused. */
  binary?: { maxBytes: number };
}
export interface HttpResponse<T> { status: number; headers: Record<string, string>; body: T }

export interface HttpClient {
  /** The body of a 2xx answer (JSON parsed when it parses); any other status rejects with HttpError. */
  request<T>(req: HttpRequest): Promise<T>;
  /** Every status resolves; only a refused host, a timeout or a network failure rejects. */
  send<T>(req: HttpRequest): Promise<HttpResponse<T>>;
}

export interface HttpClientOptions {
  /** Exact host names, or `*.suffix` for any host under it. Nothing else is called. */
  allowHosts: string[];
  /** Hosts that may be called over plain http (a local emulator in tests); empty by default. */
  allowHttpHosts?: string[];
  tokens?: TokenProvider;
  fetch?: FetchLike;
  defaultTimeoutMs?: number;
  /** The longest a Retry-After is honoured before giving up (default 10 s). */
  maxRetryWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRY_WAIT_MS = 10_000;
const BACKOFF_BASE_MS = 500;
const RETRY_ON = [429, 503];

/** Whether a URL's host is on the allow-list (and the scheme is https, or http for the listed local hosts). */
export function hostAllowed(url: string, allowHosts: readonly string[], allowHttpHosts: readonly string[] = []): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  const match = (list: readonly string[]) => list.some(p => {
    const q = p.toLowerCase();
    return q.startsWith('*.') ? host.endsWith(q.slice(1)) && host.length > q.length - 1 : host === q;
  });
  if (u.protocol === 'https:') return match(allowHosts);
  if (u.protocol === 'http:') return match(allowHttpHosts);
  return false;
}

export function codeForStatus(status: number): HttpCode {
  if (status === 400 || status === 422) return 'invalid_input';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 412) return 'precondition_failed';
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'upstream_unavailable';
  return 'upstream_rejected';
}

/** Retry-After as milliseconds (seconds or an HTTP date), or undefined. */
export function retryAfterMs(value: string | null, nowMs: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const s = Number(value);
  if (Number.isFinite(s) && s >= 0) return s * 1000;
  const d = Date.parse(value);
  return Number.isNaN(d) ? undefined : Math.max(0, d - nowMs);
}

function parseBody(text: string, contentType: string | null): unknown {
  if (!text) return null;
  if (contentType && /json/i.test(contentType)) { try { return JSON.parse(text); } catch { return text; } }
  try { return JSON.parse(text); } catch { return text; }
}

export function createHttpClient(o: HttpClientOptions): HttpClient {
  const doFetch: FetchLike = o.fetch ?? ((url, init) => globalThis.fetch(url, init as RequestInit) as unknown as ReturnType<FetchLike>);
  const sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const maxWait = o.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS;

  async function once(req: HttpRequest): Promise<HttpResponse<unknown>> {
    const host = (() => { try { return new URL(req.url).hostname; } catch { return 'an invalid address'; } })();
    if (!hostAllowed(req.url, o.allowHosts, o.allowHttpHosts)) {
      throw new HttpError({ status: 0, code: 'host_not_allowed', message: `Calls to ${host} are not allowed`, retryable: false });
    }
    const headers: Record<string, string> = { accept: 'application/json', ...(req.headers ?? {}) };
    let body: string | undefined;
    if (req.form) { body = new URLSearchParams(req.form).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    else if (req.body !== undefined) {
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
    }
    if (req.scope) {
      if (!o.tokens) throw new HttpError({ status: 0, code: 'unauthorized', message: 'No token provider for this call', retryable: false });
      headers.authorization = `Bearer ${await o.tokens.getToken(req.scope)}`;
    }
    const ctl = new AbortController();
    const timeoutMs = req.timeoutMs ?? o.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onAbort = () => ctl.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await doFetch(req.url, { method: req.method.toUpperCase(), headers, ...(body !== undefined ? { body } : {}), signal: ctl.signal });
      if (req.binary) {
        if (!res.arrayBuffer) throw new HttpError({ status: 0, code: 'upstream_rejected', message: 'This client cannot read bytes', retryable: false });
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length > req.binary.maxBytes) throw new HttpError({ status: res.status, code: 'upstream_rejected', message: `${host} answered more than ${req.binary.maxBytes} bytes`, retryable: false });
        return { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, body: bytes };
      }
      const text = await res.text();
      const out: Record<string, string> = {};
      for (const h of ['content-type', 'retry-after', 'etag', 'location', 'www-authenticate', 'mcp-session-id', 'x-ms-continuation-nextpartitionkey', 'x-ms-continuation-nextrowkey']) {
        const v = res.headers.get(h); if (v !== null) out[h] = v;
      }
      return { status: res.status, headers: out, body: parseBody(text, res.headers.get('content-type')) };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (ctl.signal.aborted) throw new HttpError({ status: 0, code: 'timeout', message: `${host} didn't answer within ${timeoutMs} ms`, retryable: true });
      throw new HttpError({ status: 0, code: 'network', message: `${host} couldn't be reached`, retryable: true });
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    }
  }

  async function send<T>(req: HttpRequest): Promise<HttpResponse<T>> {
    const max = req.retry?.max ?? 1;
    const on = req.retry?.on ?? RETRY_ON;
    for (let attempt = 0; ; attempt++) {
      const r = await once(req);
      if (!on.includes(r.status) || attempt >= max) return r as HttpResponse<T>;
      const wait = retryAfterMs(r.headers['retry-after'] ?? null) ?? BACKOFF_BASE_MS * 2 ** attempt;
      if (wait > maxWait) return r as HttpResponse<T>;
      await sleep(wait);
    }
  }

  return {
    send,
    async request<T>(req: HttpRequest): Promise<T> {
      const r = await send<unknown>(req);
      if (r.status >= 200 && r.status < 300) return r.body as T;
      const host = (() => { try { return new URL(req.url).hostname; } catch { return 'the service'; } })();
      const ra = retryAfterMs(r.headers['retry-after'] ?? null);
      throw new HttpError({ status: r.status, code: codeForStatus(r.status), message: `HTTP ${r.status} from ${host}`,
        retryable: r.status === 429 || r.status >= 500, ...(ra !== undefined ? { retryAfterMs: ra } : {}) }, r.body);
    }
  };
}
