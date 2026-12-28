// Agents as data: the `agent` and `agent-skill` definitions, the connections they use (tool sources and channels), the
// host profiles, and the signed bundle an agent loads them from. Personas, house rules, skills, tool allow-lists, risk
// raises, routes, autonomy, model choice and budgets are all here, never in an agent's code. The JSON Schemas below
// are what the kit validates a bundle against; they follow the hub's kinds of the same names.
import type { JsonSchema } from './errors.js';
import type { Autonomy, Risk } from './risk.js';
import type { ChannelKind } from './turn.js';

/** Who may use something: any match admits. `everyone`, `group:<object id>`, `role:<name>`, `user:<object id>`. */
export type Audience = string[];

export interface ToolSourceRef {
  /** A `connection` key of kind mcp-server or tool-pack (or `local` for the agent's own actions). */
  connection: string;
  /** Tool names or patterns (`ticket_*`, `*`) turned on. The agent never offers a tool this doesn't list. */
  allow: string[];
  /** Raise a tool's risk class (never lower): pattern → class. */
  raise?: Record<string, Risk>;
  audience?: Audience;
  enabled?: boolean;
}

export interface ChannelBinding {
  /** A connection key (teams-bot, mailbox) or a built-in channel (`web`, `mcp`, `schedule`). */
  connection: string;
  /** A host profile key. */
  host: string;
  /** Notice routes: route name → conversation ids (Teams) or addresses (mail). `*` = every shared conversation on purpose. */
  routes?: Record<string, string[]>;
  enabled?: boolean;
}

export interface ModelArea {
  /** Deployment names on the in-tenant model resource. */
  chat: string;
  fallback?: string[];
  reasoning?: string | null;
  embedding?: string | null;
  dailyTokens: number;
  maxTokens?: number;
  temperature?: number;
  effort?: 'none' | 'low' | 'medium' | 'high' | null;
}

export interface MemoryPolicy { conversationDays: number; personDays: number; maxRows: number; maxChars: number }
export interface Budgets {
  perPersonPerMinute: number; maxRounds: number; maxToolCallsPerRound: number;
  /** How long a turn may take before it answers that it is taking longer than usual. */
  turnTimeoutMs: number;
  /** A channel's own limit, in place of turnTimeoutMs (for example a web chat behind a gateway that gives up sooner). */
  turnTimeoutMsByChannel?: Partial<Record<ChannelKind, number>>;
}

export interface AutonomyRule { tool: string; scope?: string; level: Autonomy }

export interface AgentDefinition {
  key: string;
  title: string;
  /** Markdown; may use `{{name}}`-style terminology placeholders the agent fills from `terms`. */
  persona: string;
  rules: string[];
  audience: Audience;
  channels: ChannelBinding[];
  skills: string[];
  toolSources: ToolSourceRef[];
  model: ModelArea;
  memory: MemoryPolicy;
  budgets: Budgets;
  autonomy?: AutonomyRule[];
  welcome?: string | null;
  terms?: Record<string, string>;
  timezone: string;
  locale: string;
  evaluations?: string[];
  runtime: 'external' | 'hub';
  enabled: boolean;
}

export interface EvaluationCase {
  name: string;
  say: string;
  /** Roles the asker has in the case. */
  as?: string[];
  expectTools?: string[];
  forbidTools?: string[];
  /** The plan's steps, by tool id or pattern, in order. */
  expectPlan?: string[];
  forbidPlan?: boolean;
  /** A regular expression the reply must match. */
  expectReply?: string;
  forbidReply?: string;
  /** Sources the reply must cite (`type:id` or a pattern). */
  expectCitations?: string[];
}

export interface SkillDefinition {
  key: string;
  title: string;
  /** What it helps with, in one line (at most 300 characters): read with its title and examples to pick the skills a
   *  turn needs; never the instructions. */
  purpose?: string;
  /** Model-facing instructions: when and how to use this skill's tools. */
  instructions: string;
  /** Example asks (for routing and evaluation). */
  examples?: string[];
  /** The tool patterns this skill may use (within the agent's tool sources). */
  tools: string[];
  /** Who the skill is for (within the agent's audience). */
  audience?: Audience;
  evaluations?: EvaluationCase[];
  autonomy?: AutonomyRule[];
  enabled: boolean;
}

