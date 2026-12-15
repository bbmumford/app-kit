import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acceptHubKeySet, checkHubBundle, HUB_BUNDLE_MAX_AGE_MS, hubAgentRuns, hubAgentStopped, hubBundleLoader, memoryStore, staticTokens, type FetchLike, type HubBundleKey, type HubBundleState, type SignedHubBundle } from '../src/index.js';

// Signed by the hub's own code (its kernel/signedbundle), so the kit checks exactly the bytes the hub signs.
const vector = JSON.parse(readFileSync(new URL('./hub-bundle.vector.json', import.meta.url), 'utf8')) as { anchor: HubBundleKey[]; first: SignedHubBundle; rotated: SignedHubBundle };
const NOW = 1797336000 * 1000;
const who = { install: 'hub-riverbend', agent: 'front-desk', client: 'app:00000000-0000-4000-8000-0000000000c1' };
const flip = (b64: string) => { const b = Buffer.from(b64, 'base64url'); b[b.length - 1] ^= 1; return b.toString('base64url'); };

describe('a hub bundle, checked as the hub signs it', () => {
  it('passes with the anchor, and learns the rotated key through the previous one', () => {
    const first = checkHubBundle(vector.first, { ...who, trusted: vector.anchor, after: 6, nowMs: NOW });
    expect(first.ok && first.payload.version).toBe(7);
    const rotated = checkHubBundle(vector.rotated, { ...who, trusted: first.ok ? first.keys : [], after: 7, nowMs: NOW });
    expect(rotated.ok && rotated.keys.map(k => k.kid)).toEqual(['agent_bundle:e2', 'agent_bundle:e1']);
  });
  it('is refused for another hub, agent or client, when not newer, when a byte changed, or without a trusted key', () => {
    const why = (b: SignedHubBundle, o: Partial<typeof who & { after: number }> = {}) => {
      const r = checkHubBundle(b, { ...who, trusted: vector.anchor, after: 6, nowMs: NOW, ...o });
      return r.ok ? 'ok' : r.reason;
    };
    expect(why(vector.first, { install: 'hub-other' })).toBe('it was issued by another hub');
    expect(why(vector.first, { agent: 'back-office' })).toBe('it was issued for another agent');
    expect(why(vector.first, { client: 'app:00000000-0000-4000-8000-0000000000c2' })).toBe('it was issued to another client');
    expect(why(vector.first, { after: 7 })).toBe('its version 7 is not newer than 7');
    expect(why({ ...vector.first, payload: flip(vector.first.payload) })).toBe('its signature does not verify');
    expect(checkHubBundle(vector.first, { ...who, trusted: [{ ...vector.anchor[0], x: vector.anchor[0].y }], after: 6, nowMs: NOW }))
      .toEqual({ ok: false, reason: 'its key set is not endorsed by a key this app trusts' });
    expect(acceptHubKeySet({ keys: 'bm90IGpzb24', endorsements: [] }, vector.anchor)).toBeNull();
  });
});

