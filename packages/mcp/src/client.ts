// An MCP client with write support, and an app's MCP server as an agent's tool source called on behalf of the person.
//
// - Each person gets their own client (and session): the person's token for the agent's registration is exchanged
//   on-behalf-of for the server's scope on every call (the exchange is cached), so the server decides by that person's
//   rights and names them in its audit, with the agent as the client.
// - A consequential tool's first call answers with a confirmation (card, expiry, token or an approval page): that is
//   the write's `prepare`. The second call carries the token: that is the run. A server that holds it for the person's
//   approval in its own app answers `confirm_by_person`: nothing ran, and the same token works once they approve.
// - Tools the server lists are only offered when the agent's definition allows them (the router's job).
import type { Caller, Prepared, ToolResult, ToolSource, ToolSpec } from '@bbmumford/bot-contracts';
import { HttpError, isHttpError, TokenError, type HttpClient, type OnBehalfOf } from '@bbmumford/core';
import {
  CONFIRMATION_ARG, confirmationOf, fromMcpTool, MCP_PROTOCOL_VERSION, PHRASE_ARG, type JsonRpcResponse, type McpCallResult, type McpTool
} from './protocol.js';

export interface McpClient {
  listTools(): Promise<McpTool[]>;
  callTool(name: string, args: Record<string, unknown>, meta?: { idempotencyKey?: string }): Promise<McpCallResult>;
}

export interface McpClientOptions {
  url: string;
  /** The bearer token for this server (the person's on-behalf-of token, or the agent's own). */
  token: () => Promise<string>;
  http: HttpClient;
  clientInfo: { name: string; version: string };
  timeoutMs?: number;
}

/** Parse a JSON or event-stream body into the JSON-RPC response with this id. */
function rpcBody(body: unknown, id: number): JsonRpcResponse | null {
  if (body && typeof body === 'object' && (body as JsonRpcResponse).jsonrpc === '2.0') return body as JsonRpcResponse;
  if (typeof body === 'string') {
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      try { const m = JSON.parse(line.slice(5).trim()) as JsonRpcResponse; if (m.id === id) return m; } catch { /* next */ }
    }
  }
  return null;
}

