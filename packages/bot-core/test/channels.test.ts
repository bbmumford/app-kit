import { describe, expect, it } from 'vitest';
import type { CardModel, Plan, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import { memoryClaimStore, memoryStore, memoryTelemetry, type DelegatedPerson } from '@bbmumford/core';
import { createReceipts, type McpClientPolicy } from '@bbmumford/mcp';
import { activity, BOT_APP, botToken, fakeConnector, fakeIssuer, storeContract, TEST_TENANT, verifierContract } from '@bbmumford/bot-testing';
import {
  createBotFrameworkVerifier, createMailChannel, createMcpServeChannel, createNoticeService, createScheduler, createTeamsChannel, createWebChannel,
  kvConversationStore, type ChannelAgent, type TeamsConversation
} from '../src/index.js';

verifierContract({ describe, it, expect: expect as never }, issuer => createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: issuer.keys }));
storeContract({ describe, it, expect: expect as never }, () => memoryClaimStore());

const plan = (state: Plan['steps'][0]['state'] = 'proposed'): Plan => ({ id: 'p1', agent: 'helper', conversationId: 'x', principal: 'user:person-0001', principalName: 'Pat', state: 'open', createdAt: '', steps: [
  { capability: 'desk/close', input: {}, card: { summary: 'Close 1' }, confirm: 'confirm', target: null, state, attempt: 0 }] });

function fakeAgent() {
  const seen: { kind: string; turn: TurnContext; p?: unknown }[] = [];
  const agent: ChannelAgent = {
    async respond(turn, emit) { seen.push({ kind: 'respond', turn }); await emit({ type: 'text', text: `you said: ${turn.event.type === 'message' ? turn.event.text : ''}`, final: true }); await emit({ type: 'card', card: { kind: 'plan', plan: plan() }, key: 'plan:p1' }); await emit({ type: 'done', reply: null }); },
    async press(turn, p, emit) {
      seen.push({ kind: 'press', turn, p });
      if (turn.from?.oid !== 'person-0001') { await emit({ type: 'text', text: 'Only Pat can confirm it.', final: true }); return; }
      await emit({ type: 'card', card: { kind: 'plan', plan: plan('done') }, key: 'plan:p1' });
    }
  };
  return { agent, seen };
}

function teams(o: { routes?: Record<string, string[]>; unrouted?: 'nowhere' | 'all-shared' } = {}) {
  const issuer = fakeIssuer({ endorsements: ['msteams'] });
  const connector = fakeConnector();
  const conversations = kvConversationStore(memoryStore<TeamsConversation>());
  const telemetry = memoryTelemetry();
  const { agent, seen } = fakeAgent();
  const ch = createTeamsChannel({
    connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: issuer.keys }),
    connector, conversations, claims: memoryClaimStore(), posts: memoryStore(), agent, render: { universalActions: true, theme: { productName: 'Helper' } },
    welcome: () => 'Hello, I can help.', routes: () => o.routes ?? {}, ...(o.unrouted ? { unrouted: o.unrouted } : {}), telemetry, stepUpUrl: () => 'https://chat.example.test/'
  });
  const post = (a: Record<string, unknown>, token?: string | null) => ch.http({ headers: token === null ? {} : { authorization: `Bearer ${token ?? botToken(issuer, a)}` }, body: a });
  return { ch, connector, conversations, telemetry, seen, post, issuer };
}

