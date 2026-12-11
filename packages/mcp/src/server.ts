// An MCP server over Streamable HTTP (JSON answers; no server-initiated stream): authentication by the app (a person's
// token for this server's scope, checked the one way), an origin guard for browser callers, protected-resource
// metadata (RFC 9728) so clients find the authorisation server, sessions bound to the person, and the tools of one or
// more tool sources served with the confirmation protocol: a consequential tool's first call returns the card and a
// receipt, and only a second call with that receipt, the same input and the same person runs it.
//
// ONLY A PERSON CONFIRMS (the hub's rule, the same here): the client holding a receipt is software (an AI assistant, a
// chat client), so its second call counts only when
//   - its person approved that confirmation in the app (`confirmMode: "web"`, the default): the first call answers with
//     an `approveUrl`, the app's page records the person's press in the approval store, and a second call before that
//     is refused with `confirm_by_person` (nothing ran, the receipt is still good); or
//   - the organisation marked the client a trusted host that collects the person's own press for exactly that call
//     (`confirmMode: "token"`); each such run is audited as confirmed through that host.
// A server with no approval store offers "web" clients no consequential tools at all (they could never be approved).
// The client policy is data (which client apps may call, how far, how they confirm), exactly the hub's MCP settings
// shape, so one file reads the same in the hub and in any kit server:
//   { "clientPolicy": "allowlist", "confirmMode": "web",
//     "clients": { "<client app id>": { "name": "…", "enabled": true, "maxTier": 2, "confirmMode": "token",
//                                       "denyTools": ["…"], "domains": ["…"], "rate": { "perMinute": 30 } } } }
// Tiers: 0 reads, 1 changes that take no confirmation, 2 consequential. A client entry only narrows. A kit server
// applies clientPolicy, enabled, maxTier, confirmMode and denyTools; domains (the hub's capability domains) and rate
// are the hub's and are checked for shape only. The policy-level confirmMode is the hub's deployment setting.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { confirmFor, isPrepared, riskOf, type Caller, type ToolSource, type ToolSpec } from '@bbmumford/bot-contracts';
import { DATA_NOT_INSTRUCTIONS, fenceToolResult, type AuditSink, type Telemetry } from '@bbmumford/core';
import {
  confirmationOf, MCP_PROTOCOL_VERSION, RPC, SUPPORTED_PROTOCOLS, textResult, toMcpTool, withoutConfirmation,
  type JsonRpcRequest, type JsonRpcResponse, type McpCallResult, type McpTool
} from './protocol.js';
import { cardText, receiptIdOf, type ApprovalStore } from './receipts.js';

/** How a person confirms a consequential call made through a client: in the app (`web`), or in a trusted host (`token`). */
export type ConfirmMode = 'token' | 'web';
export type Tier = 0 | 1 | 2;

export interface McpClientEntry {
  name: string;
  enabled: boolean;
  /** The highest tier the client may call (default 2). */
  maxTier?: Tier;
  /** This client's confirmation mode (default: the policy's). */
  confirmMode?: ConfirmMode;
  /** Tool names never offered to the client (exact, or a prefix ending in '*'). */
  denyTools?: string[];
  /** The hub's capability domains the client may use (the hub applies them; a kit server checks the shape only). */
  domains?: string[];
  /** Calls a person makes through this client per minute (the hub applies it; a kit server checks the shape only). */
  rate?: { perMinute?: number };
}

export interface McpClientPolicy {
  /** `open` (default): any client with a valid token (a listed one is narrowed); `allowlist`: only listed, enabled clients. */
  clientPolicy?: 'open' | 'allowlist';
  /** Keyed by the client's app id (the token's azp / appid). */
  clients: Record<string, McpClientEntry>;
  /** For clients without their own (default `web`). */
  confirmMode?: ConfirmMode;
}

/** What the server knows about the client a call came through. */
export interface McpVia { client: string | null; name: string | null; maxTier: Tier; confirmMode: ConfirmMode; denyTools?: string[] }

const VIA_DEFAULT: McpVia = { client: null, name: null, maxTier: 2, confirmMode: 'web' };
const CLIENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}\*?$/i;
const LIMITS = { clients: 50, name: 80, list: 50, perMinute: 10_000 } as const;
const denied = (name: string, patterns: readonly string[] | undefined): boolean =>
  !!patterns?.some(p => (p.endsWith('*') ? name.toLowerCase().startsWith(p.slice(0, -1).toLowerCase()) : name.toLowerCase() === p.toLowerCase()));