export function createMcpClient(o: McpClientOptions): McpClient {
  let session: string | null = null;
  let initialised: Promise<void> | null = null;
  let seq = 0;

  async function rpc(method: string, params: Record<string, unknown>, notify = false): Promise<unknown> {
    const id = ++seq;
    const headers: Record<string, string> = { authorization: `Bearer ${await o.token()}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': MCP_PROTOCOL_VERSION };
    if (session) headers['mcp-session-id'] = session;
    const r = await o.http.send<unknown>({ method: 'POST', url: o.url, headers, body: notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params }, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
    if (r.headers['mcp-session-id']) session = r.headers['mcp-session-id'];
    if (notify) return null;
    if (r.status === 404 && session) { session = null; initialised = null; throw new HttpError({ status: 404, code: 'not_found', message: 'MCP session ended', retryable: true }); }
    if (r.status === 401 || r.status === 403) throw new HttpError({ status: r.status, code: r.status === 401 ? 'unauthorized' : 'forbidden', message: `HTTP ${r.status} from the MCP server`, retryable: false });
    if (r.status < 200 || r.status >= 300) throw new HttpError({ status: r.status, code: r.status >= 500 ? 'upstream_unavailable' : 'upstream_rejected', message: `HTTP ${r.status} from the MCP server`, retryable: r.status >= 500 || r.status === 429 });
    const m = rpcBody(r.body, id);
    if (!m) throw new HttpError({ status: r.status, code: 'upstream_rejected', message: 'The MCP server answered with something else', retryable: false });
    if (m.error) throw new HttpError({ status: 200, code: m.error.code === -32602 ? 'invalid_input' : 'upstream_rejected', message: `MCP error ${m.error.code}`, retryable: false }, m.error);
    return m.result;
  }
  async function init(): Promise<void> {
    if (!initialised) {
      initialised = (async () => {
        await rpc('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: o.clientInfo });
        await rpc('notifications/initialized', {}, true);
      })().catch(e => { initialised = null; throw e; });
    }
    return initialised;
  }
  async function withSession<T>(f: () => Promise<T>): Promise<T> {
    await init();
    try { return await f(); }
    catch (e) {
      if (isHttpError(e) && e.status === 404 && e.message === 'MCP session ended') { await init(); return f(); }
      throw e;
    }
  }
  return {
    listTools: () => withSession(async () => {
      const out: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const r = await rpc('tools/list', cursor ? { cursor } : {}) as { tools?: McpTool[]; nextCursor?: string };
        out.push(...(r.tools ?? []));
        if (!r.nextCursor) break;
        cursor = r.nextCursor;
      }
      return out;
    }),
    callTool: (name, args, meta) => withSession(async () =>
      await rpc('tools/call', { name, arguments: args, ...(meta?.idempotencyKey ? { _meta: { idempotencyKey: meta.idempotencyKey } } : {}) }) as McpCallResult)
  };
}

export interface McpToolSourceOptions {
  /** The connection key. */
  key: string;
  url: string;
  /** The server's scope, e.g. `api://<server>/mcp.access`. */
  scope: string;
  obo: OnBehalfOf;
  http: HttpClient;
  clientInfo: { name: string; version: string };
  /** How long a person's tool list is reused (default 5 minutes). */
  listCacheMs?: number;
  /** Clients kept (one per person; default 200). */
  maxClients?: number;
  now?: () => number;
}

const resultText = (r: McpCallResult): string => (r.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');

function toResult(r: McpCallResult): ToolResult {
  if (r.isError) {
    const refused = r.structuredContent?.refused as ToolResult['refused'] | undefined;
    return { ok: false, ...(refused ? { refused } : { error: resultText(r).replace(/^Not done:\s*/, '').slice(0, 500) || 'it failed' }), retryable: !!r.structuredContent?.retryable };
  }
  const s = r.structuredContent;
  const output = s && 'output' in s ? s.output : s ?? resultText(r);
  return { ok: true, output, ...(typeof s?.acted === 'boolean' ? { acted: s.acted } : {}), ...(typeof s?.handle === 'string' ? { handle: s.handle } : {}) };
}

/** Errors on the way to the server become refusals the engine can show (step-up, consent) or failures. */
function transportError(e: unknown): ToolResult {
  if (e instanceof TokenError) {
    if (e.code === 'interaction_required') return { ok: false, refused: { code: 'step_up_required', reason: 'This needs you to confirm who you are first.', ...(e.claims ? { claims: e.claims } : {}) } };
    if (e.code === 'consent_required') return { ok: false, refused: { code: 'consent_required', reason: "I don't have permission to reach that app for you yet." } };
    return { ok: false, error: 'I could not get access to that app for you.', retryable: e.code === 'unavailable' };
  }
  if (isHttpError(e)) return { ok: false, error: e.code === 'forbidden' ? 'That app refused access.' : e.message, retryable: e.retryable };
  return { ok: false, error: 'That app could not be reached.', retryable: true };
}

/** An app's MCP server as a tool source, called on behalf of each person. */
export function mcpToolSource(o: McpToolSourceOptions): ToolSource {
  const now = o.now ?? Date.now;
  type Entry = { client: McpClient; assertion: () => Promise<string | null>; tools?: { at: number; list: McpTool[] } };
  const clients = new Map<string, Entry>();
  const max = o.maxClients ?? 200;
  function clientFor(caller: Caller): Entry {
    if (!caller.person || !caller.assertion) throw new TokenError('interaction_required', 'no person token in this channel');
    const k = String(caller.person.oid).toLowerCase();
    let c = clients.get(k);
    if (c) { c.assertion = caller.assertion; return c; }          // the person's newest token source, same session
    const entry: Entry = { assertion: caller.assertion, client: null as unknown as McpClient };
    entry.client = createMcpClient({ url: o.url, http: o.http, clientInfo: o.clientInfo, token: async () => {
      const t = await entry.assertion();
      if (!t) throw new TokenError('interaction_required', 'no person token in this channel');
      return o.obo.exchange(t, o.scope);
    } });
    if (clients.size >= max) clients.delete(clients.keys().next().value as string);
    clients.set(k, entry);
    c = entry;
    return c;
  }
  async function tools(caller: Caller): Promise<McpTool[]> {
    const c = clientFor(caller);
    if (c.tools && now() - c.tools.at < (o.listCacheMs ?? 300_000)) return c.tools.list;
    const list = await c.client.listTools();
    c.tools = { at: now(), list };
    return list;
  }
  return {
    key: o.key,
    kind: 'mcp-server',
    async list(caller): Promise<ToolSpec[]> {
      try { return (await tools(caller)).map(fromMcpTool); } catch { return []; }
    },
    async prepare(name, input, c): Promise<Prepared | ToolResult> {
      try {
        // Preparing is read-only: a tool that takes no confirmation is never called here (its first call would run it).
        const t = (await tools(c.caller)).find(x => x.name === name);
        if (!t) return { ok: false, refused: { code: 'unknown', reason: `Unknown tool ${name}.` } };
        if (!(t.inputSchema?.properties && CONFIRMATION_ARG in t.inputSchema.properties)) return { needs: 'none' };
        const r = await clientFor(c.caller).client.callTool(name, input, c.idempotencyKey ? { idempotencyKey: c.idempotencyKey } : {});
        const conf = confirmationOf(r);
        if (conf) {
          return { needs: conf.phrase ? 'typed' : 'confirm', receipt: conf.confirmationToken ?? conf.confirmationId, card: { summary: conf.summary, ...(conf.lines ? { lines: conf.lines } : {}) },
            expiresAt: conf.expiresAt, ...(conf.phrase ? { phrase: conf.phrase } : {}), ...(conf.approveUrl ? { openUrl: conf.approveUrl } : {}) };
        }
        const res = toResult(r);
        return res.ok ? { ok: false, refused: { code: 'denied', reason: `${name} didn't ask for a confirmation as its schema says it would.` } } : res;
      } catch (e) { return transportError(e); }
    },
    async call(name, input, c): Promise<ToolResult> {
      try {
        // The typed words go only to a server whose tool takes them (a kit server); others check them on their own page.
        const takesPhrase = !!c.typed && !!(await tools(c.caller)).find(x => x.name === name)?.inputSchema?.properties?.[PHRASE_ARG];
        const args = { ...input, ...(c.receipt ? { [CONFIRMATION_ARG]: c.receipt } : {}), ...(takesPhrase ? { [PHRASE_ARG]: c.typed } : {}) };
        const r = await clientFor(c.caller).client.callTool(name, args, c.idempotencyKey ? { idempotencyKey: c.idempotencyKey } : {});
        const conf = confirmationOf(r);
        if (conf) return { ok: false, refused: { code: 'confirm_required', reason: 'The app asked for a new confirmation.' }, confirm: { needs: 'confirm', receipt: conf.confirmationToken ?? conf.confirmationId, card: { summary: conf.summary }, expiresAt: conf.expiresAt } };
        return toResult(r);
      } catch (e) { return transportError(e); }
    }
  };
}