describe('teams channel', () => {
  it('refuses with a reason, runs a message once, keeps the conversation record, and updates a plan card in place', async () => {
    const t = teams();
    const a = activity({ text: 'hello' });
    expect((await t.post(a, null)).status).toBe(401);
    expect(t.telemetry.events.find(e => e.props.outcome === 'refused')?.props.reason).toBe('no_token');
    expect((await t.post(a)).status).toBe(200);
    expect((await t.post(a)).status).toBe(200);                                  // a duplicate
    expect(t.seen.filter(s => s.kind === 'respond')).toHaveLength(1);
    expect(t.connector.sent.map(s => s.activity.text ?? 'card')).toEqual(['you said: hello', 'card']);
    expect(await t.conversations.personalFor('person-0001')).toMatchObject({ conversationId: 'a:person-0001', serviceUrl: 'https://smba.trafficmanager.net/test/' });
    const press = activity({ invoke: 'adaptiveCard/action', value: { action: { verb: 'plan.run', data: { verb: 'plan.run', plan: 'p1', step: 0 } } } });
    const r = await t.post(press);
    expect(r.body).toMatchObject({ statusCode: 200, value: 'Working on it…' });
    expect(t.seen.at(-1)).toMatchObject({ kind: 'press', p: { verb: 'plan.run', planId: 'p1', index: 0 } });
    expect(t.connector.updated).toHaveLength(1);                                // the same card, updated
  });

  it('answers in a group chat only when mentioned; a press note from someone else goes to their 1:1 only', async () => {
    const t = teams();
    await t.post(activity({ text: 'hi', from: 'person-0002' }));                 // their 1:1 is on record
    const sent = t.connector.sent.length;
    await t.post(activity({ text: 'chatter', kind: 'groupChat', conversation: '19:group@thread.v2' }));
    expect(t.connector.sent.length).toBe(sent);
    await t.post(activity({ text: 'help', kind: 'groupChat', conversation: '19:group@thread.v2', mention: true }));
    expect(t.connector.sent.at(-2)?.activity.text).toBe('you said: help');
    await t.post(activity({ invoke: 'adaptiveCard/action', from: 'person-0002', kind: 'groupChat', conversation: '19:group@thread.v2', value: { action: { verb: 'plan.run', data: { plan: 'p1', step: 0 } } } }));
    const last = t.connector.sent.at(-1)!;
    expect(last).toMatchObject({ conversationId: 'a:person-0002', activity: { text: 'Only Pat can confirm it.' } });
  });

  it('welcomes once per conversation, and marks a blocked person', async () => {
    const t = teams();
    const add = activity({ type: 'conversationUpdate', membersAdded: [`28:${BOT_APP}`] });
    await t.post(add);
    await t.post({ ...add, id: 'm-other' });
    expect(t.connector.sent.filter(s => s.activity.text === 'Hello, I can help.')).toHaveLength(1);
    t.connector.failNext(403, 'MessageWritesBlocked');
    const r = await t.ch.proactive.toPerson({ tenantId: TEST_TENANT as never, oid: 'person-0001' as never }, { text: 'digest' });
    expect(r).toMatchObject({ ok: false, error: { code: 'blocked_by_user' } });
    expect(await t.conversations.personalFor('person-0001')).toBeNull();
  });

  it('routes notices by data, sends once per notice version, and edits posted cards in place', async () => {
    const t = teams({ routes: { changes: ['19:changes@thread.v2'] } });
    await t.post(activity({ text: 'x', kind: 'groupChat', conversation: '19:changes@thread.v2', mention: true }));
    await t.post(activity({ text: 'x', kind: 'groupChat', conversation: '19:alerts@thread.v2', mention: true }));
    const before = t.connector.sent.length;
    const notices = createNoticeService({ proactive: t.ch.proactive, store: memoryStore(), telemetry: memoryTelemetry() });
    const card: CardModel = { kind: 'notice', tone: 'change', title: 'CH-1 Firewall change', facts: [] };
    expect((await notices.publish({ id: 'change:1', version: 1, card, to: { route: 'changes' } })).filter(r => r.ok)).toHaveLength(1);
    expect(t.connector.sent.slice(before).map(s => s.conversationId)).toEqual(['19:changes@thread.v2']);
    expect(await notices.publish({ id: 'change:1', version: 1, card, to: { route: 'changes' } })).toEqual([]);
    await notices.publish({ id: 'change:1', version: 2, card: { ...card, title: 'CH-1 Firewall change (moved)' }, to: { route: 'changes' } });
    expect(t.connector.updated.at(-1)?.conversationId).toBe('19:changes@thread.v2');
    expect(await notices.withdraw('change:1')).toBe(1);
    const unrouted = await t.ch.proactive.toRoute('nothing', { text: 'x' }, { onceKey: 'n1' });
    expect(unrouted).toEqual([]);
    const sent = t.connector.sent.length;                                        // the chat it was asked in is left out
    expect(await notices.publish({ id: 'change:2', version: 1, card, to: { route: 'changes', exclude: ['19:changes@thread.v2'] } })).toEqual([]);
    expect(t.connector.sent.length).toBe(sent);
  });

  it('routes: only the chats the agent is in; "*" is every shared chat; a card\'s later versions go where it was first posted, even after the route changes', async () => {
    let routes: Record<string, string[]> = { changes: ['19:changes@thread.v2', '19:gone@thread.v2'], everyone: ['*'] };
    const t = teams();
    const ch = createTeamsChannel({ connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: t.issuer.keys }),
      connector: t.connector, conversations: t.conversations, claims: memoryClaimStore(), posts: memoryStore(), agent: fakeAgent().agent, render: { universalActions: true, theme: { productName: 'Helper' } },
      routes: () => routes, telemetry: memoryTelemetry() });
    for (const conversation of ['19:changes@thread.v2', '19:alerts@thread.v2']) await ch.http({ headers: { authorization: `Bearer ${botToken(t.issuer, activity({ text: 'x', kind: 'groupChat', conversation, mention: true }))}` }, body: activity({ text: 'x', kind: 'groupChat', conversation, mention: true }) }).catch(() => null);
    const regs = await t.conversations.shared();
    if (regs.length < 2) for (const conversation of ['19:changes@thread.v2', '19:alerts@thread.v2']) await t.conversations.upsert({ conversationId: conversation, teamsKind: 'groupChat', tenantId: TEST_TENANT, serviceUrl: 'https://smba.trafficmanager.net/test/', botId: `28:${BOT_APP}` });
    expect((await ch.proactive.toRoute('changes', { text: 'x' }, { onceKey: 'r1' })).map(r => r.ok ? r.conversationId : 'failed')).toEqual(['19:changes@thread.v2']);
    expect((await ch.proactive.toRoute('everyone', { text: 'x' }, { onceKey: 'r2' })).map(r => r.ok ? r.conversationId : 'failed').sort()).toEqual(['19:alerts@thread.v2', '19:changes@thread.v2']);
    const notices = createNoticeService({ proactive: ch.proactive, store: memoryStore(), telemetry: memoryTelemetry() });
    const card: CardModel = { kind: 'notice', tone: 'change', title: 'CH-9', facts: [] };
    await notices.publish({ id: 'change:9', version: 1, card, to: { route: 'changes' } });
    routes = { changes: ['19:alerts@thread.v2'], everyone: ['*'] };                // the route moves after the card was posted
    await notices.publish({ id: 'change:9', version: 2, card: { ...card, title: 'CH-9 (moved)' }, to: { route: 'changes' } });
    expect(t.connector.updated.at(-1)).toMatchObject({ conversationId: '19:changes@thread.v2' });
  });

  it('a key not endorsed for the channel is refused; a failing button gives the presser a reference, never the error; each turn carries the id made at the door', async () => {
    const other = fakeIssuer({ endorsements: ['skype'] });
    const v = createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: other.keys });
    const a = activity({ text: 'hi' });
    expect(await v.verify({ authorization: `Bearer ${botToken(other, a)}` }, a as never)).toMatchObject({ ok: false, reason: 'endorsement' });
    const t = teams();
    await t.post(activity({ text: 'hi', from: 'person-0001' }));                  // their 1:1 is on record
    const telemetry = memoryTelemetry();
    const ch = createTeamsChannel({ connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: t.issuer.keys }),
      connector: t.connector, conversations: t.conversations, claims: memoryClaimStore(), posts: memoryStore(), agent: fakeAgent().agent, render: { universalActions: true, theme: { productName: 'Helper' } },
      routes: () => ({}), telemetry, actions: async () => { throw new Error('secret stack detail'); } });
    const press = activity({ invoke: 'adaptiveCard/action', kind: 'groupChat', conversation: '19:group@thread.v2', value: { action: { verb: 'alert.snooze', data: { key: 'k' } } } });
    await ch.http({ headers: { authorization: `Bearer ${botToken(t.issuer, press)}` }, body: press });
    const note = t.connector.sent.at(-1)!;
    expect(note.conversationId).toBe('a:person-0001');
    expect(String(note.activity.text)).toMatch(/Reference: cid_/);
    expect(String(note.activity.text)).not.toContain('secret stack detail');
    const accepted = telemetry.events.find(e => e.name === 'channel.activity' && e.props.outcome === 'accepted')!.props.correlationId;
    expect(telemetry.errors.at(-1)?.props).toMatchObject({ where: 'teams.action', correlationId: accepted });
  });

  it('a press by someone with no 1:1 chat on record: the note about it goes nowhere, never the shared chat', async () => {
    const t = teams();
    await t.post(activity({ text: 'help', kind: 'groupChat', conversation: '19:group@thread.v2', mention: true }));
    const sent = t.connector.sent.length;
    await t.post(activity({ invoke: 'adaptiveCard/action', from: 'person-0009', kind: 'groupChat', conversation: '19:group@thread.v2', value: { action: { verb: 'plan.run', data: { plan: 'p1', step: 0 } } } }));
    expect(t.connector.sent.length).toBe(sent);
  });

  it('a welcome that failed to send is tried again on the next event; with no claim store answering, it stays silent', async () => {
    const t = teams();
    t.connector.failNext(500);
    await t.post(activity({ type: 'conversationUpdate', membersAdded: [`28:${BOT_APP}`], kind: 'groupChat', conversation: '19:new@thread.v2' }));
    await t.post(activity({ type: 'conversationUpdate', membersAdded: [`28:${BOT_APP}`], kind: 'groupChat', conversation: '19:new@thread.v2' }));
    expect(t.connector.sent.filter(s => s.conversationId === '19:new@thread.v2').map(s => s.activity.text)).toEqual(['Hello, I can help.']);
    const broken = { ...memoryClaimStore(), claim: async () => { throw new Error('store down'); } };
    const ch = createTeamsChannel({ connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: t.issuer.keys }),
      connector: t.connector, conversations: t.conversations, claims: broken, posts: memoryStore(), agent: fakeAgent().agent, render: { universalActions: true, theme: { productName: 'Helper' } },
      welcome: () => 'Hello, I can help.', routes: () => ({}), telemetry: memoryTelemetry() });
    const a = activity({ type: 'conversationUpdate', membersAdded: [`28:${BOT_APP}`], kind: 'groupChat', conversation: '19:other@thread.v2', id: undefined });
    await ch.http({ headers: { authorization: `Bearer ${botToken(t.issuer, a)}` }, body: { ...a, id: undefined } }).catch(() => null);
    expect(t.connector.sent.some(s => s.conversationId === '19:other@thread.v2')).toBe(false);
  });

  it('a form button opens a one-step plan through the agent, with only the typed values', async () => {
    const t = teams();
    const quick: { offer: string; values: Record<string, string> }[] = [];
    const ch = createTeamsChannel({ connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: t.issuer.keys }),
      connector: t.connector, conversations: t.conversations, claims: memoryClaimStore(), posts: memoryStore(), render: { universalActions: true, theme: { productName: 'Helper' } }, routes: () => ({}), telemetry: memoryTelemetry(),
      agent: { respond: async () => undefined, press: async () => undefined, async quick(_turn, p, emit) { quick.push(p); await emit({ type: 'card', card: { kind: 'plan', plan: plan('done') }, key: 'plan:p1' }); } } });
    const a = activity({ invoke: 'adaptiveCard/action', value: { action: { verb: 'plan.quick', data: { verb: 'plan.quick', offer: 'offer-1', q_subject: 'Disk full', note: 'not a form value' } } } });
    expect((await ch.http({ headers: { authorization: `Bearer ${botToken(t.issuer, a)}` }, body: a })).status).toBe(200);
    expect(quick).toEqual([{ offer: 'offer-1', values: { subject: 'Disk full' } }]);
    expect(t.connector.sent.at(-1)?.activity.attachments).toBeTruthy();
  });
});