/** Problems with a client policy (empty = sound). */
export function clientPolicyProblems(p: unknown): string[] {
  const out: string[] = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['the client policy must be an object'];
  const v = p as Record<string, unknown>;
  if (v.clientPolicy !== undefined && v.clientPolicy !== 'open' && v.clientPolicy !== 'allowlist') out.push('clientPolicy must be open or allowlist');
  if (v.confirmMode !== undefined && v.confirmMode !== 'token' && v.confirmMode !== 'web') out.push('confirmMode must be token or web');
  if (!v.clients || typeof v.clients !== 'object' || Array.isArray(v.clients)) return [...out, 'clients must be an object of client id → settings'];
  const entries = Object.entries(v.clients as Record<string, unknown>);
  if (entries.length > LIMITS.clients) out.push(`at most ${LIMITS.clients} clients`);
  for (const [id, e] of entries) {
    const at = `clients.${id.slice(0, 40)}`;
    if (!CLIENT_ID.test(id)) { out.push(`${at}: the key must be the client's application (client) id`); continue; }
    if (!e || typeof e !== 'object' || Array.isArray(e)) { out.push(`${at} must be an object`); continue; }
    const c = e as Record<string, unknown>;
    if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > LIMITS.name) out.push(`${at}.name is required (at most ${LIMITS.name} characters)`);
    if (typeof c.enabled !== 'boolean') out.push(`${at}.enabled must be true or false`);
    if (c.maxTier !== undefined && c.maxTier !== 0 && c.maxTier !== 1 && c.maxTier !== 2) out.push(`${at}.maxTier must be 0, 1 or 2`);
    for (const k of ['domains', 'denyTools'] as const) {
      const list = c[k];
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length > LIMITS.list || list.some(x => typeof x !== 'string' || !NAME_PATTERN.test(x))) out.push(`${at}.${k} must be a list of names (a trailing * matches a prefix)`);
    }
    if (c.confirmMode !== undefined && c.confirmMode !== 'token' && c.confirmMode !== 'web') out.push(`${at}.confirmMode must be token or web`);
    if (c.rate !== undefined) {
      const per = (c.rate as { perMinute?: unknown } | null)?.perMinute;
      if (!c.rate || typeof c.rate !== 'object' || !(Number.isInteger(per) && (per as number) >= 1 && (per as number) <= LIMITS.perMinute)) out.push(`${at}.rate.perMinute must be 1-${LIMITS.perMinute}`);
    }
  }
  return out;
}

/** The client's place in the policy: refused (allowlist, unlisted or disabled), or how far it may go and how it confirms. */
export function viaOf(policy: McpClientPolicy | undefined, client: string | undefined): McpVia | 'refused' {
  const id = client ? client.toLowerCase() : null;
  const entry = id && policy ? Object.entries(policy.clients).find(([k]) => k.toLowerCase() === id)?.[1] ?? null : null;
  if (entry && !entry.enabled) return 'refused';
  if (policy?.clientPolicy === 'allowlist' && !entry) return 'refused';
  return { client: id, name: entry?.name ?? null, maxTier: entry?.maxTier ?? 2, confirmMode: entry?.confirmMode ?? policy?.confirmMode ?? VIA_DEFAULT.confirmMode,
    ...(entry?.denyTools ? { denyTools: entry.denyTools } : {}) };
}

/** A tool's tier: 0 a read, 1 a change that takes no confirmation, 2 consequential (it confirms first). */
export const tierOf = (spec: Pick<ToolSpec, 'risk' | 'confirm'>): Tier => {
  const risk = riskOf(spec.risk);
  if (risk === 'read') return 0;
  return confirmFor(risk, spec.confirm) === 'none' ? 1 : 2;
};

export interface McpHandlers {
  listTools(caller: Caller, via?: McpVia): Promise<McpTool[]>;
  callTool(caller: Caller, name: string, args: Record<string, unknown>, meta: { idempotencyKey?: string; via?: McpVia }): Promise<McpCallResult>;
}

