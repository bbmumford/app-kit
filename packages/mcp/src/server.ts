// An MCP server over Streamable HTTP (JSON answers; no server-initiated stream): authentication by the app (a person's
// token for this server's scope, checked the one way), an origin guard for browser callers, protected-resource
// metadata (RFC 9728) so clients find the authorisation server, sessions bound to the person, and the tools of one or
// more tool sources served with the confirmation protocol: a consequential tool's first call returns the card and a
// receipt, and only a second call with that receipt, the same input and the same person runs it.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isPrepared, type Caller, type ToolSource } from '@bbmumford/bot-contracts';
import { DATA_NOT_INSTRUCTIONS, fenceToolResult, type Telemetry } from '@bbmumford/core';
import {
  confirmationOf, MCP_PROTOCOL_VERSION, RPC, SUPPORTED_PROTOCOLS, textResult, toMcpTool, withoutConfirmation,
  type JsonRpcRequest, type JsonRpcResponse, type McpCallResult, type McpTool
} from './protocol.js';
import { cardText } from './receipts.js';

export interface McpHandlers {
  listTools(caller: Caller): Promise<McpTool[]>;
  callTool(caller: Caller, name: string, args: Record<string, unknown>, meta: { idempotencyKey?: string }): Promise<McpCallResult>;
}

export type Authenticated = { ok: true; caller: Caller } | { ok: false; status: 401 | 403; reason: string };

export interface McpServerOptions {
  name: string;
  version: string;
  /** The resource URI clients ask tokens for, and the authorisation servers (RFC 9728 metadata). */
  resource: string;
  authorizationServers: string[];
  scopesSupported?: string[];
  /** Origins allowed to call from a browser; empty = none (a request with an Origin header is refused). */
  allowedOrigins: string[];
  /** Check the bearer token and build the caller (the delegated-token check from @bbmumford/core). */
  authenticate(headers: Record<string, string | undefined>): Promise<Authenticated>;
  handlers: McpHandlers;
  /** Signs session ids, binding each to its person. Omit for sessionless operation. */
  sessionKey?: () => Promise<Uint8Array>;
  instructions?: string;
  telemetry?: Telemetry;
}

export interface McpHttpRequest { method: string; headers: Record<string, string | undefined>; body: unknown }
export interface McpHttpResponse { status: number; headers?: Record<string, string>; body?: unknown }

export interface McpServer {
  http(req: McpHttpRequest): Promise<McpHttpResponse>;
  protectedResourceMetadata(): Record<string, unknown>;
}

const header = (h: Record<string, string | undefined>, name: string): string | undefined => {
  const k = Object.keys(h).find(x => x.toLowerCase() === name);
  return k ? h[k] : undefined;
};

export function createMcpServer(o: McpServerOptions): McpServer {
  const metadataUrl = `${o.resource.replace(/\/$/, '')}/.well-known/oauth-protected-resource`;
  const sid = async (who: string): Promise<string> => {
    const r = randomBytes(12).toString('base64url');
    const sig = createHmac('sha256', await o.sessionKey!()).update(`${r}|${who}`).digest('base64url').slice(0, 32);
    return `${r}.${sig}`;
  };
  const sidOk = async (id: string, who: string): Promise<boolean> => {
    const [r, sig] = id.split('.');
    if (!r || !sig) return false;
    const want = Buffer.from(createHmac('sha256', await o.sessionKey!()).update(`${r}|${who}`).digest('base64url').slice(0, 32));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  };
  const who = (c: Caller) => (c.person ? String(c.person.oid).toLowerCase() : c.agent);
  const reply = (id: JsonRpcRequest['id'], result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id: id ?? null, result });
  const fail = (id: JsonRpcRequest['id'], code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  return {
    protectedResourceMetadata: () => ({
      resource: o.resource, authorization_servers: o.authorizationServers, bearer_methods_supported: ['header'],
      ...(o.scopesSupported ? { scopes_supported: o.scopesSupported } : {})
    }),
    async http(req): Promise<McpHttpResponse> {
      const origin = header(req.headers, 'origin');
      if (origin && !o.allowedOrigins.includes(origin)) return { status: 403, body: { error: 'origin not allowed' } };
      const method = req.method.toUpperCase();
      if (method === 'GET') return { status: 405, headers: { allow: 'POST, DELETE' } };
      const auth = await o.authenticate(req.headers);
      if (!auth.ok) {
        o.telemetry?.event('channel.activity', { channel: 'mcp', outcome: 'refused', reason: auth.reason });
        return auth.status === 401
          ? { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${metadataUrl}"` }, body: { error: 'unauthorized' } }
          : { status: 403, body: { error: 'forbidden' } };
      }
      const caller = auth.caller;
      const session = header(req.headers, 'mcp-session-id');
      if (method === 'DELETE') return { status: 200 };
      if (method !== 'POST') return { status: 405, headers: { allow: 'POST, DELETE' } };
      const msg = req.body as JsonRpcRequest;
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return { status: 400, body: fail(null, RPC.invalidRequest, 'Invalid JSON-RPC request') };
      }
      if (o.sessionKey && msg.method !== 'initialize' && (!session || !(await sidOk(session, who(caller))))) {
        return { status: 404, body: fail(msg.id, RPC.invalidRequest, 'Session not found: initialize again') };
      }
      const isNotification = msg.id === undefined || msg.id === null;
      try {
        switch (msg.method) {
          case 'initialize': {
            const asked = String(msg.params?.protocolVersion ?? MCP_PROTOCOL_VERSION);
            const result = {
              protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : MCP_PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: o.name, version: o.version },
              instructions: [o.instructions ?? '', DATA_NOT_INSTRUCTIONS,
                'Consequential tools first return a CONFIRMATION card: show it to the person and only call again with confirmationToken after they explicitly approve. Never invent or reuse a token.'].filter(Boolean).join('\n')
            };
            return { status: 200, headers: o.sessionKey ? { 'mcp-session-id': await sid(who(caller)) } : {}, body: reply(msg.id, result) };
          }
          case 'notifications/initialized':
          case 'notifications/cancelled':
            return { status: 202 };
          case 'ping':
            return { status: 200, body: reply(msg.id, {}) };
          case 'tools/list':
            return { status: 200, body: reply(msg.id, { tools: await o.handlers.listTools(caller) }) };
          case 'tools/call': {
            const name = String(msg.params?.name ?? '');
            const args = (msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}) as Record<string, unknown>;
            const meta = (msg.params?._meta ?? {}) as Record<string, unknown>;
            const r = await o.handlers.callTool(caller, name, args, typeof meta.idempotencyKey === 'string' ? { idempotencyKey: meta.idempotencyKey } : {});
            o.telemetry?.event('engine.tool', { channel: 'mcp', name, ok: !r.isError, confirm: !!confirmationOf(r) });
            return { status: 200, body: reply(msg.id, r) };
          }
          default:
            return isNotification ? { status: 202 } : { status: 200, body: fail(msg.id, RPC.methodNotFound, `Method not found: ${msg.method}`) };
        }
      } catch (e) {
        o.telemetry?.exception(e, { where: 'mcp', method: msg.method });
        return { status: 200, body: fail(msg.id, RPC.internal, 'Internal error') };
      }
    }
  };
}

