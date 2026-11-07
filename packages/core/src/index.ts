/**
 * @bbmumford/core - shared by web apps and bots: tokens, HTTP, JWT helpers, durable claims, telemetry and audit.
 * Depends on nothing else in this repository (web apps use it without the bot packages), so ids here are plain
 * strings; the bot packages narrow them to the branded types of @bbmumford/bot-contracts.
 * Reads no environment variables: every option comes from the app.
 */

function notImplemented(what: string): never {
  throw new Error(`${what} is not implemented yet`);
}

// ---- tokens ----

/** Outbound credential. Adapters: user-assigned managed identity, federated credential (an app that trusts the managed identity), client secret (legacy only, flagged in health output). */
export interface TokenProvider {
  getToken(scope: string, opts?: { forceRefresh?: boolean; signal?: AbortSignal }): Promise<string>;
  describe(): { kind: 'managedIdentity' | 'federatedCredential' | 'clientSecret'; clientId: string };
}
/** Single-flight cache per scope; refreshes before expiry. */
export function managedIdentityTokens(_o: { clientId?: string }): TokenProvider { return notImplemented('managedIdentityTokens'); }
export function federatedCredentialTokens(_o: { appId: string; tenantId: string; miClientId?: string }): TokenProvider { return notImplemented('federatedCredentialTokens'); }

// ---- HTTP ----

/** What a failed call rejects with: a status and a stable code, never the upstream body in the message. */
export interface HttpFailure { status: number; code: string; message: string; retryable: boolean; retryAfterMs?: number }

/** HTTP with timeout, 429 / 503 Retry-After backoff, error mapping to HttpFailure, host allow-list (SSRF-safe). */
export interface HttpClient {
  request<T>(req: { method: string; url: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number; retry?: { max: number; on: number[] } }): Promise<T>;
}
export function createHttpClient(_o: { allowHosts: string[]; tokens?: TokenProvider; defaultTimeoutMs?: number }): HttpClient { return notImplemented('createHttpClient'); }

// ---- JWT ----

/** The payload of a JWT, without verifying it (for routing and telemetry only - never for a decision). Null when malformed. */
export function decodeJwtPayload(_token: string): Record<string, unknown> | null { return notImplemented('decodeJwtPayload'); }

// ---- durable claims ----

/** "First writer wins" with a time to live. Adapters: Azure Table (insert-only), Blob (If-None-Match), SQL, Redis, memory (tests). */
export interface ClaimStore {
  claim(key: string, ttlSeconds: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

// ---- telemetry and audit ----

/** Sampled telemetry (Application Insights ingestion REST, no SDK). Event names: see KitEventName in @bbmumford/bot-contracts. */
export interface Telemetry {
  event(name: string, props: Record<string, string | number | boolean | undefined>, measures?: Record<string, number>): void;
  exception(err: unknown, props?: Record<string, string>): void;
}
/** Durable audit, separate from sampled telemetry: who, roles, operation, target, decision, rule, correlation id. */
export interface AuditSink {
  write(e: { correlationId: string; who: string; roles: string[]; op: string; target?: string; decision: 'allow' | 'deny' | 'done' | 'failed'; rule?: string; detail?: string }): Promise<void>;
}
