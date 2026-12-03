import { describe, expect, it } from 'vitest';
import type { Caller, EntraObjectId, TenantId } from '@bbmumford/bot-contracts';
import { createHttpClient, memoryClaimStore, type FetchLike } from '@bbmumford/core';
import {
  createMcpServer, createReceipts, createToolSource, fromMcpTool, mcpToolSource, outcome, serveToolSources, toMcpTool, ToolRefusal,
  type McpServer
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

function serverFor(handlers: ReturnType<typeof serveToolSources>, sessions = true): McpServer {
  return createMcpServer({
    name: 'desk', version: '1.0.0', resource: 'https://desk.example.test/mcp', authorizationServers: ['https://login.example.test/t/v2.0'], allowedOrigins: [],
    ...(sessions ? { sessionKey: async () => new Uint8Array(32).fill(3) } : {}),
    async authenticate(h) {
      const m = /^Bearer obo:token-of-(.+)$/.exec(h.authorization ?? '');
      return m ? { ok: true, caller: person(m[1]!) } : { ok: false, status: 401, reason: 'no_token' };
    },
    handlers
  });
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
});

describe('server and client', () => {
  it('a round trip as the person: read, a confirmed write with read-back, and receipts that work once', async () => {
    const { tickets, source } = desk();
    const server = serverFor(serveToolSources([source]));
    const http = createHttpClient({ allowHosts: ['desk.example.test'], fetch: wire(server) });
    const remote = mcpToolSource({ key: 'desk-mcp', url: 'https://desk.example.test/mcp', scope: 'api://desk/mcp.access', http,
      clientInfo: { name: 'agent', version: '1' }, obo: { exchange: async (t, scope) => { expect(scope).toBe('api://desk/mcp.access'); return `obo:${t}`; } } });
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
    const server = serverFor(serveToolSources([source]));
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
