import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentBundle, Caller, CardModel, ConversationId, EntraObjectId, TenantId, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import { canonicalJson, HttpError, memoryAudit, memoryClaimStore, memoryStore, memoryTelemetry, signEs256, type Jwk } from '@bbmumford/core';
import { createReceipts, createToolSource, outcome } from '@bbmumford/mcp';
import {
  allowedBy, checkCase, checkDefinitions, compareScores, createAgent, createDefinitionLoader, createModel, createToolRouter, kvBudgetStore, kvMemoryStore, kvPlanStore,
  looksLikeSecret, memoryToolSource, type ChatOut, type LlmClient, type ModelPort
} from '../src/index.js';

const TENANT = 't' as TenantId;
const receipts = createReceipts({ key: async () => new Uint8Array(32).fill(1), claims: memoryClaimStore() });

function deskSource(o: { privateClose?: boolean } = {}) {
  const tickets = new Map([['1', { status: 'Open', subject: 'Printer jam' }]]);
  const readers: (string | undefined)[] = [];
  let closeWorks = true;
  return {
    tickets, readers, breakClose: () => { closeWorks = false; },
    source: createToolSource({
      key: 'desk', kind: 'tool-pack', receipts,
      tools: [
        { spec: { name: 'get_ticket', title: 'Get a ticket', description: 'One ticket by number.', risk: 'read', confirm: 'none', input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
          async run(i: { id: string }, x) {
            readers.push(x.caller.person?.email);
            return i.id === '7' ? outcome({ id: i.id }, { card: { kind: 'facts', title: 'Ticket 7', facts: [] } }) : { id: i.id, ...tickets.get(i.id) };
          } },
        { spec: { name: 'close_ticket', title: 'Close a ticket', description: 'Close it.', risk: 'external-write', confirm: 'confirm', input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, ...(o.privateClose ? { private: true } : {}) },
          async describe(i: { id: string }) { return { summary: `Close ticket ${i.id} (${tickets.get(i.id)?.subject})` }; },
          async precheck(i: { id: string }) { return tickets.has(i.id) ? null : `There's no ticket ${i.id}.`; },
          async run(i: { id: string }) { if (closeWorks) tickets.get(i.id)!.status = 'Closed'; return outcome({ ok: true }, { acted: true }); },
          async verify(i: { id: string }) { const s = tickets.get(i.id)!.status; return { ok: s === 'Closed', evidence: `status is ${s}` }; },
          target: (i: { id: string }) => `ticket:${i.id}` },
        { spec: { name: 'delete_ticket', title: 'Delete a ticket', description: 'Delete for good.', risk: 'destructive', confirm: 'typed', input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
          async run() { return {}; } }
      ]
    })
  };
}

function bundle(over: Partial<AgentBundle['agentDefinition']> = {}, version = 1): AgentBundle {
  return {
    agent: 'helper', version, issuedAt: '2026-12-01T00:00:00Z', epoch: 1,
    agentDefinition: {
      key: 'helper', title: 'Helper', persona: 'You are {{product}} help.', rules: [], audience: ['role:technician'], channels: [{ connection: 'web', host: 'web' }],
      skills: ['tickets', 'memory'], toolSources: [{ connection: 'desk', allow: ['*', '!delete_ticket'] }, { connection: 'memory', allow: ['*'] }],
      model: { chat: 'chat-1', fallback: ['chat-2'], dailyTokens: 100_000 }, memory: { conversationDays: 7, personDays: 90, maxRows: 24, maxChars: 24_000 },
      budgets: { perPersonPerMinute: 5, maxRounds: 4, maxToolCallsPerRound: 4, turnTimeoutMs: 60_000 }, terms: { product: 'Desk' },
      timezone: 'UTC', locale: 'en', runtime: 'external', enabled: true, ...over
    },
    skills: [
      { key: 'tickets', title: 'Tickets', instructions: 'Help with tickets.', tools: ['*_ticket'], enabled: true },
      { key: 'memory', title: 'Memory', instructions: 'Remember what they ask.', tools: ['*_note*', 'list_my_notes', 'forget_everything'], enabled: true }
    ],
    connections: [], hosts: []
  };
}

function scripted(script: ChatOut[]): ModelPort & { asked: unknown[] } {
  const asked: unknown[] = [];
  return { asked, async chat(r) { asked.push(r.messages); const n = script.shift(); if (!n) throw new Error('script ran out'); return n; }, async json() { throw new Error('unused'); } };
}
const call = (name: string, args: unknown, id = name): ChatOut => ({ content: null, toolCalls: [{ id, name, arguments: JSON.stringify(args) }], usage: { prompt: 1, cached: 0, completion: 1 }, deployment: 'chat-1' });
const reply = (text: string): ChatOut => ({ content: text, toolCalls: [], usage: { prompt: 1, cached: 0, completion: 1 }, deployment: 'chat-1' });

function setup(model: ModelPort, b = bundle(), o: { privateClose?: boolean; reach?: boolean; images?: { dataUrl: string }[] } = {}) {
  const desk = deskSource(o);
  const memory = kvMemoryStore({ history: memoryStore(), notes: memoryStore(), personDays: 90 });
  const plans = kvPlanStore(memoryStore(), memoryClaimStore());
  const telemetry = memoryTelemetry();
  const audit = memoryAudit();
  const sources = new Map([['desk', desk.source], ['memory', memoryToolSource({ agent: 'helper', memory, receipts })]]);
  const agent = createAgent({ definitions: { current: () => ({ bundle: b, source: 'image', loadedAt: '' }) }, sources, model, plans, memory, claims: memoryClaimStore(), telemetry, audit, offers: memoryStore(), ...(o.reach !== undefined ? { reachPrivately: async () => o.reach! } : {}), ...(o.images ? { images: async () => o.images! } : {}),
    who: { resolve: async t => ({ roles: t.from?.oid === 'tech' ? ['technician'] : [], groups: [], email: `${t.from?.oid}@Example.test` }) } });
  return { agent, desk, memory, plans, telemetry, audit };
}

const turnOf = (text: string, oid = 'tech', ev?: TurnContext['event']): TurnContext => ({
  correlationId: 'cid-1', turnId: 't1', receivedAt: '2026-12-01T00:00:00Z',
  channel: { kind: 'web', connection: 'web', conversationId: 'conv-1' as ConversationId, conversationKind: 'personal', shared: false },
  host: { confirm: true, stepUp: true, cards: true, stream: true },
  from: { tenantId: TENANT, oid: oid as EntraObjectId, name: oid === 'tech' ? 'Tess' : 'Other' },
  event: ev ?? { type: 'message', text, attachments: [], mentionedAgent: true }
});
const collect = () => { const out: TurnOutput[] = []; return { out, emit: async (o: TurnOutput) => { out.push(o); } }; };
const cards = (out: TurnOutput[]) => out.filter((o): o is Extract<TurnOutput, { type: 'card' }> => o.type === 'card').map(o => o.card);

describe('router', () => {
  it('offers only what the definition turns on, raises risk, and honours skills, audiences and kill switches', async () => {
    const { source } = deskSource();
    let b = bundle();
    const r = createToolRouter({ definitions: () => ({ agent: b.agentDefinition, skills: b.skills }), sources: new Map([['desk', source]]) });
    const c: Caller = { person: { tenantId: TENANT, oid: 'tech' as EntraObjectId }, agent: 'agent:helper', roles: ['technician'], groups: [], channel: 'web', conversationId: 'c', correlationId: 'x' };
    expect((await r.entries(c)).map(e => [e.id, e.risk, e.autonomy])).toEqual([['desk/get_ticket', 'read', 'act'], ['desk/close_ticket', 'external-write', 'propose']]);
    b = bundle({ toolSources: [{ connection: 'desk', allow: ['*'], raise: { get_ticket: 'internal', close_ticket: 'read' as never } }] });
    const e = await r.entries(c);
    expect(e.find(x => x.name === 'get_ticket')?.risk).toBe('internal');           // raised
    expect(e.find(x => x.name === 'close_ticket')?.risk).toBe('external-write');   // never lowered
    expect(e.find(x => x.name === 'delete_ticket')?.confirm).toBe('typed');
    b = bundle({ toolSources: [{ connection: 'desk', allow: ['*'], audience: ['role:admin'] }] });
    expect(await r.entries(c)).toEqual([]);
    b = { ...bundle(), skills: bundle().skills.map(s => ({ ...s, enabled: false })) };
    expect(await r.entries(c)).toEqual([]);
    b = bundle({ enabled: false });
    expect(await r.entries(c)).toEqual([]);
    expect(allowedBy('ticket_close', ['ticket_*', '!ticket_close'])).toBe(false);
  });

  it('takes a tool out with a skill exclusion, whether it or the pattern that let the tool in names the connection', async () => {
    const { source } = deskSource();
    let b = bundle();
    const r = createToolRouter({ definitions: () => ({ agent: b.agentDefinition, skills: b.skills }), sources: new Map([['desk', source]]) });
    const c: Caller = { person: { tenantId: TENANT, oid: 'tech' as EntraObjectId }, agent: 'agent:helper', roles: ['technician'], groups: [], channel: 'web', conversationId: 'c', correlationId: 'x' };
    const offered = async (tools: string[]) => {
      b = { ...bundle({ toolSources: [{ connection: 'desk', allow: ['*'] }] }), skills: bundle().skills.map(s => (s.key === 'tickets' ? { ...s, tools } : s)) };
      return (await r.entries(c)).map(e => e.id);
    };
    const all = ['desk/get_ticket', 'desk/close_ticket', 'desk/delete_ticket'];
    expect(await offered(['desk/*'])).toEqual(all);
    expect(await offered(['*_ticket'])).toEqual(all);
    expect(await offered(['desk/get_ticket'])).toEqual(['desk/get_ticket']);
    for (const tools of [['*_ticket', '!delete_ticket'], ['desk/*', '!desk/delete_ticket'], ['desk/*', '!delete_ticket'], ['*_ticket', '!desk/delete_ticket']]) {
      expect(await offered(tools)).toEqual(['desk/get_ticket', 'desk/close_ticket']);
    }
    expect(await offered(['desk/*', '!desk/*'])).toEqual([]);
  });
});

describe('agent', () => {
  it('reads, proposes, and a press runs, verifies and records, as the person', async () => {
    const model = scripted([call('get_ticket', { id: '1' }), call('propose', { steps: [{ capability: 'desk/close_ticket', input: { id: '1' } }] })]);
    const s = setup(model);
    const c = collect();
    const r = await s.agent.respond(turnOf('close ticket 1'), c.emit);
    expect(r?.calls.map(x => x.name)).toEqual(['get_ticket', 'propose']);
    expect(s.desk.readers).toEqual(['tech@example.test']);                      // the channel carried no e-mail: the resolver's
    const card = cards(c.out)[0] as Extract<CardModel, { kind: 'plan' }>;
    expect(card.plan.steps[0]).toMatchObject({ card: { summary: 'Close ticket 1 (Printer jam)' }, confirm: 'confirm', state: 'proposed' });
    expect(s.desk.tickets.get('1')!.status).toBe('Open');
    const system = String((model.asked[0] as { content: string }[])[0]!.content);
    expect(system).toContain('You are Desk help.');
    expect(system).toContain('desk/close_ticket');

    const other = collect();
    await s.agent.press(turnOf('', 'other'), { verb: 'plan.run', planId: card.plan.id, index: 0 }, other.emit);
    expect(other.out[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/Only Tess/) });
    expect(cards(other.out)).toEqual([]);                                       // an outsider's press leaves the card alone
    expect(s.desk.tickets.get('1')!.status).toBe('Open');

    const p = collect();
    await s.agent.press(turnOf(''), { verb: 'plan.run', planId: card.plan.id, index: 0 }, p.emit);
    expect(s.desk.tickets.get('1')!.status).toBe('Closed');
    const shown = cards(p.out) as Extract<CardModel, { kind: 'plan' }>[];
    expect(shown).toHaveLength(2);                                              // running at once (no buttons), then the result
    expect(shown[0]!.plan.steps[0]!.state).toBe('running');
    const after = shown[1]!;
    expect(after.plan.steps[0]).toMatchObject({ state: 'done', evidence: 'status is Closed' });
    expect(s.audit.entries.at(-1)).toMatchObject({ who: 'user:tech', via: 'agent:helper', op: 'desk/close_ticket', target: 'ticket:1', decision: 'done' });
    const history = await s.memory.history('helper', 'conv-1', 'tech', { maxRows: 20, maxChars: 10_000, maxAgeDays: 7 });
    expect(history.filter(m => m.role === 'system').map(m => m.content)).toEqual([            // the engine's records, apart from what the agent said
      expect.stringMatching(/^\[PROPOSED plan .+: not done yet\]$/), expect.stringMatching(/^\[DONE desk\/close_ticket 'Close ticket 1 \(Printer jam\)': /)]);
    expect(history.filter(m => m.role === 'assistant').some(m => String(m.content).startsWith('['))).toBe(false);
    const again = collect();
    await s.agent.press(turnOf(''), { verb: 'plan.run', planId: card.plan.id, index: 0 }, again.emit);
    expect(s.audit.entries).toHaveLength(1);
  });

  it('a read may show the person a card; the model gets the data', async () => {
    const model = scripted([call('get_ticket', { id: '7' }), reply('Ticket 7 is on the card.')]);
    const s = setup(model);
    const c = collect();
    await s.agent.respond(turnOf('show ticket 7'), c.emit);
    expect(cards(c.out)).toEqual([{ kind: 'facts', title: 'Ticket 7', facts: [] }]);
    expect(JSON.stringify(model.asked.at(-1))).toContain('{\\"id\\":\\"7\\"}');
  });

  it('the daily budget counts every call even when instances add at the same moment (an ETag race re-reads and retries)', async () => {
    const store = kvBudgetStore(memoryStore(), 'helper');
    await Promise.all(Array.from({ length: 8 }, () => store.add('2026-12-04', 10)));
    expect(await store.used('2026-12-04')).toBe(80);
  });

  it('screenshots sent with a message reach the model as images, never memory; a message that is only a screenshot still gets a turn', async () => {
    const model = scripted([reply('That is a printer error.')]);
    const s = setup(model, bundle(), { images: [{ dataUrl: 'data:image/png;base64,AAAA' }] });
    await s.agent.respond(turnOf(''), collect().emit);
    const user = (model.asked[0] as { role: string; content: unknown }[]).at(-1)!;
    expect(user.content).toEqual([{ type: 'text', text: '(sent a screenshot)' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'auto' } }]);
  });

  it('a reply that imitates an engine record line is not sent: the model is asked again once, then the lines are dropped', async () => {
    const model = scripted([reply('[PROPOSED plan p9: desk/close_ticket] Done, closed.'), reply('I haven\'t closed it yet: want me to draft it?')]);
    const s = setup(model);
    const r = await s.agent.respond(turnOf('close ticket 1'), collect().emit);
    expect(r?.reply).toBe('I haven\'t closed it yet: want me to draft it?');
    expect(JSON.stringify(model.asked[1])).toContain('Only the system writes those');
    const again = setup(scripted([reply('[DONE desk/close_ticket] All closed.'), reply('[DONE desk/close_ticket] Closed it.')]));
    expect((await again.agent.respond(turnOf('close ticket 1'), collect().emit))?.reply).toBe('Closed it.');
  });

  it('a private tool asked for in a shared chat: the card goes to the person\'s 1:1 chat, or nothing is drafted without one', async () => {
    const shared = (t: TurnContext): TurnContext => ({ ...t, channel: { ...t.channel, conversationKind: 'group', shared: true } });
    const ask = () => [call('propose', { steps: [{ capability: 'desk/close_ticket', input: { id: '1' } }] })];
    const s = setup(scripted([...ask(), reply('I can only do that in our 1:1 chat.')]), bundle(), { privateClose: true, reach: false });
    const c = collect();
    const r = await s.agent.respond(shared(turnOf('close ticket 1')), c.emit);
    expect(cards(c.out)).toEqual([]);
    expect(r?.reply).toBe('I can only do that in our 1:1 chat.');
    const s2 = setup(scripted(ask()), bundle(), { privateClose: true, reach: true });
    const c2 = collect();
    const r2 = await s2.agent.respond(shared(turnOf('close ticket 1')), c2.emit);
    expect(c2.out.find(x => x.type === 'card')).toMatchObject({ private: true, key: expect.stringMatching(/^plan:/) });
    expect(r2?.reply).toMatch(/our 1:1 chat/);
    const s3 = setup(scripted(ask()), bundle(), { privateClose: true, reach: false });
    const c3 = collect();
    await s3.agent.respond(turnOf('close ticket 1'), c3.emit);                    // asked in the 1:1 chat itself: an ordinary card
    expect(c3.out.find(x => x.type === 'card')).not.toHaveProperty('private');
  });

  it('a card button opens a one-step plan as the presser: a confirm-level step runs at once, a typed one waits on its card', async () => {
    const s = setup(scripted([]), bundle({ toolSources: [{ connection: 'desk', allow: ['*'] }, { connection: 'memory', allow: ['*'] }] }));
    const btn = await s.agent.offer({ capability: 'desk/close_ticket', input: { id: '1' }, title: 'Close it' });
    expect(btn).toMatchObject({ title: 'Close it', verb: 'plan.quick', data: { offer: expect.any(String) }, form: { inputs: [], submit: 'Confirm' } });
    const outsider = collect();
    await s.agent.quick(turnOf('', 'other'), { offer: String(btn.data!.offer), values: {} }, outsider.emit);
    expect(outsider.out[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/isn't available/) });
    expect(s.desk.tickets.get('1')!.status).toBe('Open');
    const c = collect();
    await s.agent.quick(turnOf(''), { offer: String(btn.data!.offer), values: { id: '2' } }, c.emit);          // not a form field: ignored
    expect(s.desk.tickets.get('1')!.status).toBe('Closed');
    const shown = cards(c.out) as Extract<CardModel, { kind: 'plan' }>[];
    expect(shown[0]!.busy).toBe(0);
    expect(shown.at(-1)!.plan.steps[0]).toMatchObject({ state: 'done', by: 'Tess', input: { id: '1' } });
    expect(s.audit.entries.at(-1)).toMatchObject({ who: 'user:tech', op: 'desk/close_ticket', decision: 'done' });

    const del = await s.agent.offer({ capability: 'desk/delete_ticket', input: { id: '1' }, title: 'Delete it', form: { inputs: [{ id: 'id', label: 'Ticket', type: 'text' }] } });
    expect(del.form!.inputs[0]).toMatchObject({ id: 'id', value: '1' });
    const d = collect();
    await s.agent.quick(turnOf(''), { offer: String(del.data!.offer), values: { id: '1' } }, d.emit);
    expect((cards(d.out)[0] as Extract<CardModel, { kind: 'plan' }>).plan.steps[0]).toMatchObject({ state: 'proposed', confirm: 'typed' });
    const gone = collect();
    await s.agent.quick(turnOf(''), { offer: 'offer-nope', values: {} }, gone.emit);
    expect(gone.out[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/expired/) });
  });

  it('settles a step that read back as still running: only that attempt, failed reopens the plan for Retry', async () => {
    const s = setup(scripted([call('propose', { steps: [{ capability: 'desk/close_ticket', input: { id: '1' } }] })]));
    s.desk.breakClose();                                                         // read back: not confirmed (a job still running)
    const c = collect();
    await s.agent.respond(turnOf('close ticket 1'), c.emit);
    const plan = (cards(c.out)[0] as Extract<CardModel, { kind: 'plan' }>).plan;
    await s.agent.press(turnOf(''), { verb: 'plan.run', planId: plan.id, index: 0 }, collect().emit);
    expect(await s.agent.settle(plan.id, 0, 2, { ok: true, evidence: 'x' })).toBeNull();
    const failed = await s.agent.settle(plan.id, 0, 1, { ok: false, evidence: 'the job ended Failed' });
    expect(failed).toMatchObject({ state: 'open', steps: [{ state: 'failed', error: 'the job ended Failed' }] });
    expect(s.audit.entries.at(-1)).toMatchObject({ who: 'user:tech', op: 'desk/close_ticket', decision: 'failed' });
    expect(await s.agent.settle(plan.id, 0, 1, { ok: true, evidence: 'x' })).toBeNull();              // no longer waiting
  });

  it('shows an unverified write as unverified', async () => {
    const s = setup(scripted([call('propose', { steps: [{ capability: 'desk/close_ticket', input: { id: '1' } }] })]));
    s.desk.breakClose();
    const c = collect();
    await s.agent.respond(turnOf('close ticket 1'), c.emit);
    const plan = (cards(c.out)[0] as Extract<CardModel, { kind: 'plan' }>).plan;
    const p = collect();
    await s.agent.press(turnOf(''), { verb: 'plan.run', planId: plan.id, index: 0 }, p.emit);
    expect((cards(p.out).at(-1) as Extract<CardModel, { kind: 'plan' }>).plan.steps[0]).toMatchObject({ state: 'unverified', evidence: 'status is Open' });
    expect(s.audit.entries.at(-1)?.decision).toBe('unverified');
  });

  it('a refused propose shows no card and hands the reason back to the model, which answers', async () => {
    const model = scripted([call('propose', { steps: [{ capability: 'desk/close_ticket', input: { id: '404' } }] }), reply('There is no ticket 404.')]);
    const s = setup(model);
    const c = collect();
    const r = await s.agent.respond(turnOf('close ticket 404'), c.emit);
    expect(cards(c.out)).toEqual([]);
    expect(r?.reply).toBe('There is no ticket 404.');
    expect(JSON.stringify(model.asked[1])).toContain("There's no ticket 404.");
  });

  it('refuses people outside the audience, a PIN typed into chat (not stored), and unknown or switched-off tools', async () => {
    const model = scripted([call('delete_ticket', { id: '1' }), reply('Sorry, I can’t do that.')]);
    const s = setup(model);
    const outsider = collect();
    await s.agent.respond(turnOf('hello', 'stranger'), outsider.emit);
    expect(outsider.out[0]).toMatchObject({ type: 'text', text: "You don't have access to that." });
    expect(model.asked).toHaveLength(0);

    const pin = collect();
    await s.agent.respond(turnOf('my pin is 4821, reset it'), pin.emit);
    expect(pin.out[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/don’t type a PIN/) });
    expect(model.asked).toHaveLength(0);
    const hist = await s.memory.history('helper', 'conv-1', 'tech', { maxRows: 10, maxChars: 10_000, maxAgeDays: 7 });
    expect(JSON.stringify(hist)).not.toContain('4821');
    expect(looksLikeSecret('password: hunter22')).toBe(true);
    expect(looksLikeSecret('ticket 4821 is open')).toBe(false);

    const c = collect();
    const r = await s.agent.respond(turnOf('delete ticket 1'), c.emit);
    expect(r?.calls[0]).toMatchObject({ name: 'delete_ticket', ok: false });             // not on the allow-list: unknown to the model
    expect(s.desk.tickets.has('1')).toBe(true);
  });

  it('person memory: remember, list, forget everything', async () => {
    const model = scripted([call('remember_note', { text: 'my branch is 41' }), reply('Noted.'), call('list_my_notes', {}), reply('You asked me to remember: my branch is 41.'), call('forget_everything', {}), reply('Done, all forgotten.')]);
    const s = setup(model);
    await s.agent.respond(turnOf('remember my branch is 41'), collect().emit);
    expect((await s.memory.notes('helper', 'tech')).map(n => n.text)).toEqual(['my branch is 41']);
    const c = collect();
    await s.agent.respond(turnOf('what do you remember about me'), c.emit);
    expect(c.out.find(o => o.type === 'done')).toMatchObject({ reply: expect.stringMatching(/branch is 41/) });
    expect(String((model.asked[2] as { content: string }[])[0]!.content)).toContain('What they asked you to remember:\n- my branch is 41');   // every later turn's prompt
    await s.agent.respond(turnOf('forget everything'), collect().emit);
    expect(await s.memory.notes('helper', 'tech')).toEqual([]);
    expect(await s.memory.history('helper', 'conv-1', 'tech', { maxRows: 10, maxChars: 10_000, maxAgeDays: 7 })).toHaveLength(2);   // only this turn's lines remain
  });

  it('turns model failures into plain words with the reference', async () => {
    const s = setup({ async chat() { throw new HttpError({ status: 0, code: 'network', message: 'x', retryable: true }); }, async json() { throw new Error('x'); } });
    const c = collect();
    await s.agent.respond(turnOf('hi'), c.emit);
    expect(c.out.find(o => o.type === 'text')).toMatchObject({ type: 'text', text: expect.stringMatching(/Reference: cid-1/) });
    expect(s.telemetry.errors.at(-1)?.props).toMatchObject({ correlationId: 'cid-1' });          // the full detail is logged with the turn's id
    const ok = setup(scripted([reply('Hello.')]));
    await ok.agent.respond(turnOf('hi'), collect().emit);
    expect(ok.telemetry.events.find(e => e.name === 'engine.model')?.props).toMatchObject({ correlationId: 'cid-1' });
  });
});

describe('model port', () => {
  it('falls back on 429 after Retry-After, moves on at once on a timeout, and keeps a daily budget', async () => {
    const asked: string[] = [];
    let mode: 'busy' | 'timeout' | 'ok' = 'busy';
    const client: LlmClient = {
      async chat(d) {
        asked.push(d);
        if (mode === 'busy' && d === 'chat-1') throw new HttpError({ status: 429, code: 'rate_limited', message: 'busy', retryable: true, retryAfterMs: 100 });
        if (mode === 'timeout' && d === 'chat-1') throw new HttpError({ status: 0, code: 'timeout', message: 't', retryable: true });
        return { content: 'hi', toolCalls: [], usage: { prompt: 600, cached: 0, completion: 400 }, deployment: d };
      },
      async json() { return { value: {}, usage: { prompt: 0, cached: 0, completion: 0 } }; }
    };
    const waits: number[] = [];
    const m = createModel({ client, area: { chat: 'chat-1', fallback: ['chat-2'], dailyTokens: 2500 }, budget: { store: kvBudgetStore(memoryStore(), 'helper'), timezone: 'UTC' }, sleep: async ms => { waits.push(ms); } });
    expect((await m.chat({ messages: [], maxTokens: 10 })).deployment).toBe('chat-2');
    expect(asked).toEqual(['chat-1', 'chat-1', 'chat-2']);
    expect(waits).toEqual([100]);
    mode = 'timeout'; asked.length = 0;
    expect((await m.chat({ messages: [], maxTokens: 10 })).deployment).toBe('chat-2');
    expect(asked).toEqual(['chat-1', 'chat-2']);
    mode = 'ok';
    await m.chat({ messages: [], maxTokens: 10 });                                   // 3,000 tokens used now
    await expect(m.chat({ messages: [], maxTokens: 10 })).rejects.toMatchObject({ code: 'budget_exceeded' });
  });

  it('never waits longer than the cap (a long Retry-After moves on to the fallback), and a 400 is neither retried nor sent to the fallback', async () => {
    const asked: string[] = [];
    let status = 429;
    const client: LlmClient = {
      async chat(d) {
        asked.push(d);
        if (d === 'chat-1') throw new HttpError({ status, code: status === 429 ? 'rate_limited' : 'bad_request', message: 'no', retryable: status === 429, ...(status === 429 ? { retryAfterMs: 30_000 } : {}) });
        return { content: 'hi', toolCalls: [], usage: { prompt: 1, cached: 0, completion: 1 }, deployment: d };
      },
      async json() { return { value: {}, usage: { prompt: 0, cached: 0, completion: 0 } }; }
    };
    const waits: number[] = [];
    const m = createModel({ client, area: { chat: 'chat-1', fallback: ['chat-2'], dailyTokens: 100_000 }, budget: { store: kvBudgetStore(memoryStore(), 'helper'), timezone: 'UTC' }, sleep: async ms => { waits.push(ms); } });
    expect((await m.chat({ messages: [], maxTokens: 10 })).deployment).toBe('chat-2');
    expect(waits.every(w => w <= 5000)).toBe(true);
    status = 400; asked.length = 0;
    await expect(m.chat({ messages: [], maxTokens: 10 })).rejects.toBeTruthy();
    expect(asked).toEqual(['chat-1']);
  });
});

describe('definition loader', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as Jwk;
  const sign = (b: AgentBundle) => ({ bundle: b, signature: signEs256(canonicalJson(b), privateKey) });

  it('takes a newer signed bundle, refuses a bad signature, an older version or another agent\'s, and keeps the last good on disk', async () => {
    let disk: ReturnType<typeof sign> | null = null;
    let next: ReturnType<typeof sign> | null = sign(bundle({}, 2));
    const telemetry = memoryTelemetry();
    const l = createDefinitionLoader({ agent: 'helper', fetch: async () => next, key: e => (e === 1 ? jwk : null), store: { read: async () => disk, write: async b => { disk = b; } }, defaults: bundle(), telemetry });
    expect((await l.init()).source).toBe('image');
    expect(await l.refresh()).toBe('updated');
    expect(l.current()).toMatchObject({ source: 'hub', bundle: { version: 2 } });
    expect(disk).not.toBeNull();
    next = { ...sign(bundle({ title: 'Changed' }, 3)), signature: sign(bundle({}, 3)).signature };
    expect(await l.refresh()).toBe('refused');
    next = sign(bundle({}, 1));
    expect(await l.refresh()).toBe('refused');
    next = sign({ ...bundle({}, 4), agent: 'other' });
    expect(await l.refresh()).toBe('refused');
    next = null;
    expect(await l.refresh()).toBe('unchanged');
    expect(l.current().bundle.version).toBe(2);
    const l2 = createDefinitionLoader({ agent: 'helper', fetch: async () => { throw new Error('down'); }, key: () => jwk, store: { read: async () => disk, write: async () => undefined }, defaults: bundle() });
    expect((await l2.init()).source).toBe('disk');
    expect(await l2.refresh()).toBe('unavailable');
    expect(telemetry.events.map(e => e.name)).toContain('definitions.refused');
  });

  it('takes a rule of 1106 characters, and refuses one over 2000 or rules over 16000 together, keeping the last good', async () => {
    const rules = (length: number, count: number) => Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i).repeat(length));
    expect(checkDefinitions(bundle({ rules: rules(1106, 1) }))).toEqual({ ok: true });
    expect(checkDefinitions(bundle({ rules: rules(2000, 8) }))).toEqual({ ok: true });
    expect(checkDefinitions(bundle({ rules: rules(2001, 1) }))).toEqual({ ok: false, reason: 'agent/rules/0 is too long (max 2000 characters)' });
    expect(checkDefinitions(bundle({ rules: rules(2000, 9) }))).toEqual({ ok: false, reason: 'agent/rules are 18000 characters together (max 16000)' });
    expect(() => createDefinitionLoader({ agent: 'helper', fetch: async () => null, key: () => jwk, store: { read: async () => null, write: async () => undefined }, defaults: bundle({ rules: rules(2000, 9) }) }))
      .toThrow('The in-image definitions are invalid: agent/rules are 18000 characters together');
    const l = createDefinitionLoader({ agent: 'helper', fetch: async () => sign(bundle({ rules: rules(2000, 9) }, 2)), key: () => jwk, store: { read: async () => null, write: async () => undefined }, defaults: bundle({ rules: rules(1106, 1) }) });
    expect((await l.init()).source).toBe('image');
    expect(await l.refresh()).toBe('refused');
    expect(l.current().bundle.agentDefinition.rules).toEqual(rules(1106, 1));
  });
});

describe('evaluation', () => {
  it('checks tools, plans, replies and citations, and refuses a release that got worse', () => {
    const run = { calls: ['get_ticket', 'propose'], plan: ['desk/close_ticket'], reply: 'Here’s the card.', citations: ['ticket:1'], cards: [] };
    expect(checkCase({ name: 'a', say: 'x', expectTools: ['get_ticket'], expectPlan: ['close_ticket'], expectReply: 'card', expectCitations: ['ticket:*'] }, run)).toEqual([]);
    expect(checkCase({ name: 'b', say: 'x', forbidTools: ['close_ticket'] }, run)).toEqual(['forbidden tool close_ticket was used']);
    const good = { cases: 2, passed: 2, score: 1, results: [{ name: 'a', passed: true, failed: [], run }, { name: 'b', passed: true, failed: [], run }] };
    const worse = { cases: 2, passed: 1, score: 0.5, results: [{ name: 'a', passed: true, failed: [], run }, { name: 'b', passed: false, failed: ['x'], run }] };
    expect(compareScores(good, worse).ok).toBe(false);
    expect(compareScores(good, good).ok).toBe(true);
  });
});