describe('the loader', () => {
  const fetchOf = (answers: { status: number; body?: unknown }[], seen: string[] = []): FetchLike => async (url, init) => {
    seen.push(`${init.method} ${url} ${init.headers.authorization}`);
    const a = answers.shift() ?? { status: 500 };
    return { status: a.status, headers: { get: () => null }, text: async () => (a.body === undefined ? '' : JSON.stringify(a.body)) };
  };
  const loader = (answers: { status: number; body?: unknown }[], store = memoryStore<HubBundleState>(), seen: string[] = []) => hubBundleLoader({
    hub: 'https://hub.riverbend.example/', ...who, anchor: vector.anchor, tokens: staticTokens('app-token', 'app-1'), scope: 'api://hub/.default',
    fetch: fetchOf(answers, seen), store, nowMs: () => NOW
  });

  it('keeps a good bundle and the keys it learned, asks with its version, and follows a rotation', async () => {
    const store = memoryStore<HubBundleState>(), seen: string[] = [];
    const l = loader([{ status: 200, body: vector.first }, { status: 200, body: { unchanged: true } }, { status: 200, body: vector.rotated }], store, seen);
    expect((await l.load()).status).toBe('updated');
    expect((await l.load()).status).toBe('unchanged');
    const third = await l.load();
    expect(third.status === 'updated' && third.state.version).toBe(8);
    expect(seen).toEqual([
      'GET https://hub.riverbend.example/api/agent-bundles/front-desk?since=0 Bearer app-token',
      'GET https://hub.riverbend.example/api/agent-bundles/front-desk?since=7 Bearer app-token',
      'GET https://hub.riverbend.example/api/agent-bundles/front-desk?since=7 Bearer app-token'
    ]);
    expect((await l.current())?.keys.map(k => k.kid)).toEqual(['agent_bundle:e2', 'agent_bundle:e1']);
  });

  it('keeps running on the last good bundle when the hub fails, refuses, or sends one that fails a check', async () => {
    const store = memoryStore<HubBundleState>();
    expect((await loader([{ status: 200, body: vector.first }], store).load()).status).toBe('updated');
    for (const [answer, reason] of [
      [{ status: 503 }, 'the hub answered 503'],
      [{ status: 200, body: { ...vector.rotated, sig: flip(vector.rotated.sig) } }, 'its signature does not verify'],
      [{ status: 200, body: vector.first }, 'its version 7 is not newer than 7']
    ] as const) {
      const r = await loader([answer], store).load();
      expect(r).toMatchObject({ status: 'kept', reason });
      expect(r.state?.version).toBe(7);
    }
  });

  it('stops when the hub says the agent is no longer its own, across a restart, and runs again when it is', async () => {
    const store = memoryStore<HubBundleState>();
    expect(await loader([{ status: 410 }], store).load()).toEqual({ status: 'ended', state: null });
    await loader([{ status: 200, body: vector.first }], store).load();
    expect(hubAgentRuns((await loader([], store).current()), { nowMs: NOW })).toBe(true);
    expect((await loader([{ status: 410 }], store).load()).status).toBe('ended');
    // Marked in the store: a hub that can't be reached afterwards doesn't bring it back.
    const after = await loader([{ status: 503 }], store).load();
    expect([after.status, hubAgentRuns(after.state, { nowMs: NOW })]).toEqual(['kept', false]);
    const back = await loader([{ status: 200, body: { unchanged: true } }], store).load();
    expect([back.status, hubAgentRuns(back.state, { nowMs: NOW })]).toEqual(['unchanged', true]);
    expect(hubAgentRuns(await loader([], store).current(), { nowMs: NOW })).toBe(true);
  });

  it('runs an agent only while it has one that is switched on', () => {
    const first = checkHubBundle(vector.first, { ...who, trusted: vector.anchor, after: 6, nowMs: NOW });
    if (!first.ok) throw new Error(first.reason);
    const state = (enabled?: boolean): HubBundleState => ({ version: 7, keys: first.keys, payload: { ...first.payload, definitions: first.payload.definitions.map(d => ({ ...d, body: { ...(d.body as object), ...(enabled === undefined ? {} : { enabled }) } })) } });
    const at = { nowMs: NOW };
    expect([hubAgentRuns(null, at), hubAgentRuns(state(), at), hubAgentRuns(state(true), at), hubAgentRuns(state(false), at)]).toEqual([false, true, true, false]);
    expect(hubAgentRuns({ ...state(), payload: { ...state().payload, definitions: [] } }, at)).toBe(false);
  });

  it('takes no new work once the hub hasn\'t vouched for its bundle in 24 hours, a 401 included, and runs again when it does', async () => {
    const store = memoryStore<HubBundleState>(), H = 60 * 60 * 1000;
    let t = NOW;
    const at = (answers: { status: number; body?: unknown }[]) => hubBundleLoader({
      hub: 'https://hub.riverbend.example/', ...who, anchor: vector.anchor, tokens: staticTokens('app-token', 'app-1'), scope: 'api://hub/.default',
      fetch: fetchOf(answers), store, nowMs: () => t
    });
    expect((await at([{ status: 200, body: vector.first }]).load()).status).toBe('updated');
    t = NOW + 23 * H;
    // A hub that no longer trusts this app (401), or one that can't be reached: it runs on, until the bundle is 24 hours unvouched.
    expect(await at([{ status: 401 }]).load()).toMatchObject({ status: 'kept', reason: 'the hub answered 401' });
    expect(hubAgentStopped(await at([]).current(), { nowMs: t })).toBeNull();
    t = NOW + 24 * H + 1;
    expect(await at([{ status: 503 }]).load()).toMatchObject({ status: 'kept' });
    expect(hubAgentStopped(await at([]).current(), { nowMs: t })).toBe('stale');
    // The hub vouches again ("unchanged"): it runs on from now; an app may keep a shorter limit.
    expect((await at([{ status: 200, body: { unchanged: true } }]).load()).status).toBe('unchanged');
    expect(hubAgentStopped(await at([]).current(), { nowMs: t })).toBeNull();
    expect(hubAgentStopped(await at([]).current(), { nowMs: t + 2 * H, maxAgeMs: H })).toBe('stale');
    expect(HUB_BUNDLE_MAX_AGE_MS).toBe(24 * H);
    // A 410 stops it at once, however fresh.
    expect((await at([{ status: 410 }]).load()).status).toBe('ended');
    expect(hubAgentStopped(await at([]).current(), { nowMs: t })).toBe('ended');
  });
});
