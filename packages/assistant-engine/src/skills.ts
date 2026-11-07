// Skills: read tools the model may call, and actions (writes) that only run inside a plan a person confirms.
import type {
  CardField, ConversationId, ConversationKind, JsonSchema, MailPort, NoticeService, PreparedStep, Principal, ProactiveSender, ReadResult, VerifyResult
} from '@bbmumford/bot-contracts';
import type { TokenProvider } from '@bbmumford/core';
import { notImplemented } from './internal.js';
import type { LlmProvider } from './model.js';

export interface ReadTool<Ctx = SkillContext> {
  /** "<skill>_<verb>" snake_case, <= 64 characters. */
  name: string;
  description: string;
  /** Validated before run; additionalProperties: false. */
  input: JsonSchema;
  /** Policy action name. */
  policy: string;
  run(ctx: Ctx, args: Record<string, unknown>): Promise<ReadResult>;
}

/** A write. Only reachable through a confirmed plan; never offered to the model as a callable tool. */
export interface SkillAction<R = unknown, Ctx = SkillContext> {
  /** e.g. "ticket.reply", "people.update_phone" */
  name: string;
  skill: string;
  summary: string;
  policy: string;
  fields: CardField[];
  destructive?: boolean;
  /** Key into Policy.approvals: a second person's OK, which mints the grant that runs the step. */
  approval?: string | null;
  /**
   * Who may press Confirm. Default 'proposer' (approved): only the person the plan was drafted for; anyone else is told
   * whose it is and the card is left alone. 'audience' (anyone in the conversation allowed the action, policy re-checked
   * as the presser) is an explicit per-action opt-in; a second person's OK belongs in `approval` instead.
   */
  confirmBy?: 'proposer' | 'audience';
  /** Fields sent only when changed from the drafted snapshot. */
  changedOnly?: string[];
  /** Read-only. */
  prepare(ctx: Ctx, input: Record<string, unknown>): Promise<PreparedStep>;
  precheck?(ctx: Ctx, args: Record<string, unknown>): Promise<string | null>;
  execute(ctx: Ctx, args: Record<string, unknown>): Promise<R>;
  /** Read-back, required: the engine never claims success it didn't read back. */
  verify(ctx: Ctx, args: Record<string, unknown>, result: R): Promise<VerifyResult>;
  done?(args: Record<string, unknown>, result: R): string;
  effects?(ctx: Ctx, args: Record<string, unknown>, result: R): Promise<void>;
}

export interface Skill<Ctx = SkillContext> {
  name: string;
  title: string;
  description: string;
  /** Model-facing usage notes; organisation-specific wording comes from the app's config. */
  guide: string;
  tools: ReadTool<Ctx>[];
  actions: SkillAction<unknown, Ctx>[];
  requires?: string[];
  feature?: string | null;
}

export interface AssistServices {
  notices?: NoticeService;
  proactive?: ProactiveSender;
  mail?: MailPort;
  memory?: { note(line: string): Promise<void> };
  llmJson?: LlmProvider['json'];
  link?(kind: string, id: string): string;
}

/** `domain` is whatever port the app gives its skills (a guarded service desk, a connector runtime, card lookups...). */
export interface SkillContext<D = unknown> {
  correlationId: string;
  principal: Principal;
  conversation: { id: ConversationId; kind: ConversationKind; serviceUrl: string };
  domain: D;
  services: AssistServices;
  /** Policy check; throws KitError not_permitted. */
  assert(action: string, record?: string): Promise<void>;
  /** Defence in depth inside execute: refuses unless this run carries a valid grant for exactly these arguments. */
  requireGrant(action: string, args: Record<string, unknown>): Promise<void>;
  now(): Date;
  timezone: string;
  images?: { mime: string; dataUrl: string }[];
  signal: AbortSignal;
}

/** Remote skills over the same contract: HTTP (any language) or MCP read tools. Writes stay SkillActions with grants. */
export function httpSkill(_o: { baseUrl: string; skill: string; tokens: TokenProvider; audience: string }): Promise<Skill> { return notImplemented('httpSkill'); }
export function mcpReadTools(_o: { url: string; tokens?: TokenProvider; allow: string[] }): Promise<ReadTool[]> { return notImplemented('mcpReadTools'); }