export type ConnectionDefinition =
  | { key: string; kind: 'mcp-server'; url: string; scope: string; audience?: Audience; budgets?: { perPersonPerMinute?: number }; enabled: boolean }
  | { key: string; kind: 'tool-pack'; pack: string; version?: string; settings?: Record<string, unknown>; enabled: boolean }
  | { key: string; kind: 'teams-bot'; botId: string; tenantId: string; routes?: Record<string, string[]>; enabled: boolean }
  | { key: string; kind: 'mailbox'; address: string; inboundFilter?: string; sender: string; enabled: boolean };

export interface HostProfile {
  key: string;
  renderer: 'adaptive-card' | 'web' | 'text' | 'mcp';
  confirm: boolean;
  stepUp: boolean;
  /** Where "Open to confirm" sends the person when this host can't step up. */
  openUrl?: string | null;
}

/** What an agent pulls: every published definition it uses, resolved, versioned and signed. */
export interface AgentBundle {
  agent: string;
  version: number;
  issuedAt: string;
  /** The hub's signing key epoch. */
  epoch: number;
  agentDefinition: AgentDefinition;
  skills: SkillDefinition[];
  connections: ConnectionDefinition[];
  hosts: HostProfile[];
}
export interface SignedBundle { bundle: AgentBundle; signature: string }

// ---- schemas (the kit's JSON Schema subset) ----

const str = (max: number, min = 1): JsonSchema => ({ type: 'string', minLength: min, maxLength: max });
const KEY: JsonSchema = { type: 'string', pattern: '^[a-z][a-z0-9-]{1,63}$' };
const RISK: JsonSchema = { enum: ['read', 'internal', 'external-notify', 'external-write', 'destructive'] };
const AUDIENCE: JsonSchema = { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^(everyone|(group|user):[0-9a-fA-F-]{36}|role:[a-z][a-z0-9-]{1,63})$' } };
/** Tool names or patterns; `!pattern` turns one off. */
const PATTERNS: JsonSchema = { type: 'array', minItems: 1, maxItems: 200, items: { type: 'string', pattern: '^!?[A-Za-z0-9_*./-]{1,128}$' } };
const AUTONOMY_RULES: JsonSchema = { type: 'array', maxItems: 200, items: { type: 'object', required: ['tool', 'level'], properties: {
  tool: str(128), scope: str(128), level: { enum: ['shadow', 'propose', 'act'] } } } };

/**
 * An agent's rules go into every prompt whole, so one rule may be long (a guide item kept word for word) but all of them
 * together may not: each is at most AGENT_RULE_MAX characters, and all of them at most AGENT_RULES_MAX_CHARS. The hub's
 * agent kind has the same two limits, so a definition it accepts is accepted here.
 */
export const AGENT_RULE_MAX = 2000;
export const AGENT_RULES_MAX_CHARS = 16_000;

export const AGENT_DEFINITION_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['key', 'title', 'persona', 'rules', 'audience', 'channels', 'skills', 'toolSources', 'model', 'memory', 'budgets', 'timezone', 'locale', 'runtime', 'enabled'],
  properties: {
    key: KEY, title: str(80), persona: str(8000), rules: { type: 'array', maxItems: 50, items: str(AGENT_RULE_MAX) }, audience: AUDIENCE,
    channels: { type: 'array', maxItems: 20, items: { type: 'object', required: ['connection', 'host'], properties: {
      connection: str(64), host: str(64), enabled: { type: 'boolean' },
      routes: { type: 'object', additionalProperties: { type: 'array', maxItems: 50, items: str(256) } } } } },
    skills: { type: 'array', maxItems: 100, items: KEY },
    toolSources: { type: 'array', maxItems: 50, items: { type: 'object', required: ['connection', 'allow'], properties: {
      connection: str(64), allow: PATTERNS, raise: { type: 'object', additionalProperties: RISK }, audience: AUDIENCE, enabled: { type: 'boolean' } } } },
    model: { type: 'object', required: ['chat', 'dailyTokens'], properties: {
      chat: str(64), fallback: { type: 'array', maxItems: 4, items: str(64) }, reasoning: { type: ['string', 'null'], maxLength: 64 },
      embedding: { type: ['string', 'null'], maxLength: 64 }, dailyTokens: { type: 'integer', minimum: 1000, maximum: 1_000_000_000 },
      maxTokens: { type: 'integer', minimum: 100, maximum: 32000 }, temperature: { type: 'number', minimum: 0, maximum: 2 },
      effort: { enum: ['none', 'low', 'medium', 'high', null] } } },
    memory: { type: 'object', required: ['conversationDays', 'personDays', 'maxRows', 'maxChars'], properties: {
      conversationDays: { type: 'integer', minimum: 0, maximum: 90 }, personDays: { type: 'integer', minimum: 0, maximum: 365 },
      maxRows: { type: 'integer', minimum: 0, maximum: 200 }, maxChars: { type: 'integer', minimum: 0, maximum: 200_000 } } },
    budgets: { type: 'object', required: ['perPersonPerMinute', 'maxRounds', 'maxToolCallsPerRound', 'turnTimeoutMs'], properties: {
      perPersonPerMinute: { type: 'integer', minimum: 1, maximum: 120 }, maxRounds: { type: 'integer', minimum: 1, maximum: 12 },
      maxToolCallsPerRound: { type: 'integer', minimum: 1, maximum: 20 }, turnTimeoutMs: { type: 'integer', minimum: 5000, maximum: 600_000 },
      turnTimeoutMsByChannel: { type: 'object', additionalProperties: false, properties: Object.fromEntries(['teams', 'web', 'mail', 'mcp', 'schedule'].map(k => [k, { type: 'integer', minimum: 5000, maximum: 600_000 }])) } } },
    autonomy: AUTONOMY_RULES, welcome: { type: ['string', 'null'], maxLength: 2000 },
    terms: { type: 'object', additionalProperties: str(200) },
    timezone: { type: 'string', format: 'time-zone' }, locale: str(16, 2),
    evaluations: { type: 'array', maxItems: 50, items: KEY },
    runtime: { enum: ['external', 'hub'] }, enabled: { type: 'boolean' }
  }
};

