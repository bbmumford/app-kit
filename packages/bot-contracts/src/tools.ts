// Tools and where they come from. Every tool source - an app's MCP server called on behalf of the person, a tool pack
// run inside the agent, or a local action - looks the same to the engine: list, call (reads, and writes that carry a
// receipt), prepare (writes: the card and a receipt), and an optional read-back. The owning app decides every call.
import type { CardModel } from './cards.js';
import type { PersonRef } from './ids.js';
import type { JsonSchema } from './errors.js';
import type { StepCard } from './plans.js';
import type { Autonomy, ConfirmLevel, Risk } from './risk.js';
import type { ChannelKind } from './turn.js';

/** Who is calling a tool: the person (by Entra object id) through the agent, from a channel. */
export interface Caller {
  /** Null for no-person work (a schedule running the agent's own fixed-grant tools). */
  person: PersonRef | null;
  /** `agent:<key>`: named as the client in each app's audit. */
  agent: string;
  /** The person's token for the agent's own registration (for on-behalf-of). Never stored or logged. */
  assertion?: () => Promise<string | null>;
  /** The person's roles in the agent's own policy (from directory groups); the apps decide by their own rules. */
  roles: string[];
  groups: string[];
  channel: ChannelKind;
  conversationId: string;
  correlationId: string;
}

export interface ToolSpec {
  /** The source's own tool name (an MCP tool name, a pack's tool id). snake_case, at most 64 characters. */
  name: string;
  title: string;
  description: string;
  input: JsonSchema;
  /** Declared by the source; unknown counts as destructive. */
  risk: Risk;
  /** Declared by the source; never below the risk's floor. */
  confirm: ConfirmLevel;
  /** Rights from the agent's fixed grant set this tool needs (tool packs that run as the agent). */
  needs?: string[];
  /** Asked for in a shared chat, its plan card goes only to the person's own 1:1 chat with the agent (an
   *  acknowledgement in a team's alerts chat): the shared chat sees only the record it changes. */
  private?: boolean;
  /** Input paths never stored or logged (personal, secret). */
  redact?: string[];
  /** A read whose result carries no one else's words (the person's own notes, the app's own figures). Any other read may
   *  carry them, so after it a change that would run at once is proposed on a card instead, for the rest of the
   *  conversation. */
  trustedOutput?: boolean;
}

/** A tool as the agent offers it: its spec after the definition's allow-list, raises and autonomy. */
export interface ToolEntry extends ToolSpec {
  /** Unique in the agent: `<source>/<name>`. */
  id: string;
  /** The model-facing function name (unique; the source key is prefixed only when two sources share a name). */
  fn: string;
  source: string;
  autonomy: Autonomy;
}

/**
 * Why a call didn't run. `confirm_by_person`: the owning app holds the confirmation until the person approves it in
 * the app (only a person confirms, never a client or a model); nothing ran and the receipt is still good.
 */
export type RefusalCode =
  | 'unknown' | 'disabled' | 'no_connection' | 'invalid' | 'code_from_chat' | 'denied' | 'confirm_required'
  | 'receipt_invalid' | 'typed_mismatch' | 'over_budget' | 'step_up_required' | 'consent_required' | 'not_permitted'
  | 'confirm_by_person';

/** A write's first call: what it needs before it runs. */
export type Prepared =
  | { needs: 'none' }
  /** `openUrl`: the owning app wants the approval in its own page (the receipt is then its confirmation id). */
  | { needs: 'confirm' | 'typed'; receipt: string; card: StepCard; phrase?: string; expiresAt: string; openUrl?: string };

export interface ToolResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  retryable?: boolean;
  /** Background work's handle; it finishes later. */
  handle?: string;
  /** Whether anything changed (false: an idempotent replay, or a state that was already so). */
  acted?: boolean;
  refused?: { code: RefusalCode; reason: string; retryAfterSec?: number; claims?: string };
  /** The call needs a confirmation first: show the card, then call again with the receipt. */
  confirm?: Prepared;
  /** A read's card for the person (a status table, a trace); the model reads `output`, not the card. */
  card?: CardModel;
}

export interface VerifyResult { ok: boolean; evidence: string }

export interface CallOptions {
  caller: Caller;
  /** The caller's idempotency key (a plan step's attempt lock). */
  idempotencyKey?: string;
  /** The owning app's receipt from prepare. */
  receipt?: string;
  /** For typed confirmation: the words the person typed. */
  typed?: string;
  signal?: AbortSignal;
}

export interface ToolSource {
  readonly key: string;
  readonly kind: 'mcp-server' | 'tool-pack' | 'local';
  /** The tools this caller may see from this source (the source may cut by the person's rights). */
  list(caller: Caller): Promise<ToolSpec[]>;
  /** Run a tool: a read, or a write that presents its receipt. */
  call(name: string, input: Record<string, unknown>, o: CallOptions): Promise<ToolResult>;
  /** A write's preparation: read-only; the card and a receipt, or a refusal. */
  prepare(name: string, input: Record<string, unknown>, o: CallOptions): Promise<Prepared | ToolResult>;
  /** Read back after a write: the engine never claims success it didn't read back. Null = this tool has no read-back. */
  verify?(name: string, input: Record<string, unknown>, output: unknown, o: CallOptions): Promise<VerifyResult | null>;
  /** The record a call acts on (`<type>:<id>`), for supersede. */
  target?(name: string, input: Record<string, unknown>): string | null;
}

export const isPrepared = (r: Prepared | ToolResult): r is Prepared => 'needs' in r;

/** Tool names models accept: letters, digits, `_` and `-`, at most 64. */
export const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