/** `client`: the calling app's id (the token's azp / appid), for the client policy. */
export type Authenticated = { ok: true; caller: Caller; client?: string } | { ok: false; status: 401 | 403; reason: string };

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
  /** Which client apps may call and how they confirm (data). Absent: any client, confirming in the app. */
  clients?: McpClientPolicy;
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
      const via = viaOf(o.clients, auth.client);
      if (via === 'refused') {
        o.telemetry?.event('channel.activity', { channel: 'mcp', outcome: 'refused', reason: 'client_not_allowed' });
        return { status: 403, body: { error: 'client_not_allowed' } };
      }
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
                via.confirmMode === 'web'
                  ? 'Consequential tools first return a CONFIRMATION card with a link: the person approves it there, in the app; only after that call again with confirmationToken. Never invent or reuse a token.'
                  : 'Consequential tools first return a CONFIRMATION card: show it to the person and only call again with confirmationToken after they explicitly approve. Never invent or reuse a token.'].filter(Boolean).join('\n')
            };
            return { status: 200, headers: o.sessionKey ? { 'mcp-session-id': await sid(who(caller)) } : {}, body: reply(msg.id, result) };
          }
          case 'notifications/initialized':
          case 'notifications/cancelled':
            return { status: 202 };
          case 'ping':
            return { status: 200, body: reply(msg.id, {}) };
          case 'tools/list':
            return { status: 200, body: reply(msg.id, { tools: await o.handlers.listTools(caller, via) }) };
          case 'tools/call': {
            const name = String(msg.params?.name ?? '');
            const args = (msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}) as Record<string, unknown>;
            const meta = (msg.params?._meta ?? {}) as Record<string, unknown>;
            const r = await o.handlers.callTool(caller, name, args, { via, ...(typeof meta.idempotencyKey === 'string' ? { idempotencyKey: meta.idempotencyKey } : {}) });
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

export interface ServeOptions {
  /** Fence tool output as untrusted content (default true). */
  fence?: boolean;
  /** Confirmations handed to `web` clients, for their person to approve in the app. Without it, `web` clients get no consequential tools. */
  approvals?: ApprovalStore;
  /** The app's approval page for one confirmation (shown to the person by the client). */
  approveUrl?: (confirmationId: string) => string;
  /** Each run a client's receipt allowed: who, through which client, approved where. */
  audit?: AuditSink;
  telemetry?: Telemetry;
}

const NOT_APPROVED = 'Not done: that confirmation hasn’t been approved in the app yet (or was already used, expired, or is for different details).';
const OVER_TIER = 'Not done: this assistant may not make that kind of change. Do it in the app instead.';
const personOf = (c: Caller): string | null => (c.person ? `user:${String(c.person.oid).toLowerCase()}` : null);

/**
 * Serve tool sources over MCP: each source's tools for this caller (names must be unique across the sources), reads
 * run at once, consequential writes follow the confirmation protocol, and a client's receipt counts only as its client
 * policy says (approved by the person in the app, or pressed in a trusted host). Tool output is fenced as untrusted.
 */
