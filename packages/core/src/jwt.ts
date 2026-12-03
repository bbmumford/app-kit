// JWT checks, one implementation for every app and agent: decode (routing and telemetry only, never a decision),
// signature against a key set fetched and cached (re-read at once on an unknown kid, at most once a minute, keeping
// the keys it has when a re-read fails), the time claims (exp and nbf required, small clock skew), issuer and
// audience. On top: the delegated-token check every API that takes a person's token runs (app sign-in rule 6): the
// tenant, a delegated token (scp present), one of the expected scopes, and a calling app on the allow-list.
// ES256 detached signatures (signed bundles) use the same key handling.
import { createPrivateKey, createPublicKey, createSign, createVerify, type JsonWebKey, type KeyObject } from 'node:crypto';
import type { FetchLike } from './http.js';

export interface JwtParts { header: Record<string, unknown>; payload: Record<string, unknown>; signingInput: string; signature: Buffer }

const b64json = (s: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
};

export function decodeJwt(token: string): JwtParts | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) return null;
  const header = b64json(parts[0]);
  const payload = b64json(parts[1]);
  if (!header || !payload) return null;
  return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2] ?? '', 'base64url') };
}

/** The payload of a JWT, without verifying it (routing and telemetry only, never a decision). Null when malformed. */
export const decodeJwtPayload = (token: string): Record<string, unknown> | null => decodeJwt(token)?.payload ?? null;

export type Jwk = JsonWebKey & { kid?: string; endorsements?: string[]; alg?: string; use?: string };

export interface KeySet {
  /** The key for a kid; an unknown kid triggers one re-read (rate-limited). Null when it isn't there. */
  key(kid: string): Promise<{ key: KeyObject; jwk: Jwk } | null>;
}

export interface KeySetOptions {
  /** The JWKS address, or an OpenID metadata document whose `jwks_uri` names it. */
  jwksUri?: string;
  metadataUri?: string;
  fetch?: FetchLike;
  now?: () => number;
  /** At most one re-read in this window (default 60 s). */
  minRefreshMs?: number;
  /** Keys are re-read after this age even without an unknown kid (default 24 h). */
  maxAgeMs?: number;
}

export class KeysUnavailableError extends Error { constructor() { super('signing keys unavailable'); this.name = 'KeysUnavailableError'; } }

/** A cached key set from a JWKS (or OpenID metadata) address. */
export function createKeySet(o: KeySetOptions): KeySet {
  const fetch = o.fetch ?? ((url, init) => globalThis.fetch(url, init as RequestInit) as unknown as ReturnType<FetchLike>);
  const now = o.now ?? Date.now;
  const minRefresh = o.minRefreshMs ?? 60_000;
  const maxAge = o.maxAgeMs ?? 86_400_000;
  let keys = new Map<string, { key: KeyObject; jwk: Jwk }>();
  let readAt = 0;
  let lastTry = -Infinity;
  let flight: Promise<void> | null = null;

  async function getJson(url: string): Promise<Record<string, unknown>> {
    const r = await fetch(url, { method: 'GET', headers: { accept: 'application/json' } });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return JSON.parse(await r.text()) as Record<string, unknown>;
  }
  async function read(): Promise<void> {
    lastTry = now();
    let uri = o.jwksUri;
    if (!uri && o.metadataUri) uri = String((await getJson(o.metadataUri)).jwks_uri ?? '');
    if (!uri) throw new Error('no key set address');
    const doc = await getJson(uri);
    const next = new Map<string, { key: KeyObject; jwk: Jwk }>();
    for (const jwk of (Array.isArray(doc.keys) ? doc.keys : []) as Jwk[]) {
      if (!jwk.kid) continue;
      try { next.set(jwk.kid, { key: createPublicKey({ key: jwk, format: 'jwk' }), jwk }); } catch { /* skip a key node can't read */ }
    }
    if (next.size) { keys = next; readAt = now(); }
  }
  async function refresh(): Promise<void> {
    if (now() - lastTry < minRefresh) return;
    if (!flight) flight = read().catch(() => undefined).finally(() => { flight = null; });
    await flight;
  }
  return {
    async key(kid) {
      if (!keys.size || now() - readAt > maxAge) await refresh();
      let k = keys.get(kid);
      if (!k) { await refresh(); k = keys.get(kid); }
      if (!k && !keys.size) throw new KeysUnavailableError();
      return k ?? null;
    }
  };
}

