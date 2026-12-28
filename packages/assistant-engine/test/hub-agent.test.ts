// The agent's words and skills from its hub (src/hub-agent.ts): a fake hub signs real bundles, and core's loader checks
// them, so these prove the whole path an app runs: the image's bundle until a good one arrives, the hub's persona,
// rules, welcome and skills laid over it, and what it may reach left the app's own.
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { memoryStore, memoryTelemetry, staticTokens, type FetchLike, type HubBundleKey, type HubBundleState } from '@bbmumford/core';
import type { AgentBundle } from '@bbmumford/bot-contracts';
import { hubBundleProblems, hubDefinitions, hubSkillKey, overlay, welcomeOf, HUB_WELCOME_MAX, type HubBundleSettings } from '../src/index.js';

const HUB = 'https://hub.riverbend.example';
const CLIENT = 'app:00000000-0000-4000-8000-0000000000e1';
const NOW = Date.UTC(2026, 11, 19, 1, 0, 0);
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function hubKey(kid: string): { key: KeyObject; jwk: HubBundleKey } {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const j = privateKey.export({ format: 'jwk' }) as { x: string; y: string };
  return { key: privateKey, jwk: { kty: 'EC', crv: 'P-256', x: j.x, y: j.y, kid, alg: 'ES256', use: 'sig' } as HubBundleKey };
}
const K = hubKey('v1');
const settings: HubBundleSettings = { hub: HUB, install: HUB, agent: 'ai-engineer', client: CLIENT, scope: 'api://hub/.default', anchor: [K.jwk] };

const agentDef = (body: Record<string, unknown> = {}) => ({ kind: 'agent', key: 'ai-engineer', version: 3, title: 'Workshop helper',
  body: { persona: 'You help the workshop.', rules: ['Be brief.'], runtime: 'external', client: 'ai-engineer', skills: ['tickets', 'parts@2'], ...body } });
const skillDefs = [
  { kind: 'agent-skill', key: 'tickets', version: 1, title: 'Tickets', body: { purpose: 'Work the queue.', instructions: 'Use the desk tools.', asks: ['my tickets'], tools: ['desk.tickets.*'] } },
  { kind: 'agent-skill', key: 'parts', version: 2, title: 'Parts', body: { purpose: 'Find parts.', instructions: 'Read only.', tools: ['desk.assets.read'] } }
];

function signed(definitions: unknown[], version = NOW, key = K) {
  const payload = Buffer.from(JSON.stringify({ v: 1, typ: 'opsdeck.agent-bundle', install: HUB, agent: 'ai-engineer', client: CLIENT, version, iat: Math.floor(NOW / 1000), definitions }));
  const keys = Buffer.from(JSON.stringify([key.jwk]));
  const s = (b: Buffer) => b64(sign('sha256', b, { key: key.key, dsaEncoding: 'ieee-p1363' }));
  return { payload: b64(payload), sig: s(payload), kid: key.jwk.kid, keys: { keys: b64(keys), endorsements: [{ kid: key.jwk.kid, sig: s(keys) }] } };
}

function hub(answer: () => { status: number; body?: unknown }) {
  const asked: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    asked.push(`${url} ${(init?.headers as Record<string, string>)?.authorization ?? ''}`);
    const a = answer();
    return new Response(a.body === undefined ? '' : JSON.stringify(a.body), { status: a.status });
  };
  return { fetch, asked };
}

const local = (): AgentBundle => ({
  agent: 'ai-engineer', version: 0, issuedAt: new Date(0).toISOString(), epoch: 0,
  agentDefinition: {
    key: 'ai-engineer', title: 'Helper', persona: 'You are {{product}} help.', rules: [], audience: ['role:technician'], channels: [{ connection: 'teams', host: 'teams-bot' }],
    skills: ['tickets', 'parts-desk'], toolSources: [{ connection: 'desk', allow: ['*'] }], model: { chat: 'chat-1', dailyTokens: 100_000 },
    memory: { conversationDays: 7, personDays: 90, maxRows: 24, maxChars: 24_000 }, budgets: { perPersonPerMinute: 5, maxRounds: 4, maxToolCallsPerRound: 4, turnTimeoutMs: 60_000 },
    terms: { product: 'Desk' }, welcome: 'Hello from {{product}}.', timezone: 'UTC', locale: 'en', runtime: 'external', enabled: true
  },
  skills: [
    { key: 'tickets', title: 'Tickets', instructions: 'Help with tickets.', tools: ['*_ticket'], enabled: true },
    { key: 'parts-desk', title: 'Parts desk', instructions: 'Answer parts questions.', tools: ['parts.*'], enabled: true }
  ],
  connections: [], hosts: []
});
function defsWith(answer: () => { status: number; body?: unknown }, store = memoryStore<HubBundleState>()) {
  const h = hub(answer), telemetry = memoryTelemetry();
  const d = hubDefinitions({ settings, local: local(), tokens: staticTokens('app-token'), fetch: h.fetch, store, telemetry, now: () => NOW });
  return { d, h, telemetry, store };
}