/**
 * What the agent schema can't say: its rules together longer than AGENT_RULES_MAX_CHARS. Read by the bundle check next
 * to the schema; the problem names `/rules`, as the hub's agent kind does. Anything that isn't a list of strings is the
 * schema's to refuse, so it counts here as nothing.
 */
export function agentRulesProblems(d: { rules?: unknown } | null | undefined): { path: string; code: string; message: string }[] {
  const rules: unknown[] = Array.isArray(d?.rules) ? d.rules : [];
  const chars = rules.reduce<number>((n, r) => n + (typeof r === 'string' ? r.length : 0), 0);
  return chars > AGENT_RULES_MAX_CHARS
    ? [{ path: '/rules', code: 'rules-too-long', message: `are ${chars} characters together (max ${AGENT_RULES_MAX_CHARS})` }]
    : [];
}

export const SKILL_DEFINITION_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['key', 'title', 'instructions', 'tools', 'enabled'],
  properties: {
    key: KEY, title: str(80), purpose: str(300), instructions: str(6000), examples: { type: 'array', maxItems: 50, items: str(500) },
    tools: PATTERNS, audience: AUDIENCE, autonomy: AUTONOMY_RULES, enabled: { type: 'boolean' },
    evaluations: { type: 'array', maxItems: 100, items: { type: 'object', required: ['name', 'say'], properties: {
      name: str(120), say: str(2000), as: { type: 'array', items: str(64) },
      expectTools: { type: 'array', items: str(128) }, forbidTools: { type: 'array', items: str(128) },
      expectPlan: { type: 'array', items: str(128) }, forbidPlan: { type: 'boolean' },
      expectReply: str(500), forbidReply: str(500), expectCitations: { type: 'array', items: str(200) } } } }
  }
};

export const CONNECTION_DEFINITION_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['key', 'kind', 'enabled'],
  properties: {
    key: KEY, kind: { enum: ['mcp-server', 'tool-pack', 'teams-bot', 'mailbox'] }, enabled: { type: 'boolean' },
    url: { type: 'string', format: 'uri' }, scope: str(256), audience: AUDIENCE,
    budgets: { type: 'object', properties: { perPersonPerMinute: { type: 'integer', minimum: 1, maximum: 600 } } },
    pack: str(64), version: str(32), settings: { type: 'object' },
    botId: str(64), tenantId: str(64), routes: { type: 'object', additionalProperties: { type: 'array', maxItems: 50, items: str(256) } },
    address: str(254), inboundFilter: str(500), sender: str(254)
  }
};

export const HOST_PROFILE_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['key', 'renderer', 'confirm', 'stepUp'],
  properties: { key: KEY, renderer: { enum: ['adaptive-card', 'web', 'text', 'mcp'] }, confirm: { type: 'boolean' }, stepUp: { type: 'boolean' },
    openUrl: { type: ['string', 'null'], format: 'uri' } }
};
