// The MCP wire shapes the kit speaks (Streamable HTTP, JSON-RPC 2.0, protocol 2025-06-18), and the mapping between a
// tool's risk class and MCP's tool annotations. A kit server also states the class itself in `_meta.risk`, so a kit
// client never has to guess it from the hints; a tool with neither counts as destructive.
import { confirmFor, isExternalRisk, riskOf, RISKS, type ConfirmLevel, type Risk, type ToolSpec } from '@bbmumford/bot-contracts';
import type { JsonSchema } from '@bbmumford/core';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26'];
export const CONFIRMATION_ARG = 'confirmationToken';
/** For typed confirmation over MCP: the words the person typed. */
export const PHRASE_ARG = 'confirmationPhrase';
export const CONSEQUENTIAL_NOTE = ' [Consequential: the first call returns a confirmation card for the person to approve; nothing happens until they do.]';

export interface McpTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  _meta?: Record<string, unknown>;
}
export interface McpContent { type: 'text'; text: string }
export interface McpCallResult { content: McpContent[]; structuredContent?: Record<string, unknown>; isError?: boolean }

export interface JsonRpcRequest { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }
export interface JsonRpcResponse { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } }
export const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

/** The confirmation a first call to a consequential tool answers with (the hub's MCP uses the same shape). */
export interface ConfirmationRequired {
  status: 'confirmation_required';
  confirmationId: string;
  expiresAt: string;
  summary: string;
  lines?: string[];
  confirmationToken?: string;
  phrase?: string;
  approveUrl?: string;
}

/** A tool spec as an MCP tool: a tool that confirms takes the confirmation argument and says so. */
export function toMcpTool(spec: ToolSpec): McpTool {
  const confirm = spec.risk === 'read' ? 'none' : confirmFor(riskOf(spec.risk), spec.confirm);
  const confirms = confirm !== 'none';
  const props: Record<string, JsonSchema> = { ...(spec.input.properties ?? {}) };
  if (confirms) {
    props[CONFIRMATION_ARG] = { type: 'string', maxLength: 512, description: 'Only after the person explicitly approved the confirmation card returned by the first call. Never invent one.' };
    if (confirm === 'typed') props[PHRASE_ARG] = { type: 'string', maxLength: 200, description: 'The words the person typed to confirm, exactly as the card asked.' };
  }
  return {
    name: spec.name,
    title: spec.title,
    description: `${spec.description}${confirms ? CONSEQUENTIAL_NOTE : ''}`,
    inputSchema: confirms ? { ...spec.input, type: 'object', properties: props } : spec.input,
    annotations: { title: spec.title, readOnlyHint: spec.risk === 'read', destructiveHint: confirms, idempotentHint: spec.risk === 'read', openWorldHint: isExternalRisk(spec.risk) },
    _meta: { risk: spec.risk, confirm, ...(spec.risk === 'read' && spec.trustedOutput ? { trustedOutput: true } : {}) }
  };
}

/** The class an MCP tool states (`_meta.risk`), else read for a read-only hint, else destructive. */
export function riskFromMcp(t: McpTool): Risk {
  const declared = t._meta?.risk;
  if ((RISKS as readonly unknown[]).includes(declared)) return declared as Risk;
  return t.annotations?.readOnlyHint === true ? 'read' : 'destructive';
}

/** The confirmation an MCP tool takes, from its schema and `_meta.confirm`. */
export function confirmFromMcp(t: McpTool): ConfirmLevel {
  const declared = t._meta?.confirm;
  if (declared === 'none' || declared === 'confirm' || declared === 'typed') return declared;
  return t.inputSchema?.properties && CONFIRMATION_ARG in t.inputSchema.properties ? 'confirm' : 'none';
}

/** An MCP tool as a spec the agent's router reads (the confirmation arguments removed from its input). */
export function fromMcpTool(t: McpTool): ToolSpec {
  const { [CONFIRMATION_ARG]: _c, [PHRASE_ARG]: _p, ...props } = (t.inputSchema?.properties ?? {}) as Record<string, JsonSchema>;
  const risk = riskFromMcp(t);
  return {
    name: t.name, title: t.title ?? t.annotations?.title ?? t.name, description: t.description.replace(CONSEQUENTIAL_NOTE, ''),
    input: { ...t.inputSchema, ...(t.inputSchema?.properties ? { properties: props } : {}), ...(t.inputSchema?.required ? { required: t.inputSchema.required.filter(r => r !== CONFIRMATION_ARG && r !== PHRASE_ARG) } : {}) },
    risk, confirm: risk === 'read' ? 'none' : confirmFor(risk, confirmFromMcp(t)),
    // Only a read may say its result carries no one else's words (`_meta.trustedOutput`); unsaid, it may.
    ...(risk === 'read' && t._meta?.trustedOutput === true ? { trustedOutput: true } : {})
  };
}

/** The arguments without the confirmation arguments (what the tool runs with, and what the receipt covers). */
export function withoutConfirmation(args: Record<string, unknown>): { input: Record<string, unknown>; token: string | null; phrase: string | null } {
  const { [CONFIRMATION_ARG]: token, [PHRASE_ARG]: phrase, ...input } = args ?? {};
  return { input, token: typeof token === 'string' && token ? token : null, phrase: typeof phrase === 'string' ? phrase : null };
}

export const textResult = (text: string, structured?: Record<string, unknown>, isError = false): McpCallResult =>
  ({ content: [{ type: 'text', text }], ...(structured ? { structuredContent: structured } : {}), ...(isError ? { isError: true } : {}) });

/** Read a confirmation from a tool result (structured content first). */
export function confirmationOf(r: McpCallResult): ConfirmationRequired | null {
  const s = r.structuredContent;
  if (s && s.status === 'confirmation_required' && typeof s.confirmationId === 'string' && typeof s.expiresAt === 'string') return s as unknown as ConfirmationRequired;
  return null;
}