describe('web chat', () => {
  it('streams the turn as lines, with cards as the web view model; refuses a bad token', async () => {
    const { agent, seen } = fakeAgent();
    const person = { oid: 'person-0001', tid: TEST_TENANT, scopes: ['Agent.Chat'], clientId: 'host', name: 'Pat' } as DelegatedPerson;
    Object.defineProperty(person, 'token', { value: 'person-token' });
    const web = createWebChannel({ connection: 'web', agent, telemetry: memoryTelemetry(),
      authenticate: async h => (h.authorization === 'Bearer good' ? { ok: true, person } : { ok: false, reason: 'scope' }) });
    expect((await web.http({ headers: {}, body: { text: 'hi' } })).status).toBe(401);
    const r = await web.http({ headers: { authorization: 'Bearer good' }, body: { text: 'hello', conversationId: 'conv-0001' } });
    const lines: Record<string, unknown>[] = [];
    for await (const l of r.events!) lines.push(JSON.parse(l));
    expect(lines.map(l => l.type)).toEqual(['text', 'card', 'done', 'end']);
    expect(lines[1]).toMatchObject({ key: 'plan:p1', card: { kind: 'plan', blocks: [{ type: 'step', actions: [{ verb: 'plan.run' }] }] } });
    expect(await seen[0]!.turn.assertion!()).toBe('person-token');
    expect(seen[0]!.turn.channel.conversationId).toBe('person-0001:conv-0001');
    expect(seen[0]!.turn.host.stepUp).toBe(true);
  });
});

