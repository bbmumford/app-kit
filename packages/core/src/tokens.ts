// Outbound credentials, with no secret anywhere: a user-assigned managed identity, a federated credential (an app
// registration that trusts the managed identity), and the on-behalf-of exchange that turns a person's token for this
// app into a token for another app's narrow scope (app sign-in rules 4 and 5). Tokens are cached per scope with a
// single flight, refreshed before they expire, and never logged. Reads no environment variables: the app passes the
// identity endpoint and header its host gives it.
import { createHash } from 'node:crypto';
import type { FetchLike } from './http.js';

export interface TokenProvider {
  getToken(scope: string, opts?: { forceRefresh?: boolean; signal?: AbortSignal }): Promise<string>;
  describe(): { kind: 'managedIdentity' | 'federatedCredential' | 'clientSecret' | 'static'; clientId: string };
}

export interface AccessToken { token: string; expiresOnMs: number }

/** Why a token couldn't be had. `interaction_required` carries the claims challenge a browser must satisfy (step-up, consent). */
export class TokenError extends Error {
  readonly code: 'unavailable' | 'interaction_required' | 'consent_required' | 'invalid_grant' | 'rejected';
  readonly claims?: string;
  constructor(code: TokenError['code'], message: string, claims?: string) {
    super(message);
    this.name = 'TokenError';
    this.code = code;
    if (claims) this.claims = claims;
  }
}

const REFRESH_MARGIN_MS = 5 * 60_000;
const DEFAULT_AUTHORITY = 'https://login.microsoftonline.com';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
/** The audience a managed identity's token has when it stands in as a federated credential. */
export const FEDERATED_ASSERTION_SCOPE = 'api://AzureADTokenExchange/.default';

const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init as RequestInit) as unknown as ReturnType<FetchLike>;

/** A per-scope cache with one request in flight per scope, refreshed `marginMs` before expiry. */
export function cachedTokens(fetchToken: (scope: string) => Promise<AccessToken>, now: () => number = Date.now, marginMs = REFRESH_MARGIN_MS) {
  const cache = new Map<string, AccessToken>();
  const flight = new Map<string, Promise<AccessToken>>();
  return async (scope: string, force = false): Promise<string> => {
    const hit = cache.get(scope);
    if (!force && hit && hit.expiresOnMs - marginMs > now()) return hit.token;
    let p = flight.get(scope);
    if (!p) {
      p = fetchToken(scope).finally(() => flight.delete(scope));
      flight.set(scope, p);
    }
    const t = await p;
    cache.set(scope, t);
    return t.token;
  };
}

/** `https://x/.default` → `https://x` (the managed identity endpoints take a resource, not a scope). */
export const resourceOf = (scope: string): string => scope.replace(/\/\.default$/, '');

async function tokenJson(fetch: FetchLike, url: string, init: Parameters<FetchLike>[1], what: string): Promise<Record<string, unknown>> {
  let res;
  try { res = await fetch(url, init); }
  catch { throw new TokenError('unavailable', `${what}: the token endpoint couldn't be reached`); }
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  if (res.status >= 200 && res.status < 300 && typeof body.access_token === 'string') return body;
  const err = String(body.error ?? '');
  const sub = String(body.suberror ?? '');
  const claims = typeof body.claims === 'string' ? body.claims : undefined;
  if (err === 'interaction_required' || sub === 'basic_action' || claims) throw new TokenError('interaction_required', `${what}: the person must sign in again`, claims);
  if (err === 'consent_required' || /AADSTS65001/.test(String(body.error_description ?? ''))) throw new TokenError('consent_required', `${what}: consent is missing`);
  if (err === 'invalid_grant') throw new TokenError('invalid_grant', `${what}: the presented token was refused`);
  throw new TokenError(res.status >= 500 ? 'unavailable' : 'rejected', `${what}: HTTP ${res.status}${err ? ` ${err}` : ''}`);
}

const expiry = (body: Record<string, unknown>, now: number): number => {
  const on = Number(body.expires_on);
  if (Number.isFinite(on) && on > 0) return on * 1000;
  const inS = Number(body.expires_in);
  return now + (Number.isFinite(inS) && inS > 0 ? inS * 1000 : 3_600_000);
};

