// The app side of a hub's signed bundle: an app that runs an AI agent outside the hub loads the agent's definitions
// from the hub, checks the hub signed them for this agent and this app, keeps the last good bundle, and keeps running on
// it when a load fails. The checks match the hub's own (its kernel/signedbundle), and a test runs both on the same
// bytes.
// - Trust starts from the hub's public key, given to the app at install (its own settings, a public value). A new key
//   set is accepted only when an endorsement verifies against a key already trusted, so a rotation arrives on the next
//   load and a forged set never does. The keys learned replace the anchor, so a dropped key stops being trusted.
// - A bundle must be for this hub, this agent and this app (its client principal), newer than the one running, and not
//   dated in the future. Anything else keeps the last good bundle and says why.
// - The hub can end it: a 410 says the agent is no longer this app's (deleted, or moved elsewhere). The state is marked
//   `ended`, across a restart too, and the app must stop answering until a good bundle arrives again. It needs no
//   signature: whoever can answer as the hub over TLS could only make the app stop, never make it do anything.
// - The hub must keep vouching for it: each good bundle, and each "unchanged", is noted (`confirmedAt`). A bundle the
//   hub hasn't vouched for in 24 hours (HUB_BUNDLE_MAX_AGE_MS; the app may set less or more) stops the agent taking
//   new work, whatever the reason: a hub that can't be reached, a refusal, or a 401 from a hub that no longer trusts the
//   app. It runs again as soon as the hub vouches again. A 410 still stops it at once.
import { verifyEs256, type Jwk } from './jwt.js';
import type { FetchLike } from './http.js';
import type { KeyValueStore } from './stores.js';
import type { TokenProvider } from './tokens.js';

export const HUB_BUNDLE_TYPE = 'opsdeck.agent-bundle';
export const HUB_BUNDLE_FORMAT = 1;
export const HUB_BUNDLE_LIMITS = { keys: 4, skewSeconds: 300, sigBytes: 64 } as const;

export type HubBundleKey = Jwk & { kid: string; x: string; y: string };
/** A definition as published. `owner` is its owner's scope in the hub (an agent serves only people inside its own). */
export interface HubBundleDefinition { kind: string; key: string; version: number; title?: string; owner?: { kind: string; [k: string]: unknown }; body: unknown }
export interface HubBundlePayload { v: number; typ: string; install: string; agent: string; client: string; version: number; iat: number; definitions: HubBundleDefinition[] }
export interface HubBundleKeySet { keys: string; endorsements: { kid: string; sig: string }[] }
export interface SignedHubBundle { payload: string; sig: string; kid: string; keys: HubBundleKeySet }
export type HubBundleCheck = { ok: true; payload: HubBundlePayload; keys: HubBundleKey[] } | { ok: false; reason: string };

/** The hub's answer for an agent that is no longer this app's. */
const GONE = 410;
const isKey = (k: unknown): k is HubBundleKey => !!k && typeof k === 'object' && (k as Jwk).kty === 'EC' && (k as Jwk).crv === 'P-256'
  && typeof (k as HubBundleKey).x === 'string' && typeof (k as HubBundleKey).y === 'string' && typeof (k as HubBundleKey).kid === 'string';
const sigOk = (key: HubBundleKey, data: Uint8Array, sig: string): boolean =>
  typeof sig === 'string' && Buffer.from(sig, 'base64url').length === HUB_BUNDLE_LIMITS.sigBytes
  && verifyEs256(data, sig, { kty: 'EC', crv: 'P-256', x: key.x, y: key.y });

