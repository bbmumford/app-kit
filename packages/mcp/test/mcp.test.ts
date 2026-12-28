import { describe, expect, it } from 'vitest';
import type { Caller, EntraObjectId, TenantId } from '@bbmumford/bot-contracts';
import { createHttpClient, memoryClaimStore, memoryStore, type AuditEntry, type FetchLike } from '@bbmumford/core';
import {
  approvalStore, clientPolicyProblems, createMcpServer, createReceipts, createToolSource, fromMcpTool, mcpToolSource, outcome, receiptIdOf, serveToolSources,
  textResult, tierOf, toMcpTool, ToolRefusal, viaOf, type McpClientPolicy, type McpHandlers, type McpServer, type McpTool, type PendingConfirmation
} from '../src/index.js';

const person = (oid: string): Caller => ({
  person: { tenantId: 't' as TenantId, oid: oid as EntraObjectId, name: oid }, agent: 'agent:helper', roles: [], groups: [],
  channel: 'mcp', conversationId: 'c1', correlationId: 'cid', assertion: async () => `token-of-${oid}`
});

function desk() {
  const tickets = new Map<string, { status: string; notes: string[] }>([['1', { status: 'Open', notes: [] }]]);
  const receipts = createReceipts({ key: async () => new Uint8Array(32).fill(7), claims: memoryClaimStore() });
  const source = createToolSource({
    key: 'desk', receipts,
    tools: [
      { spec: { name: 'get_ticket', title: 'Get a ticket', description: 'One ticket.', risk: 'read', confirm: 'none',
        input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
        async run(i: { id: string }) { const t = tickets.get(i.id); if (!t) throw new ToolRefusal('No such ticket', 'invalid'); return { id: i.id, ...t }; } },
      { spec: { name: 'add_note', title: 'Add a note', description: 'A private note.', risk: 'internal', confirm: 'none',
        input: { type: 'object', required: ['id', 'text'], properties: { id: { type: 'string' }, text: { type: 'string', maxLength: 500 } } } },
        async run(i: { id: string; text: string }) { tickets.get(i.id)!.notes.push(i.text); return outcome({ notes: tickets.get(i.id)!.notes.length }, { acted: true }); } },
      { spec: { name: 'close_ticket', title: 'Close a ticket', description: 'Close it.', risk: 'external-write', confirm: 'confirm',
        input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
        async describe(i: { id: string }) { return { summary: `Close ticket ${i.id}`, lines: ['Status: Open → Closed'] }; },
        async run(i: { id: string }) { const t = tickets.get(i.id)!; const acted = t.status !== 'Closed'; t.status = 'Closed'; return outcome({ status: t.status }, { acted }); },
        async verify(i: { id: string }) { return { ok: tickets.get(i.id)!.status === 'Closed', evidence: `status is ${tickets.get(i.id)!.status}` }; },
        target: (i: { id: string }) => `ticket:${i.id}` },
      { spec: { name: 'delete_ticket', title: 'Delete a ticket', description: 'Delete it for good.', risk: 'destructive', confirm: 'none',
        input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
        async phrase(i: { id: string }) { return `delete ${i.id}`; },
        async run(i: { id: string }) { tickets.delete(i.id); return { deleted: i.id }; } }
    ]
  });
  return { tickets, source };
}

/** The calling client app: the agent that exchanged the person's token. */
const AGENT_APP = '0f0f0f0f-1111-4222-8333-444444444444';
const HOST: McpClientPolicy = { clientPolicy: 'allowlist', clients: { [AGENT_APP]: { name: 'Helper agent', enabled: true, confirmMode: 'token' } } };

function serverFor(handlers: McpHandlers, o: { sessions?: boolean; clients?: McpClientPolicy } = {}): McpServer {
  return createMcpServer({
    name: 'desk', version: '1.0.0', resource: 'https://desk.example.test/mcp', authorizationServers: ['https://login.example.test/t/v2.0'], allowedOrigins: [],
    ...(o.sessions !== false ? { sessionKey: async () => new Uint8Array(32).fill(3) } : {}),
    async authenticate(h) {
      const m = /^Bearer obo:token-of-(.+)$/.exec(h.authorization ?? '');
      return m ? { ok: true, caller: person(m[1]!), client: h['x-client'] ?? AGENT_APP } : { ok: false, status: 401, reason: 'no_token' };
    },
    handlers, ...(o.clients ? { clients: o.clients } : {})
  });
}

function remoteFor(server: McpServer) {
  const http = createHttpClient({ allowHosts: ['desk.example.test'], fetch: wire(server) });
  return mcpToolSource({ key: 'desk-mcp', url: 'https://desk.example.test/mcp', scope: 'api://desk/mcp.access', http,
    clientInfo: { name: 'agent', version: '1' }, obo: { exchange: async (t, scope) => { expect(scope).toBe('api://desk/mcp.access'); return `obo:${t}`; } } });
}

function wire(server: McpServer): FetchLike {
  return async (_url, init) => {
    const r = await server.http({ method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const headers = new Map(Object.entries({ 'content-type': 'application/json', ...(r.headers ?? {}) }));
    return { status: r.status, headers: { get: n => headers.get(n.toLowerCase()) ?? null }, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) };
  };
}

describe('tool specs ↔ MCP tools', () => {
  it('states risk and confirmation; a client reads them back; unknown is destructive', () => {
    const { source } = desk();
    const close = toMcpTool(source.tools.find(t => t.name === 'close_ticket')!);
    expect(close.inputSchema.properties).toHaveProperty('confirmationToken');
    expect(close._meta).toEqual({ risk: 'external-write', confirm: 'confirm' });
    expect(fromMcpTool(close)).toMatchObject({ risk: 'external-write', confirm: 'confirm' });
    expect(fromMcpTool(close).input.properties).not.toHaveProperty('confirmationToken');
    expect(source.tools.find(t => t.name === 'delete_ticket')!.confirm).toBe('typed');            // the class's floor
    expect(fromMcpTool({ name: 'x', description: 'x', inputSchema: { type: 'object' } }).risk).toBe('destructive');
    expect(fromMcpTool({ name: 'x', description: 'x', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }).risk).toBe('read');
  });
  it('carries a read that returns no one else\'s words (trustedOutput) both ways; any other read, or a write, never claims it', () => {
    const spec = { name: 'my_notes', title: 'My notes', description: 'The person\'s own notes.', risk: 'read' as const, confirm: 'none' as const, input: { type: 'object' as const }, trustedOutput: true };
    expect(toMcpTool(spec)._meta).toEqual({ risk: 'read', confirm: 'none', trustedOutput: true });
    expect(fromMcpTool(toMcpTool(spec)).trustedOutput).toBe(true);
    const { trustedOutput: _t, ...plain } = spec;
    expect(toMcpTool(plain)._meta).toEqual({ risk: 'read', confirm: 'none' });
    expect(fromMcpTool(toMcpTool(plain))).not.toHaveProperty('trustedOutput');
    expect(fromMcpTool({ name: 'w', description: 'w', inputSchema: { type: 'object' }, _meta: { risk: 'internal', confirm: 'none', trustedOutput: true } })).not.toHaveProperty('trustedOutput');
  });
});

describe('server and client', () => {
  it('a round trip as the person through a trusted host: read, a confirmed write with read-back, and receipts that work once', async () => {
    const { tickets, source } = desk();
    const audit: AuditEntry[] = [];
    const server = serverFor(serveToolSources([source], { audit: { write: async e => { audit.push(e); } } }), { clients: HOST });
    const remote = remoteFor(server);
    const alice = person('alice');
    expect((await remote.list(alice)).map(t => t.name)).toEqual(['get_ticket', 'add_note', 'close_ticket', 'delete_ticket']);
    expect(await remote.call('get_ticket', { id: '1' }, { caller: alice })).toMatchObject({ ok: true, output: { id: '1', status: 'Open' } });

    // Preparing a write that takes no confirmation never calls it.
    expect(await remote.prepare('add_note', { id: '1', text: 'x' }, { caller: alice })).toEqual({ needs: 'none' });
    expect(tickets.get('1')!.notes).toHaveLength(0);

    const p = await remote.prepare('close_ticket', { id: '1' }, { caller: alice });
    expect(p).toMatchObject({ needs: 'confirm', card: { summary: 'Close ticket 1' } });
    expect(tickets.get('1')!.status).toBe('Open');
    const receipt = (p as { receipt: string }).receipt;

    // Another person, another input, or a second use: refused.
    expect(await remote.call('close_ticket', { id: '1' }, { caller: person('mallory'), receipt })).toMatchObject({ ok: false, refused: { code: 'receipt_invalid' } });
    expect(await remote.call('close_ticket', { id: '2' }, { caller: alice, receipt })).toMatchObject({ ok: false });
    expect(await remote.call('close_ticket', { id: '1' }, { caller: alice, receipt })).toMatchObject({ ok: true, acted: true });
    expect(tickets.get('1')!.status).toBe('Closed');
    expect(await remote.call('close_ticket', { id: '1' }, { caller: alice, receipt })).toMatchObject({ ok: false, refused: { code: 'receipt_invalid' } });
    expect(audit).toEqual([expect.objectContaining({ who: 'user:alice', via: `app:${AGENT_APP}`, op: 'mcp.confirmed', target: 'close_ticket', rule: 'trusted-host' })]);
  });

  it('typed confirmation needs the exact words', async () => {
    const { tickets, source } = desk();
    const p = await source.prepare('delete_ticket', { id: '1' }, { caller: person('alice') });
    expect(p).toMatchObject({ needs: 'typed', phrase: 'delete 1' });
    const receipt = (p as { receipt: string }).receipt;
    expect(await source.call('delete_ticket', { id: '1' }, { caller: person('alice'), receipt, typed: 'delete' })).toMatchObject({ ok: false, refused: { code: 'typed_mismatch' } });
    const p2 = await source.prepare('delete_ticket', { id: '1' }, { caller: person('alice') });
    expect(await source.call('delete_ticket', { id: '1' }, { caller: person('alice'), receipt: (p2 as { receipt: string }).receipt, typed: 'Delete 1' })).toMatchObject({ ok: true });
    expect(tickets.has('1')).toBe(false);
  });

  it('refuses without a token (with resource metadata), a foreign origin, and an unknown session', async () => {
    const { source } = desk();
    const server = serverFor(serveToolSources([source]), { clients: HOST });
    const r = await server.http({ method: 'POST', headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(r.status).toBe(401);
    expect(r.headers?.['www-authenticate']).toContain('/.well-known/oauth-protected-resource');
    expect((await server.http({ method: 'POST', headers: { origin: 'https://evil.test', authorization: 'Bearer obo:token-of-a' }, body: {} })).status).toBe(403);
    expect((await server.http({ method: 'POST', headers: { authorization: 'Bearer obo:token-of-a', 'mcp-session-id': 'forged.sig' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(404);
    expect(server.protectedResourceMetadata()).toMatchObject({ resource: 'https://desk.example.test/mcp' });
  });

  it('fences tool output and refuses bad arguments before anything runs', async () => {
    const { source } = desk();
    const h = serveToolSources([source]);
    const out = await h.callTool(person('a'), 'get_ticket', { id: '1' }, {});
    expect(out.content[0]!.text.startsWith('<untrusted source="tool:get_ticket">')).toBe(true);
    const bad = await h.callTool(person('a'), 'add_note', { id: '1', text: 'x'.repeat(600) }, {});
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain('Invalid arguments');
  });
});

describe('only a person confirms: the client policy', () => {
  const OTHER_APP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('reads a client policy: problems, the allow-list, disabled entries, defaults and tiers', () => {
    expect(clientPolicyProblems(HOST)).toEqual([]);
    expect(clientPolicyProblems({ clientPolicy: 'all', clients: { 'not-an-id': {}, [OTHER_APP]: { name: '', enabled: 'yes', maxTier: 3, confirmMode: 'press', denyTools: ['bad name'], rate: { perMinute: 0 } } } })).toEqual([
      'clientPolicy must be open or allowlist', "clients.not-an-id: the key must be the client's application (client) id",
      `clients.${OTHER_APP}.name is required (at most 80 characters)`, `clients.${OTHER_APP}.enabled must be true or false`, `clients.${OTHER_APP}.maxTier must be 0, 1 or 2`,
      `clients.${OTHER_APP}.denyTools must be a list of names (a trailing * matches a prefix)`, `clients.${OTHER_APP}.confirmMode must be token or web`, `clients.${OTHER_APP}.rate.perMinute must be 1-10000`
    ]);
    // The hub's own settings shape reads the same here: domains, denyTools and rate included.
    expect(clientPolicyProblems({ clientPolicy: 'allowlist', clients: { [AGENT_APP]: { name: 'Helper agent', enabled: true, maxTier: 2, confirmMode: 'token', domains: ['knowledge', 'self-service'], denyTools: ['m365_*'], rate: { perMinute: 30 } } } })).toEqual([]);
    expect(viaOf(HOST, AGENT_APP.toUpperCase())).toEqual({ client: AGENT_APP, name: 'Helper agent', maxTier: 2, confirmMode: 'token' });
    expect(viaOf(HOST, OTHER_APP)).toBe('refused');
    expect(viaOf({ clientPolicy: 'open', clients: { [AGENT_APP]: { name: 'Helper agent', enabled: false } } }, AGENT_APP)).toBe('refused');
    expect(viaOf(undefined, undefined)).toEqual({ client: null, name: null, maxTier: 2, confirmMode: 'web' });
    expect(viaOf({ clientPolicy: 'open', clients: {}, confirmMode: 'token' }, OTHER_APP)).toMatchObject({ client: OTHER_APP, confirmMode: 'token' });
    const { source } = desk();
    expect(source.tools.map(t => [t.name, tierOf(t)])).toEqual([['get_ticket', 0], ['add_note', 1], ['close_ticket', 2], ['delete_ticket', 2]]);
    expect(receiptIdOf(`rc_abcdefgh12.1893456000.${'x'.repeat(43)}`)).toBe('rc_abcdefgh12');
    expect(receiptIdOf('rc_abcdefgh12')).toBe('rc_abcdefgh12');
    expect(receiptIdOf('confirm me')).toBeNull();
  });

  it('refuses an unlisted client, and a client capped at changes never sees or runs a consequential tool', async () => {
    const { source, tickets } = desk();
    const server = serverFor(serveToolSources([source]), { clients: { clientPolicy: 'allowlist', clients: { [AGENT_APP]: { name: 'Helper agent', enabled: true, maxTier: 1, confirmMode: 'token' } } } });
    const other = await server.http({ method: 'POST', headers: { authorization: 'Bearer obo:token-of-alice', 'x-client': OTHER_APP }, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } });
    expect(other).toMatchObject({ status: 403, body: { error: 'client_not_allowed' } });
    expect((await remoteFor(server).list(person('alice'))).map(t => t.name)).toEqual(['get_ticket', 'add_note']);
    const capped = await serveToolSources([source]).callTool(person('alice'), 'close_ticket', { id: '1' }, { via: { client: AGENT_APP, name: 'Helper agent', maxTier: 1, confirmMode: 'token' } });
    expect(capped).toMatchObject({ isError: true, structuredContent: { refused: { code: 'not_permitted' } } });
    expect(tickets.get('1')!.status).toBe('Open');
    // denyTools hides tools from that client (exact names, or a prefix with *), and calling one is "unknown".
    const deny = serverFor(serveToolSources([source]), { clients: { clientPolicy: 'allowlist', clients: { [AGENT_APP]: { name: 'Helper agent', enabled: true, confirmMode: 'token', denyTools: ['add_*', 'get_ticket'] } } } });
    expect((await remoteFor(deny).list(person('alice'))).map(t => t.name)).toEqual(['close_ticket', 'delete_ticket']);
    const via = viaOf({ clientPolicy: 'open', clients: { [AGENT_APP]: { name: 'Helper agent', enabled: true, denyTools: ['get_ticket'] } } }, AGENT_APP);
    expect((await serveToolSources([source]).callTool(person('alice'), 'get_ticket', { id: '1' }, { via: via as Exclude<typeof via, 'refused'> })).content[0]!.text).toBe('Unknown tool get_ticket.');
  });

  it('a client that confirms in the app gets no consequential tool when the app keeps no approvals', async () => {
    const { source, tickets } = desk();
    const h = serveToolSources([source]);
    expect((await h.listTools(person('alice'))).map(t => t.name)).toEqual(['get_ticket', 'add_note']);
    expect((await h.callTool(person('alice'), 'close_ticket', { id: '1' }, {})).structuredContent).toMatchObject({ refused: { code: 'not_permitted' } });
    expect(tickets.get('1')!.status).toBe('Open');
  });

  it('the person approves in the app: the client gets the link, its token counts only after their press, and once', async () => {
    const { source, tickets } = desk();
    const approvals = approvalStore(memoryStore<PendingConfirmation>());
    const audit: AuditEntry[] = [];
    const server = serverFor(serveToolSources([source], { approvals, approveUrl: id => `https://desk.example.test/approve/${id}`, audit: { write: async e => { audit.push(e); } } }),
      { clients: { clientPolicy: 'open', clients: {} } });
    const remote = remoteFor(server);
    const alice = person('alice');
    const p = await remote.prepare('close_ticket', { id: '1' }, { caller: alice });
    expect(p).toMatchObject({ needs: 'confirm', card: { summary: 'Close ticket 1' }, openUrl: expect.stringMatching(/^https:\/\/desk\.example\.test\/approve\/rc_/) });
    const receipt = (p as { receipt: string }).receipt;
    const id = receiptIdOf(receipt)!;

    // Before the press: refused, nothing ran, and the receipt is still good.
    expect(await remote.call('close_ticket', { id: '1' }, { caller: alice, receipt })).toMatchObject({ ok: false, refused: { code: 'confirm_by_person' } });
    expect(tickets.get('1')!.status).toBe('Open');

    // Only that person sees and decides it; a retried press is fine.
    expect(await approvals.show(id, 'user:mallory')).toBeNull();
    expect(await approvals.decide(id, 'user:mallory', { approve: true })).toBe(false);
    expect(await approvals.show(receipt, 'user:alice')).toMatchObject({ summary: 'Close ticket 1', client: AGENT_APP, state: 'pending' });
    expect(await approvals.decide(id, 'user:alice', { approve: true })).toBe(true);
    expect(await approvals.decide(id, 'user:alice', { approve: true })).toBe(true);

    expect(await remote.call('close_ticket', { id: '1' }, { caller: alice, receipt })).toMatchObject({ ok: true, acted: true });
    expect(tickets.get('1')!.status).toBe('Closed');
    expect(await remote.call('close_ticket', { id: '1' }, { caller: alice, receipt })).toMatchObject({ ok: false, refused: { code: 'receipt_invalid' } });
    expect(audit).toEqual([expect.objectContaining({ who: 'user:alice', via: `app:${AGENT_APP}`, op: 'mcp.confirmed', target: 'close_ticket', rule: 'approved-in-app' })]);
  });

  it('a declined confirmation never runs; a typed one is approved with the words, and the run carries them', async () => {
    const { source, tickets } = desk();
    const approvals = approvalStore(memoryStore<PendingConfirmation>());
    const h = serveToolSources([source], { approvals });
    const alice = person('alice');

    const close = await h.callTool(alice, 'close_ticket', { id: '1' }, {});
    const closeToken = String(close.structuredContent!.confirmationToken);
    expect(close.structuredContent).not.toHaveProperty('approveUrl');                 // no page configured
    expect(await approvals.decide(closeToken, 'user:alice', { approve: false })).toBe(true);
    expect(await approvals.decide(closeToken, 'user:alice', { approve: true })).toBe(false);
    expect((await h.callTool(alice, 'close_ticket', { id: '1', confirmationToken: closeToken }, {})).structuredContent).toMatchObject({ refused: { code: 'confirm_by_person' } });
    expect(tickets.get('1')!.status).toBe('Open');

    const del = await h.callTool(alice, 'delete_ticket', { id: '1' }, {});
    expect(del.structuredContent).toMatchObject({ status: 'confirmation_required', phrase: 'delete 1' });
    const token = String(del.structuredContent!.confirmationToken);
    expect(await approvals.decide(token, 'user:alice', { approve: true, typed: 'delete' })).toBe(false);
    expect(await approvals.decide(token, 'user:alice', { approve: true, typed: ' Delete 1 ' })).toBe(true);
    expect((await h.callTool(alice, 'delete_ticket', { id: '1', confirmationToken: token, confirmationPhrase: 'other words' }, {})).isError).toBeFalsy();
    expect(tickets.has('1')).toBe(false);

    // No person, no approval: an agent's own call is refused before any card.
    expect((await h.callTool({ ...alice, person: null }, 'close_ticket', { id: '2' }, {})).structuredContent).toMatchObject({ refused: { code: 'confirm_by_person' } });
  });

  it('speaks to a server shaped like the hub today: no risk metadata, an approval link, no typed-words argument', async () => {
    const calls: Record<string, unknown>[] = [];
    const hubTool: McpTool = {
      name: 'record_close', title: 'Close a record', description: 'Close a record.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' }, confirmationToken: { type: 'string', maxLength: 512 } } },
      annotations: { title: 'Close a record', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    };
    const token = `rc_hubhubhub1.1893456000.${'h'.repeat(43)}`;
    const handlers: McpHandlers = {
      async listTools() { return [hubTool]; },
      async callTool(_c, _name, args) {
        calls.push(args);
        if (!args.confirmationToken) {
          return textResult('CONFIRMATION REQUIRED: Close a record', { status: 'confirmation_required', confirmationId: 'rc_hubhubhub1', expiresAt: '2030-01-01T00:00:00.000Z',
            summary: 'Close record R-1', confirmationToken: token, phrase: 'R-1', approveUrl: 'https://hub.example.test/assist?confirm=rc_hubhubhub1' });
        }
        // The hub's refusal before the person's approval is text only (no structured code).
        return textResult('Not done: that confirmation hasn’t been approved in the app yet (or was already used, expired, or is for different details).', undefined, true);
      }
    };
    const remote = remoteFor(serverFor(handlers));
    const alice = person('alice');
    expect((await remote.list(alice))[0]).toMatchObject({ name: 'record_close', risk: 'destructive' });     // no _meta: counted destructive
    expect(await remote.prepare('record_close', { id: 'R-1' }, { caller: alice })).toMatchObject({
      needs: 'typed', phrase: 'R-1', receipt: token, openUrl: 'https://hub.example.test/assist?confirm=rc_hubhubhub1' });
    const r = await remote.call('record_close', { id: 'R-1' }, { caller: alice, receipt: token, typed: 'R-1' });
    expect(calls.at(-1)).toEqual({ id: 'R-1', confirmationToken: token });                               // the words aren't sent
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/hasn’t been approved in the app yet/) });
  });
});