export interface ManagedIdentityOptions {
  /** The user-assigned identity's client id; omit for the system-assigned identity. */
  clientId?: string;
  /** The host's identity endpoint and header (App Service and Container Apps give both); without them, the instance metadata service. */
  identityEndpoint?: string;
  identityHeader?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** A managed identity's tokens: the host's identity endpoint when given, else the instance metadata service. */
export function managedIdentityTokens(o: ManagedIdentityOptions = {}): TokenProvider {
  const fetch = o.fetch ?? defaultFetch;
  const now = o.now ?? Date.now;
  const get = cachedTokens(async scope => {
    const resource = encodeURIComponent(resourceOf(scope));
    const client = o.clientId ? `&client_id=${encodeURIComponent(o.clientId)}` : '';
    const body = o.identityEndpoint && o.identityHeader
      ? await tokenJson(fetch, `${o.identityEndpoint}?api-version=2019-08-01&resource=${resource}${client}`, { method: 'GET', headers: { 'X-IDENTITY-HEADER': o.identityHeader } }, 'managed identity')
      : await tokenJson(fetch, `http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=${resource}${client}`, { method: 'GET', headers: { Metadata: 'true' } }, 'managed identity');
    return { token: String(body.access_token), expiresOnMs: expiry(body, now()) };
  }, now);
  return { getToken: (scope, opts) => get(scope, opts?.forceRefresh), describe: () => ({ kind: 'managedIdentity', clientId: o.clientId ?? 'system-assigned' }) };
}

export interface FederatedCredentialOptions {
  tenantId: string;
  /** The app registration that trusts the managed identity. */
  appId: string;
  /** The managed identity whose token is the client assertion (scope FEDERATED_ASSERTION_SCOPE). */
  assertion: TokenProvider;
  authorityHost?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** The app registration's own (app-only) tokens, with the managed identity's token as its client assertion. */
export function federatedCredentialTokens(o: FederatedCredentialOptions): TokenProvider {
  const fetch = o.fetch ?? defaultFetch;
  const now = o.now ?? Date.now;
  const url = `${o.authorityHost ?? DEFAULT_AUTHORITY}/${encodeURIComponent(o.tenantId)}/oauth2/v2.0/token`;
  const get = cachedTokens(async scope => {
    const form = new URLSearchParams({ client_id: o.appId, scope, grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE,
      client_assertion: await o.assertion.getToken(FEDERATED_ASSERTION_SCOPE) });
    const body = await tokenJson(fetch, url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() }, 'federated credential');
    return { token: String(body.access_token), expiresOnMs: expiry(body, now()) };
  }, now);
  return { getToken: (scope, opts) => get(scope, opts?.forceRefresh), describe: () => ({ kind: 'federatedCredential', clientId: o.appId }) };
}

/** A fixed token (tests, local runs). Flagged in `describe()` so health output shows it. */
export function staticTokens(token: string, clientId = 'static'): TokenProvider {
  return { getToken: async () => token, describe: () => ({ kind: 'static', clientId }) };
}

export interface OnBehalfOfOptions {
  tenantId: string;
  /** The agent's (or app's) own registration: the audience of the person's token and the client of the exchange. */
  clientId: string;
  /** The client assertion: the managed identity's federated token (no secret). */
  clientAssertion: () => Promise<string>;
  authorityHost?: string;
  fetch?: FetchLike;
  now?: () => number;
  /** Cached exchanges kept at most (default 500). */
  maxCached?: number;
}

export interface OnBehalfOf {
  /** The person's token for this app → a token for `scope` on another app, as that person. Throws TokenError. */
  exchange(userToken: string, scope: string): Promise<string>;
}

/** The on-behalf-of exchange (rule 5): one implementation for every app and agent. Cached per person token and scope. */
export function onBehalfOf(o: OnBehalfOfOptions): OnBehalfOf {
  const fetch = o.fetch ?? defaultFetch;
  const now = o.now ?? Date.now;
  const url = `${o.authorityHost ?? DEFAULT_AUTHORITY}/${encodeURIComponent(o.tenantId)}/oauth2/v2.0/token`;
  const cache = new Map<string, AccessToken>();
  const max = o.maxCached ?? 500;
  return {
    async exchange(userToken, scope) {
      const key = `${createHash('sha256').update(userToken).digest('base64url')}|${scope}`;
      const hit = cache.get(key);
      if (hit && hit.expiresOnMs - 60_000 > now()) return hit.token;
      const form = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', client_id: o.clientId, client_assertion_type: ASSERTION_TYPE,
        client_assertion: await o.clientAssertion(), assertion: userToken, scope, requested_token_use: 'on_behalf_of'
      });
      const body = await tokenJson(fetch, url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() }, 'on-behalf-of');
      const t = { token: String(body.access_token), expiresOnMs: expiry(body, now()) };
      if (cache.size >= max) cache.delete(cache.keys().next().value as string);
      cache.set(key, t);
      return t.token;
    }
  };
}