/** A key set's keys, when one of its endorsements verifies against a key already trusted (same kid and point); else null. */
export function acceptHubKeySet(set: HubBundleKeySet, trusted: readonly HubBundleKey[]): HubBundleKey[] | null {
  let keys: unknown;
  try { keys = JSON.parse(Buffer.from(set?.keys ?? '', 'base64url').toString('utf8')); } catch { return null; }
  if (!Array.isArray(keys) || !keys.length || keys.length > HUB_BUNDLE_LIMITS.keys || !keys.every(isKey)) return null;
  const bytes = Buffer.from(set.keys, 'base64url');
  const endorsed = (set.endorsements ?? []).some(e => {
    const t = trusted.find(k => k.kid === e.kid);
    return !!t && keys.some((k: HubBundleKey) => k.kid === t.kid && k.x === t.x && k.y === t.y) && sigOk(t, bytes, e.sig);
  });
  return endorsed ? keys as HubBundleKey[] : null;
}

/** Check a signed bundle: its key set, the signature over the exact payload bytes, whom it was issued for, and its version. */
export function checkHubBundle(b: SignedHubBundle, o: { trusted: readonly HubBundleKey[]; install: string; agent: string; client: string; after: number; nowMs?: number }): HubBundleCheck {
  const keys = acceptHubKeySet(b?.keys, o.trusted);
  if (!keys) return { ok: false, reason: 'its key set is not endorsed by a key this app trusts' };
  const key = keys.find(k => k.kid === b.kid);
  if (!key) return { ok: false, reason: `it is signed under ${String(b.kid)}, which its key set doesn't hold` };
  const bytes = Buffer.from(b.payload ?? '', 'base64url');
  if (!sigOk(key, bytes, b.sig)) return { ok: false, reason: 'its signature does not verify' };
  let p: HubBundlePayload;
  try { p = JSON.parse(bytes.toString('utf8')) as HubBundlePayload; } catch { return { ok: false, reason: 'its payload is not JSON' }; }
  if (p.v !== HUB_BUNDLE_FORMAT || p.typ !== HUB_BUNDLE_TYPE) return { ok: false, reason: 'it is not a bundle of this format' };
  if (p.install !== o.install) return { ok: false, reason: 'it was issued by another hub' };
  if (p.agent !== o.agent) return { ok: false, reason: 'it was issued for another agent' };
  if (p.client !== o.client) return { ok: false, reason: 'it was issued to another client' };
  if (!Number.isInteger(p.version) || p.version <= o.after) return { ok: false, reason: `its version ${p.version} is not newer than ${o.after}` };
  if (!Number.isInteger(p.iat) || p.iat > Math.floor((o.nowMs ?? Date.now()) / 1000) + HUB_BUNDLE_LIMITS.skewSeconds) return { ok: false, reason: 'it is dated in the future' };
  if (!Array.isArray(p.definitions)) return { ok: false, reason: 'it lists no definitions' };
  return { ok: true, payload: p, keys };
}

/** How long an app runs on a bundle its hub hasn't vouched for: after that the agent takes no new work. */
export const HUB_BUNDLE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * What the app keeps: the bundle it runs and the keys it trusts now; `ended` when the hub has taken the agent away from
 * it; `confirmedAt` when the hub last vouched for it (a good bundle, or "unchanged"; ms).
 */