describe('the agent from Service Hub', () => {
  it('runs the image until a good bundle arrives', async () => {
    const { d } = defsWith(() => ({ status: 503, body: { error: 'signing-not-set-up' } }));
    await d.refresh();
    expect(d.current()).toMatchObject({ source: 'image', bundle: local() });
  });

  it('takes who it is and its skills\' words from the hub; what it may reach stays the image\'s', async () => {
    const { d, h } = defsWith(() => ({ status: 200, body: signed([agentDef(), ...skillDefs]) }));
    await d.refresh();
    const { bundle, source } = d.current(), img = local();
    expect(source).toBe('hub');
    expect(h.asked[0]).toBe(`${HUB}/api/agent-bundles/ai-engineer?since=0 Bearer app-token`);
    expect(bundle.agentDefinition).toMatchObject({ title: 'Workshop helper', persona: 'You help the workshop.', rules: ['Be brief.'], enabled: true });
    expect(bundle.agentDefinition.toolSources).toEqual(img.agentDefinition.toolSources);
    expect(bundle.agentDefinition.audience).toEqual(img.agentDefinition.audience);
    expect(bundle.agentDefinition.model).toEqual(img.agentDefinition.model);
    // The hub's tickets skill replaces the image's; parts is added; the image's other skills stay.
    expect(bundle.skills.filter(s => s.key === 'tickets')).toEqual([{ key: 'tickets', title: 'Tickets', purpose: 'Work the queue.', instructions: 'Work the queue.\n\nUse the desk tools.', examples: ['my tickets'], tools: ['desk.tickets.*'], enabled: true }]);
    expect(bundle.skills.find(s => s.key === 'parts')?.tools).toEqual(['desk.assets.read']);
    expect(bundle.skills.find(s => s.key === 'parts-desk')).toEqual(img.skills.find(s => s.key === 'parts-desk'));
    expect(bundle.agentDefinition.skills.filter(k => k === 'tickets')).toHaveLength(1);
    expect(bundle.version).toBe(NOW);
  });

  it('reads skill references in the hub\'s own form, "agent-skill:<key>[@<version>]", as it reads bare keys', async () => {
    expect(['agent-skill:tickets', 'agent-skill:parts@2', 'tickets', 'parts@2', 'ai-skill:triage', 'agent-skill:', 'Agent-Skill:x', 'type:tickets'].map(hubSkillKey))
      .toEqual(['tickets', 'parts', 'tickets', 'parts', null, null, null, null]);
    const bare = defsWith(() => ({ status: 200, body: signed([agentDef(), ...skillDefs]) }));
    const hubForm = defsWith(() => ({ status: 200, body: signed([agentDef({ skills: ['agent-skill:tickets', 'agent-skill:parts@2', 'ai-skill:triage'] }), ...skillDefs]) }));
    await bare.d.refresh();
    await hubForm.d.refresh();
    expect(hubForm.d.current().source).toBe('hub');
    expect(hubForm.d.current().bundle.skills).toEqual(bare.d.current().bundle.skills);
    expect(hubForm.d.current().bundle.agentDefinition.skills).toEqual(bare.d.current().bundle.agentDefinition.skills);
    expect(hubForm.d.current().bundle.skills.find(s => s.key === 'tickets')?.instructions).toBe('Work the queue.\n\nUse the desk tools.');
  });

  it('keeps a hub skill\'s purpose apart as well, for routing, while its instructions still open with it', async () => {
    const { d } = defsWith(() => ({ status: 200, body: signed([agentDef(), ...skillDefs]) }));
    await d.refresh();
    expect(d.current().bundle.skills.find(s => s.key === 'tickets')).toMatchObject({ purpose: 'Work the queue.', instructions: 'Work the queue.\n\nUse the desk tools.' });
    expect(d.current().bundle.skills.find(s => s.key === 'parts-desk')).not.toHaveProperty('purpose');
  });

  it('turns a skill off when the hub publishes it switched off, and the agent off when the hub does', async () => {
    let body = signed([agentDef(), { ...skillDefs[0]!, body: { ...skillDefs[0]!.body, enabled: false } }, skillDefs[1]!]);
    const { d } = defsWith(() => ({ status: 200, body }));
    await d.refresh();
    expect(d.current().bundle.skills.find(s => s.key === 'tickets')?.enabled).toBe(false);
    body = signed([agentDef({ enabled: false }), ...skillDefs], NOW + 1);
    await d.refresh();
    expect(d.current().bundle.agentDefinition.enabled).toBe(false);
  });

  it('stops when the hub ends it for this app, across a restart, and runs again on a good bundle', async () => {
    let answer: { status: number; body?: unknown } = { status: 200, body: signed([agentDef(), ...skillDefs]) };
    const { d, store } = defsWith(() => answer);
    await d.refresh();
    answer = { status: 410, body: { error: 'ended' } };
    await d.refresh();
    expect(d.current().bundle.agentDefinition.enabled).toBe(false);
    const again = hubDefinitions({ settings, local: local(), tokens: staticTokens('t'), fetch: hub(() => ({ status: 503 })).fetch, store, telemetry: memoryTelemetry(), now: () => NOW });
    await again.start().then(stop => stop());
    expect(again.current().bundle.agentDefinition.enabled).toBe(false);
    answer = { status: 200, body: signed([agentDef(), ...skillDefs], NOW + 5) };
    await d.refresh();
    expect(d.current().bundle.agentDefinition.enabled).toBe(true);
  });

  it('keeps what it has on a bundle it can\'t trust, and says why once', async () => {
    const stranger = hubKey('v1');
    const { d, telemetry } = defsWith(() => ({ status: 200, body: signed([agentDef(), ...skillDefs], NOW, stranger) }));
    await d.refresh(); await d.refresh();
    expect(d.current().source).toBe('image');
    const said = telemetry.events.filter(e => e.name === 'bundle.load');
    expect(said).toHaveLength(1);
    expect(said[0]!.props).toMatchObject({ status: 'kept', runs: 'false' });
  });

  it('never runs a bundle without a persona', () => {
    const state = { version: 1, keys: [K.jwk], payload: { v: 1, typ: 'opsdeck.agent-bundle', install: HUB, agent: 'ai-engineer', client: CLIENT, version: 1, iat: 1, definitions: [agentDef({ persona: '' })] } } as HubBundleState;
    expect(overlay(local(), state, { nowMs: 1000 }).agentDefinition.enabled).toBe(false);
  });

  it('stops taking work once the hub hasn\'t vouched for its bundle in 24 hours, a 401 included, says so once, and runs again when it does', async () => {
    const H = 3_600_000;
    let t = NOW, answer: { status: number; body?: unknown } = { status: 200, body: signed([agentDef(), ...skillDefs]) };
    const telemetry = memoryTelemetry(), store = memoryStore<HubBundleState>();
    const d = hubDefinitions({ settings, local: local(), tokens: staticTokens('app-token'), fetch: hub(() => answer).fetch, store, telemetry, now: () => t });
    await d.refresh();
    answer = { status: 401 };
    t = NOW + 23 * H;
    await d.refresh();
    expect(d.current().bundle.agentDefinition.enabled).toBe(true);
    t = NOW + 25 * H;
    await d.refresh();
    expect(d.current().bundle.agentDefinition.enabled).toBe(false);
    d.current();
    expect(telemetry.events.filter(e => e.name === 'bundle.stale')).toHaveLength(1);
    answer = { status: 200, body: { unchanged: true } };
    await d.refresh();
    expect(d.current().bundle.agentDefinition).toMatchObject({ enabled: true, persona: 'You help the workshop.' });
    // An app may keep a shorter limit.
    const short = hubDefinitions({ settings: { ...settings, maxAgeHours: 1 }, local: local(), tokens: staticTokens('t'), fetch: hub(() => ({ status: 503 })).fetch, store, telemetry: memoryTelemetry(), now: () => t + 2 * H });
    await short.start().then(stop => stop());
    expect(short.current().bundle.agentDefinition.enabled).toBe(false);
  });
  it('takes the hub\'s welcome, with the agent\'s terms filled in; "" means none; absent or too long keeps the image\'s', async () => {
    const run = async (welcome: unknown) => {
      const { d, telemetry } = defsWith(() => ({ status: 200, body: signed([agentDef(welcome === undefined ? {} : { welcome }), ...skillDefs]) }));
      await d.refresh();
      return { bundle: d.current().bundle, telemetry };
    };
    expect(welcomeOf(local())).toBe('Hello from Desk.');                                  // the image's
    expect(welcomeOf((await run('Kia ora, I help with {{product}}.')).bundle)).toBe('Kia ora, I help with Desk.');
    expect(welcomeOf((await run('')).bundle)).toBeNull();
    expect((await run(undefined)).bundle.agentDefinition.welcome).toBe('Hello from {{product}}.');
    const long = await run('x'.repeat(HUB_WELCOME_MAX + 1));
    expect(long.bundle.agentDefinition.welcome).toBe('Hello from {{product}}.');
    expect(long.telemetry.events.filter(e => e.name === 'bundle.welcome')).toHaveLength(1);
  });
});
describe('hub-bundle settings', () => {
  it('names each problem', () => {
    expect(hubBundleProblems(settings)).toEqual([]);
    expect(hubBundleProblems({ ...settings, client: 'ai-engineer', anchor: [] })).toEqual(['client must be app:<object id>', 'anchor must hold the hub\'s P-256 public key(s)']);
    expect(hubBundleProblems({ ...settings, hub: 'http://hub', scope: 'hub', everyMinutes: 0, maxAgeHours: 200 })).toEqual(['hub must be an https origin', 'scope must be api://<hub app>/.default', 'everyMinutes must be 1 to 60', 'maxAgeHours must be 1 to 168']);
  });
});