/** A fixed key set (tests, pinned keys). */
export function staticKeySet(jwks: Jwk[]): KeySet {
  const m = new Map(jwks.filter(j => j.kid).map(j => [j.kid as string, { key: createPublicKey({ key: j, format: 'jwk' }), jwk: j }]));
  return { key: async kid => m.get(kid) ?? null };
}

export type JwtRefusal =
  | 'no_token' | 'malformed' | 'bad_alg' | 'unknown_kid' | 'keys_unavailable' | 'bad_signature' | 'issuer' | 'audience'
  | 'no_exp' | 'no_nbf' | 'expired' | 'not_yet_valid';

export interface VerifyJwtOptions {
  keys: KeySet;
  /** Default ['RS256']. */
  algorithms?: string[];
  issuers: readonly string[] | ((iss: string, payload: Record<string, unknown>) => boolean);
  audiences: readonly string[];
  clockSkewSec?: number;
  /** nbf required (default true). */
  requireNbf?: boolean;
  now?: () => number;
}

export type VerifiedJwt = { ok: true; header: Record<string, unknown>; claims: Record<string, unknown>; jwk: Jwk } | { ok: false; reason: JwtRefusal };

function verifySig(alg: string, input: string, sig: Buffer, key: KeyObject): boolean {
  try {
    if (alg === 'RS256') return createVerify('RSA-SHA256').update(input).verify(key, sig);
    if (alg === 'ES256') return createVerify('SHA256').update(input).verify({ key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch { return false; }
  return false;
}

export async function verifyJwt(token: string | null | undefined, o: VerifyJwtOptions): Promise<VerifiedJwt> {
  if (!token) return { ok: false, reason: 'no_token' };
  const p = decodeJwt(token);
  if (!p) return { ok: false, reason: 'malformed' };
  const alg = String(p.header.alg ?? '');
  if (!(o.algorithms ?? ['RS256']).includes(alg)) return { ok: false, reason: 'bad_alg' };
  const kid = String(p.header.kid ?? '');
  let k: Awaited<ReturnType<KeySet['key']>>;
  try { k = await o.keys.key(kid); } catch { return { ok: false, reason: 'keys_unavailable' }; }
  if (!k) return { ok: false, reason: 'unknown_kid' };
  if (!verifySig(alg, p.signingInput, p.signature, k.key)) return { ok: false, reason: 'bad_signature' };
  const c = p.payload;
  const nowS = Math.floor((o.now ?? Date.now)() / 1000);
  const skew = o.clockSkewSec ?? 300;
  if (typeof c.exp !== 'number') return { ok: false, reason: 'no_exp' };
  if ((o.requireNbf ?? true) && typeof c.nbf !== 'number') return { ok: false, reason: 'no_nbf' };
  if (c.exp + skew < nowS) return { ok: false, reason: 'expired' };
  if (typeof c.nbf === 'number' && c.nbf - skew > nowS) return { ok: false, reason: 'not_yet_valid' };
  const iss = String(c.iss ?? '');
  const issOk = typeof o.issuers === 'function' ? o.issuers(iss, c) : o.issuers.includes(iss);
  if (!issOk) return { ok: false, reason: 'issuer' };
  const aud = Array.isArray(c.aud) ? c.aud.map(String) : [String(c.aud ?? '')];
  if (!aud.some(a => o.audiences.includes(a))) return { ok: false, reason: 'audience' };
  return { ok: true, header: p.header, claims: c, jwk: k.jwk };
}

// ---- delegated tokens (app sign-in rule 6) ----

/** The Entra key set for a tenant. */
export const entraKeySet = (tenantId: string, o: Omit<KeySetOptions, 'jwksUri' | 'metadataUri'> & { authorityHost?: string } = {}): KeySet =>
  createKeySet({ ...o, jwksUri: `${o.authorityHost ?? 'https://login.microsoftonline.com'}/${encodeURIComponent(tenantId)}/discovery/v2.0/keys` });

export interface DelegatedPerson {
  oid: string;
  tid: string;
  name?: string;
  /** preferred_username (v2) or upn (v1). For display only: never an identity decision. */
  username?: string;
  scopes: string[];
  /** The calling app (azp in v2, appid in v1). */
  clientId: string;
  /** The raw token, for the on-behalf-of exchange. Not enumerable, so it never lands in a log or a JSON dump. */
  readonly token: string;
}

export type DelegatedRefusal = JwtRefusal | 'tenant' | 'not_delegated' | 'scope' | 'client' | 'no_oid';

export interface DelegatedCheckOptions {
  tenantId: string;
  /** This app's audiences: its app id and its identifier URI. */
  audiences: readonly string[];
  /** At least one must be in `scp`. */
  scopes: readonly string[];
  /** Calling apps allowed (azp / appid). Required: an empty list admits nobody. */
  allowedClients: readonly string[];
  keys: KeySet;
  clockSkewSec?: number;
  now?: () => number;
}

/** A person's token for this app, checked the one way: rule 6 (tenant, delegated, scope, calling app). */
export async function verifyDelegatedToken(token: string | null | undefined, o: DelegatedCheckOptions): Promise<{ ok: true; person: DelegatedPerson } | { ok: false; reason: DelegatedRefusal }> {
  const tid = o.tenantId.toLowerCase();
  const v = await verifyJwt(token, {
    keys: o.keys, audiences: o.audiences, clockSkewSec: o.clockSkewSec ?? 300, requireNbf: true, ...(o.now ? { now: o.now } : {}),
    issuers: iss => iss.toLowerCase() === `https://login.microsoftonline.com/${tid}/v2.0` || iss.toLowerCase() === `https://sts.windows.net/${tid}/`
  });
  if (!v.ok) return v;
  const c = v.claims;
  if (String(c.tid ?? '').toLowerCase() !== tid) return { ok: false, reason: 'tenant' };
  if (typeof c.scp !== 'string' || !c.scp.trim()) return { ok: false, reason: 'not_delegated' };
  const scopes = c.scp.split(' ').filter(Boolean);
  if (!scopes.some(s => o.scopes.includes(s))) return { ok: false, reason: 'scope' };
  const client = String(c.azp ?? c.appid ?? '').toLowerCase();
  if (!client || !o.allowedClients.map(x => x.toLowerCase()).includes(client)) return { ok: false, reason: 'client' };
  if (typeof c.oid !== 'string' || !c.oid) return { ok: false, reason: 'no_oid' };
  const person = {
    oid: c.oid, tid: String(c.tid), scopes, clientId: client,
    ...(typeof c.name === 'string' ? { name: c.name } : {}),
    ...(typeof (c.preferred_username ?? c.upn) === 'string' ? { username: String(c.preferred_username ?? c.upn) } : {})
  } as DelegatedPerson;
  Object.defineProperty(person, 'token', { value: token, enumerable: false });
  return { ok: true, person };
}

// ---- detached ES256 signatures (signed bundles) ----

/** Verify an ES256 signature (base64url, IEEE P1363) over `data` with a public JWK. */
export function verifyEs256(data: string | Uint8Array, signature: string, jwk: Jwk): boolean {
  try {
    return createVerify('SHA256').update(data).verify({ key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  } catch { return false; }
}

/** Sign with ES256 (a private key object or PEM); for publishers and tests. */
export function signEs256(data: string | Uint8Array, privateKey: KeyObject | string): string {
  const key = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  return createSign('SHA256').update(data).sign({ key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}