describe('mail, MCP and schedules', () => {
  it('mail: answers by e-mail, links a plan to confirm elsewhere, and refuses outside senders', async () => {
    const { agent, seen } = fakeAgent();
    const sent: { to: string[]; text: string }[] = [];
    const mail = createMailChannel({ connection: 'mailbox', agent, mail: { send: async m => { sent.push(m); return { id: 'x' }; } }, allowDomains: ['example.test'],
      resolvePerson: async a => (a === 'pat@example.test' ? { tenantId: TEST_TENANT as never, oid: 'person-0001' as never } : null), confirmUrl: id => `https://chat.example.test/?plan=${id}`, telemetry: memoryTelemetry() });
    expect(await mail.handle({ from: 'x@elsewhere.test', subject: 'hi', text: 'hi', messageId: 'm1' })).toBe('refused');
    expect(await mail.handle({ from: 'pat@example.test', subject: 'printer', text: 'printer broken', messageId: 'm2' })).toBe('answered');
    expect(seen[0]!.turn.host.confirm).toBe(false);
    expect(seen[0]!.turn.assertion).toBeUndefined();
    expect(sent[0]!.text).toContain('To confirm it, open: https://chat.example.test/?plan=p1');
  });

  it('MCP: ask the agent; a plan step runs only after the confirmation round trip, and only through a trusted host', async () => {
    const { agent, seen } = fakeAgent();
    const receipts = createReceipts({ key: async () => new Uint8Array(32).fill(9), claims: memoryClaimStore() });
    const HOST_APP = '0f0f0f0f-1111-4222-8333-444444444444';
    const serve = (clients?: McpClientPolicy) => createMcpServeChannel({ agentKey: 'helper', title: 'Helper', agent, receipts, resource: 'https://agent.example.test/mcp', authorizationServers: ['https://login.example.test'], telemetry: memoryTelemetry(),
      ...(clients ? { clients } : {}),
      authenticate: async () => ({ ok: true, client: HOST_APP, caller: { person: { tenantId: TEST_TENANT as never, oid: 'person-0001' as never }, agent: 'agent:helper', roles: [], groups: [], channel: 'mcp', conversationId: 'c', correlationId: 'x', assertion: async () => 't' } }) });
    const rpcOf = (server: ReturnType<typeof serve>) => async (method: string, params: Record<string, unknown> = {}) => ((await server.http({ method: 'POST', headers: { authorization: 'Bearer t' }, body: { jsonrpc: '2.0', id: 1, method, params } })).body as { result: Record<string, unknown> }).result;
    // A client that confirms in the app, with no approval page: it may ask, never run a step.
    expect(((await rpcOf(serve())('tools/list')).tools as { name: string }[]).map(x => x.name)).toEqual(['ask_helper']);
    const rpc = rpcOf(serve({ clientPolicy: 'allowlist', clients: { [HOST_APP]: { name: 'Agent host', enabled: true, confirmMode: 'token' } } }));
    expect(((await rpc('tools/list')).tools as { name: string }[]).map(x => x.name)).toEqual(['ask_helper', 'run_plan_step']);
    const asked = await rpc('tools/call', { name: 'ask_helper', arguments: { question: 'close 1' } });
    expect(JSON.stringify(asked.structuredContent)).toContain('"plan":"p1"');
    const first = await rpc('tools/call', { name: 'run_plan_step', arguments: { plan: 'p1', step: 0 } });
    expect(first.structuredContent).toMatchObject({ status: 'confirmation_required' });
    expect(seen.filter(s => s.kind === 'press')).toHaveLength(0);
    await rpc('tools/call', { name: 'run_plan_step', arguments: { plan: 'p1', step: 0, confirmationToken: (first.structuredContent as { confirmationToken: string }).confirmationToken } });
    expect(seen.filter(s => s.kind === 'press')).toHaveLength(1);
  });

  it('schedules run once per slot across instances', async () => {
    let clock = Date.UTC(2026, 11, 3, 22, 30);                                   // Friday 09:30 in UTC+11
    const ran: string[] = [];
    const claims = memoryClaimStore();
    const mk = () => createScheduler({ claims, telemetry: memoryTelemetry(), now: () => clock, jobs: [
      { name: 'digest', at: { hour: 8, weekdays: [1, 2, 3, 4, 5], timezone: 'Etc/GMT-11' }, run: async () => { ran.push('digest'); } },
      { name: 'notify', every: 120_000, run: async () => { ran.push('notify'); } }] });
    await Promise.all([mk().tick(), mk().tick()]);
    expect(ran.sort()).toEqual(['digest', 'notify']);
    clock += 60_000; await mk().tick();
    expect(ran).toHaveLength(2);
    clock += 120_000; await mk().tick();
    expect(ran.filter(x => x === 'notify')).toHaveLength(2);
  });
});

export type { TurnOutput };