export function serveToolSources(sources: ToolSource[], o: ServeOptions = {}): McpHandlers {
  // The highest tier this client may reach: its cap, and never consequential when its person could not approve it.
  const capOf = (via: McpVia): Tier => (via.confirmMode === 'web' && !o.approvals ? (Math.min(via.maxTier, 1) as Tier) : via.maxTier);
  async function find(caller: Caller, name: string) {
    for (const s of sources) {
      const spec = (await s.list(caller)).find(t => t.name === name);
      if (spec) return { s, spec };
    }
    return null;
  }
  const show = (name: string, v: unknown) => (o.fence === false ? (typeof v === 'string' ? v : JSON.stringify(v ?? null)) : fenceToolResult(name, v));
  const confirmed = async (caller: Caller, via: McpVia, name: string, rule: 'trusted-host' | 'approved-in-app') => {
    o.telemetry?.event('engine.receipt', { channel: 'mcp', tool: name, client: via.client, via: rule === 'trusted-host' ? 'host' : 'app' });
    await o.audit?.write({ correlationId: caller.correlationId, who: personOf(caller) ?? caller.agent, ...(via.client ? { via: `app:${via.client}` } : {}), roles: caller.roles,
      op: 'mcp.confirmed', target: name, decision: 'allow', rule, ...(via.name ? { detail: via.name } : {}) }).catch(() => undefined);
  };
  return {
    async listTools(caller, via = VIA_DEFAULT) {
      const cap = capOf(via);
      const out: McpTool[] = [];
      const seen = new Set<string>();
      for (const s of sources) for (const spec of await s.list(caller)) {
        if (!seen.has(spec.name) && tierOf(spec) <= cap && !denied(spec.name, via.denyTools)) { seen.add(spec.name); out.push(toMcpTool(spec)); }
      }
      return out;
    },
    async callTool(caller, name, args, meta) {
      const via = meta.via ?? VIA_DEFAULT;
      const hit = await find(caller, name);
      if (!hit || denied(name, via.denyTools)) return textResult(`Unknown tool ${name}.`, undefined, true);   // never reveal tools the caller can't see
      if (tierOf(hit.spec) > capOf(via)) return textResult(OVER_TIER, { refused: { code: 'not_permitted', reason: OVER_TIER.replace(/^Not done: /, '') } }, true);
      const { input, token, phrase } = withoutConfirmation(args);
      const consequential = tierOf(hit.spec) === 2;
      const web = consequential && via.confirmMode === 'web';
      const person = personOf(caller);
      if (consequential && !token) {
        if (web && !person) return textResult('Not done: only a person can confirm this.', { refused: { code: 'confirm_by_person', reason: 'Only a person can confirm this.' } }, true);
        const p = await hit.s.prepare(name, input, { caller });
        if (!isPrepared(p)) return textResult(`Not done: ${p.refused?.reason ?? p.error ?? 'refused'}.`, { refused: p.refused ?? null }, true);
        if (p.needs !== 'none') {
          const id = receiptIdOf(p.receipt) ?? p.receipt.split('.')[0]!;
          const approveUrl = web && o.approveUrl ? o.approveUrl(id) : undefined;
          if (web) {
            await o.approvals!.pend({ id, person: person!, tool: name, title: hit.spec.title, summary: p.card.summary, ...(p.card.lines ? { lines: p.card.lines } : {}),
              phrase: p.phrase ?? null, expiresAt: p.expiresAt, client: via.client });
          }
          return textResult(cardText({ title: hit.spec.title, summary: p.card.summary, ...(p.card.lines ? { lines: p.card.lines } : {}), expiresAt: p.expiresAt, toolName: name, ...(p.phrase ? { phrase: p.phrase } : {}), ...(approveUrl ? { openUrl: approveUrl } : {}) }),
            { status: 'confirmation_required', confirmationId: id, expiresAt: p.expiresAt, summary: p.card.summary, ...(p.card.lines ? { lines: p.card.lines } : {}),
              confirmationToken: p.receipt, ...(p.phrase ? { phrase: p.phrase } : {}), ...(approveUrl ? { approveUrl } : {}) });
        }
      }
      // The receipt counts only as the client policy says: the person's approval in the app, or a trusted host's press.
      let typed = phrase;
      if (consequential && token) {
        if (web) {
          const pend = person ? await o.approvals!.show(token, person) : null;
          if (!pend || pend.state !== 'approved') {
            const id = receiptIdOf(token);
            return textResult(NOT_APPROVED, { refused: { code: 'confirm_by_person', reason: NOT_APPROVED.replace(/^Not done: /, '') }, ...(id ? { confirmationId: id } : {}),
              ...(id && o.approveUrl ? { approveUrl: o.approveUrl(id) } : {}) }, true);
          }
          typed = pend.phrase ?? null;                                          // the words were checked on the approval page
        }
      }
      const r = await hit.s.call(name, input, { caller, ...(token ? { receipt: token } : {}), ...(typed !== null ? { typed } : {}), ...(meta.idempotencyKey ? { idempotencyKey: meta.idempotencyKey } : {}) });
      if (consequential && token && r.ok) await confirmed(caller, via, name, web ? 'approved-in-app' : 'trusted-host');
      if (!r.ok) return textResult(`Not done: ${r.refused?.reason ?? r.error ?? 'it failed'}.`, { refused: r.refused ?? null, retryable: !!r.retryable }, true);
      let verified: { ok: boolean; evidence: string } | null = null;
      if (hit.spec.risk !== 'read' && hit.s.verify) verified = await hit.s.verify(name, input, r.output, { caller });
      const structured = { output: r.output ?? null, ...(r.acted !== undefined ? { acted: r.acted } : {}), ...(r.handle ? { handle: r.handle } : {}), ...(verified ? { verified } : {}) };
      const note = verified && !verified.ok ? `\nNOT CONFIRMED by reading back: ${verified.evidence}` : '';
      return textResult(`${show(name, r.output ?? null)}${note}`, structured);
    }
  };
}