export interface HubBundleState { version: number; payload: HubBundlePayload; keys: HubBundleKey[]; ended?: true; confirmedAt?: number }
export interface HubBundleOptions {
  /** The hub's https origin, the agent's key, the hub's install id and this app's client principal (app:<object id>). */
  hub: string; agent: string; install: string; client: string;
  /** The hub's public key(s), given at install. */
  anchor: HubBundleKey[];
  /** App-only tokens for the hub's API, and the scope (<hub app id URI>/.default). */
  tokens: TokenProvider; scope: string;
  fetch: FetchLike;
  store: KeyValueStore<HubBundleState>;
  nowMs?: () => number;
}
/** Why the app may not answer as the agent: no bundle yet, the hub ended it, the hub hasn't vouched for it lately, or it is switched off. */
export type HubAgentStop = 'none' | 'ended' | 'stale' | 'off';
export interface HubAgentClock { nowMs?: number; maxAgeMs?: number }
/** Why the app may not answer as the agent now, or null when it may. */
export function hubAgentStopped(state: HubBundleState | null, o: HubAgentClock = {}): HubAgentStop | null {
  if (!state) return 'none';
  if (state.ended) return 'ended';
  // A state kept before the app noted the hub's word counts from when its bundle was issued.
  const confirmed = state.confirmedAt ?? state.payload.iat * 1000;
  if ((o.nowMs ?? Date.now()) - confirmed > (o.maxAgeMs ?? HUB_BUNDLE_MAX_AGE_MS)) return 'stale';
  const agent = state.payload.definitions.find(d => d.kind === 'agent' && d.key === state.payload.agent);
  return agent && (agent.body as { enabled?: boolean } | null)?.enabled !== false ? null : 'off';
}
/** Whether the app may answer as the agent now: it has a bundle, the hub hasn't ended it, has vouched for it lately, and the agent is switched on. */
export const hubAgentRuns = (state: HubBundleState | null, o: HubAgentClock = {}): boolean => hubAgentStopped(state, o) === null;
export type HubBundleLoad =
  | { status: 'updated'; state: HubBundleState }
  | { status: 'unchanged'; state: HubBundleState | null }
  /** The agent is no longer this app's: stop answering. */
  | { status: 'ended'; state: HubBundleState | null }
  | { status: 'kept'; state: HubBundleState | null; reason: string };

/** Load the agent's bundle once: newer and good replaces the one kept; anything else keeps it and says why. */
export function hubBundleLoader(o: HubBundleOptions): { load(): Promise<HubBundleLoad>; current(): Promise<HubBundleState | null> } {
  const id = `bundle/${o.agent}`;
  const now = () => (o.nowMs ? o.nowMs() : Date.now());
  const current = async () => (await o.store.get(id))?.value ?? null;
  return {
    current,
    async load() {
      const was = await o.store.get(id);
      const state = was?.value ?? null;
      const kept = (reason: string): HubBundleLoad => ({ status: 'kept', state, reason });
      let status: number, text: string;
      try {
        const url = `${o.hub.replace(/\/+$/, '')}/api/agent-bundles/${encodeURIComponent(o.agent)}?since=${state?.version ?? 0}`;
        const r = await o.fetch(url, { method: 'GET', headers: { authorization: `Bearer ${await o.tokens.getToken(o.scope)}`, accept: 'application/json' } });
        status = r.status; text = await r.text();
      } catch (e) { return kept(`the hub couldn't be reached: ${(e as Error).message}`); }
      if (status === GONE) {
        if (!was || !state || state.ended) return { status: 'ended', state };
        const ended: HubBundleState = { ...state, ended: true };
        await o.store.put(id, ended, { ifMatch: was.etag });
        return { status: 'ended', state: ended };
      }
      if (status !== 200) return kept(`the hub answered ${status}`);
      let body: unknown;
      try { body = JSON.parse(text); } catch { return kept("the hub's answer is not JSON"); }
      if ((body as { unchanged?: unknown })?.unchanged === true) {
        // The hub vouches for the bundle it has (this app's again if it had been ended): it runs on.
        if (!was || !state) return { status: 'unchanged', state };
        const { ended: _ended, ...back } = state;
        const vouched: HubBundleState = { ...back, confirmedAt: now() };
        const put = await o.store.put(id, vouched, { ifMatch: was.etag });
        // Another instance wrote it meanwhile: what is kept stands until the next load.
        return { status: 'unchanged', state: put.ok ? vouched : state };
      }
      const c = checkHubBundle(body as SignedHubBundle, { trusted: state?.keys?.length ? state.keys : o.anchor, install: o.install, agent: o.agent,
        client: o.client, after: state?.version ?? 0, ...(o.nowMs ? { nowMs: o.nowMs() } : {}) });
      if (!c.ok) return kept(c.reason);
      const next: HubBundleState = { version: c.payload.version, payload: c.payload, keys: c.keys, confirmedAt: now() };
      const put = await o.store.put(id, next, was ? { ifMatch: was.etag } : { ifNoneMatch: '*' });
      return put.ok ? { status: 'updated', state: next } : kept('another instance changed the kept bundle meanwhile');
    }
  };
}