/**
 * Serve tool sources over MCP: each source's tools for this caller (names must be unique across the sources), reads
 * run at once, consequential writes follow the confirmation protocol. Tool output is fenced as untrusted content.
 */
export function serveToolSources(sources: ToolSource[], o: { fence?: boolean } = {}): McpHandlers {
  async function find(caller: Caller, name: string) {
    for (const s of sources) {
      const spec = (await s.list(caller)).find(t => t.name === name);
      if (spec) return { s, spec };
    }
    return null;
  }
  const show = (name: string, v: unknown) => (o.fence === false ? (typeof v === 'string' ? v : JSON.stringify(v ?? null)) : fenceToolResult(name, v));
  return {
    async listTools(caller) {
      const out: McpTool[] = [];
      const seen = new Set<string>();
      for (const s of sources) for (const spec of await s.list(caller)) if (!seen.has(spec.name)) { seen.add(spec.name); out.push(toMcpTool(spec)); }
      return out;
    },
    async callTool(caller, name, args, meta) {
      const hit = await find(caller, name);
      if (!hit) return textResult(`Unknown tool ${name}.`, undefined, true);          // never reveal tools the caller can't see
      const { input, token, phrase } = withoutConfirmation(args);
      const consequential = hit.spec.risk !== 'read' && hit.spec.confirm !== 'none';
      if (consequential && !token) {
        const p = await hit.s.prepare(name, input, { caller });
        if (!isPrepared(p)) return textResult(`Not done: ${p.refused?.reason ?? p.error ?? 'refused'}.`, { refused: p.refused ?? null }, true);
        if (p.needs !== 'none') {
          return textResult(cardText({ title: hit.spec.title, summary: p.card.summary, ...(p.card.lines ? { lines: p.card.lines } : {}), expiresAt: p.expiresAt, toolName: name, ...(p.phrase ? { phrase: p.phrase } : {}) }),
            { status: 'confirmation_required', confirmationId: p.receipt.split('.')[0], expiresAt: p.expiresAt, summary: p.card.summary, ...(p.card.lines ? { lines: p.card.lines } : {}),
              confirmationToken: p.receipt, ...(p.phrase ? { phrase: p.phrase } : {}) });
        }
      }
      const r = await hit.s.call(name, input, { caller, ...(token ? { receipt: token } : {}), ...(phrase !== null ? { typed: phrase } : {}), ...(meta.idempotencyKey ? { idempotencyKey: meta.idempotencyKey } : {}) });
      if (!r.ok) return textResult(`Not done: ${r.refused?.reason ?? r.error ?? 'it failed'}.`, { refused: r.refused ?? null, retryable: !!r.retryable }, true);
      let verified: { ok: boolean; evidence: string } | null = null;
      if (hit.spec.risk !== 'read' && hit.s.verify) verified = await hit.s.verify(name, input, r.output, { caller });
      const structured = { output: r.output ?? null, ...(r.acted !== undefined ? { acted: r.acted } : {}), ...(r.handle ? { handle: r.handle } : {}), ...(verified ? { verified } : {}) };
      const note = verified && !verified.ok ? `\nNOT CONFIRMED by reading back: ${verified.evidence}` : '';
      return textResult(`${show(name, r.output ?? null)}${note}`, structured);
    }
  };
}
