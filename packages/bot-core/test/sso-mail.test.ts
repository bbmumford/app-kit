import { describe, expect, it } from 'vitest';
import type { TurnContext } from '@bbmumford/bot-contracts';
import { createHttpClient, memoryClaimStore, memoryStore, memoryTelemetry, staticTokens, type FetchLike } from '@bbmumford/core';
import { activity, BOT_APP, botToken, fakeConnector, fakeIssuer, TEST_TENANT } from '@bbmumford/bot-testing';
import { acsMail, botTokenService, createBotFrameworkVerifier, createTeamsChannel, kvConversationStore, type ChannelAgent, type TeamsConversation } from '../src/index.js';

type Call = { url: string; method: string; body?: unknown; auth?: string };
function fake(answer: (c: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const c = { url, method: init.method, ...(init.body ? { body: JSON.parse(init.body) } : {}), auth: init.headers.authorization };
    calls.push(c);
    const a = answer(c);
    return { status: a.status, headers: { get: () => 'application/json' }, text: async () => (a.body === undefined ? '' : JSON.stringify(a.body)) };
  };
  return { fetch, calls };
}

describe('teams single sign-on', () => {
  function setup() {
    const held = new Map<string, string>();
    const svc = fake(c => {
      const u = new URL(c.url);
      const user = u.searchParams.get('userId') ?? '';
      if (u.pathname.endsWith('/exchange')) {
        const t = (c.body as { token?: string }).token;
        if (t === 'good-sso-token') { held.set(user, 'connection-token'); return { status: 200, body: { token: 'connection-token', expiration: '2099-01-01T00:00:00Z' } }; }
        return { status: 400, body: { error: { code: 'TokenExchangeFailed' } } };
      }
      const t = held.get(user);
      return t ? { status: 200, body: { token: t, expiration: '2099-01-01T00:00:00Z' } } : { status: 404 };
    });
    const http = createHttpClient({ allowHosts: ['token.botframework.com'], tokens: staticTokens('bot-token'), fetch: svc.fetch });
    const issuer = fakeIssuer({ endorsements: ['msteams'] });
    const connector = fakeConnector();
    const assertions: (string | null)[] = [];
    const agent: ChannelAgent = {
      async respond(turn: TurnContext, emit) { assertions.push(turn.assertion ? await turn.assertion() : null); await emit({ type: 'text', text: 'ok', final: true }); },
      async press() { /* none */ }
    };
    const ch = createTeamsChannel({
      connection: 'teams', appIds: [BOT_APP], verifier: createBotFrameworkVerifier({ appIds: [BOT_APP], tenants: [TEST_TENANT], keys: issuer.keys }), connector,
      conversations: kvConversationStore(memoryStore<TeamsConversation>()), claims: memoryClaimStore(), posts: memoryStore(), agent, render: { universalActions: true, theme: { productName: 'Helper' } },
      routes: () => ({}), telemetry: memoryTelemetry(),
      sso: { tokens: botTokenService({ http, connectionName: 'sso' }), connectionName: 'sso', resource: { id: 'agent-app', uri: 'api://agent.example.test/agent-app' } }
    });
    const post = (a: Record<string, unknown>) => ch.http({ headers: { authorization: `Bearer ${botToken(issuer, a)}` }, body: a });
    return { post, connector, assertions, svc };
  }

  it('asks once to sign in, swaps the Teams token through the token service, then hands tools the person\'s token', async () => {
    const t = setup();
    await t.post(activity({ text: 'hello', id: 'm1' }));
    expect(t.connector.sent.map(s => (s.activity.attachments as { contentType: string }[] | undefined)?.[0]?.contentType ?? s.activity.text)).toEqual(['application/vnd.microsoft.card.oauth', 'ok']);
    expect((t.connector.sent[0]!.activity.attachments as { content: Record<string, unknown> }[])[0]!.content).toMatchObject({ connectionName: 'sso', tokenExchangeResource: { id: 'agent-app' } });
    expect(t.assertions).toEqual([null]);
    await t.post(activity({ text: 'again', id: 'm2' }));
    expect(t.connector.sent.filter(s => s.activity.attachments)).toHaveLength(1);       // not asked again within the hour

    const bad = await t.post(activity({ invoke: 'signin/tokenExchange', id: 'x1', value: { id: 'ex-1', connectionName: 'sso', token: 'forged' } }));
    expect(bad).toMatchObject({ status: 412, body: { id: 'ex-1', connectionName: 'sso' } });
    const good = await t.post(activity({ invoke: 'signin/tokenExchange', id: 'x2', value: { id: 'ex-2', connectionName: 'sso', token: 'good-sso-token' } }));
    expect(good.status).toBe(200);
    const dup = await t.post(activity({ invoke: 'signin/tokenExchange', id: 'x3', value: { id: 'ex-2', connectionName: 'sso', token: 'good-sso-token' } }));
    expect(dup.status).toBe(200);
    expect(t.svc.calls.filter(c => c.url.includes('/exchange'))).toHaveLength(2);          // the duplicate was not exchanged again
    expect(t.svc.calls.every(c => c.auth === 'Bearer bot-token')).toBe(true);

    await t.post(activity({ text: 'now', id: 'm3' }));
    expect(t.assertions.at(-1)).toBe('connection-token');
  });
});

describe('mail through Azure Communication Services', () => {
  it('sends one message as the app, BCC and inline images included, and refuses more than 50 recipients', async () => {
    const f = fake(() => ({ status: 202, body: { id: 'op-1' } }));
    const mail = acsMail({ http: createHttpClient({ allowHosts: ['*.communication.azure.com'], tokens: staticTokens('mi'), fetch: f.fetch }), endpoint: 'https://acs.test.communication.azure.com/', sender: 'notices@example.test' });
    expect(await mail.send({ to: ['a@example.test'], bcc: ['b@example.test'], subject: 'S', html: '<img src="cid:logo">', text: 'T', inline: [{ id: 'logo', name: 'logo.png', contentType: 'image/png', base64: 'AA==' }] })).toEqual({ id: 'op-1' });
    expect(f.calls[0]).toMatchObject({ url: 'https://acs.test.communication.azure.com/emails:send?api-version=2024-07-01', auth: 'Bearer mi',
      body: { senderAddress: 'notices@example.test', recipients: { to: [{ address: 'a@example.test' }], bcc: [{ address: 'b@example.test' }] }, attachments: [{ contentId: 'logo', contentInBase64: 'AA==' }] } });
    const many = Array.from({ length: 51 }, (_, n) => `p${n}@example.test`);
    expect(await mail.send({ to: [], bcc: many, subject: 'S', html: '', text: '' })).toMatchObject({ code: 'invalid_input' });
    expect(f.calls).toHaveLength(1);
  });
});
