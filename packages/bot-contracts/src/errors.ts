/** One error vocabulary and one friendly-message table, shared by all agents and channels. */
export type KitErrorCode =
  | 'not_permitted' | 'not_found' | 'invalid_input' | 'conflict' | 'stale_plan' | 'receipt_invalid' | 'receipt_spent'
  | 'receipt_expired' | 'not_proposer' | 'upstream_unavailable' | 'upstream_rejected' | 'rate_limited' | 'timeout'
  | 'not_installed' | 'blocked_by_user' | 'model_unavailable' | 'content_filtered' | 'budget_exceeded' | 'step_up_required'
  | 'consent_required' | 'disabled' | 'internal';

export interface KitError {
  code: KitErrorCode;
  /** Safe for the person: no ids, stack traces or upstream bodies. Unexpected errors give the turn's correlation id as a reference. */
  message: string;
  /** Logs only. */
  detail?: string;
  retryable: boolean;
  retryAfterMs?: number;
}

const FRIENDLY: Readonly<Record<KitErrorCode, string>> = {
  not_permitted: "You don't have access to that.",
  not_found: "I couldn't find that.",
  invalid_input: "Some of the details weren't right. Check them and try again.",
  conflict: 'Someone changed that at the same time. Ask me again and I will start from the current record.',
  stale_plan: 'This draft is out of date. Ask me again and I will draft it from the current record.',
  receipt_invalid: "That confirmation doesn't match this request. Ask me again.",
  receipt_spent: 'That was already confirmed once, so it was not run again.',
  receipt_expired: 'That confirmation expired. Ask me again.',
  not_proposer: 'Only the person who asked for this can confirm it.',
  upstream_unavailable: "The system I need isn't answering right now. Try again in a few minutes.",
  upstream_rejected: 'The system refused that request.',
  rate_limited: 'That system is busy. Try again in a minute.',
  timeout: 'That took too long. It may or may not have happened, so check before you try again.',
  not_installed: "I can't message that person yet: they need to open a chat with me first.",
  blocked_by_user: 'That person has blocked messages from me.',
  model_unavailable: "I'm busy right now. Try again in a minute.",
  content_filtered: "I can't help with that request.",
  budget_exceeded: "I've used today's allowance. I'll be back tomorrow.",
  step_up_required: 'This needs you to confirm who you are. Open it in the web chat to continue.',
  consent_required: "I don't have permission to reach that app for you yet.",
  disabled: "That's switched off at the moment.",
  internal: 'Something went wrong on my side.'
};

/** The person-safe message for a code; unexpected errors carry the turn's reference. */
export function friendlyMessage(code: KitErrorCode, correlationId?: string): string {
  const base = FRIENDLY[code] ?? FRIENDLY.internal;
  return code === 'internal' && correlationId ? `${base} Reference: ${correlationId}.` : base;
}

export function kitError(code: KitErrorCode, o: { detail?: string; correlationId?: string; message?: string; retryAfterMs?: number } = {}): KitError {
  const retryable = ['upstream_unavailable', 'rate_limited', 'timeout', 'model_unavailable'].includes(code);
  return {
    code, retryable, message: o.message ?? friendlyMessage(code, o.correlationId),
    ...(o.detail ? { detail: o.detail } : {}), ...(o.retryAfterMs !== undefined ? { retryAfterMs: o.retryAfterMs } : {})
  };
}

export const isKitError = (v: unknown): v is KitError =>
  !!v && typeof v === 'object' && typeof (v as KitError).code === 'string' && typeof (v as KitError).message === 'string' && typeof (v as KitError).retryable === 'boolean';

/** A JSON Schema in the kit's subset (the same shape as @bbmumford/core's validator takes). */
export type JsonType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
export interface JsonSchema {
  $id?: string; $schema?: string; $ref?: string; $defs?: Record<string, JsonSchema>;
  type?: JsonType | JsonType[];
  title?: string; description?: string; default?: unknown; examples?: unknown[];
  enum?: readonly unknown[]; const?: unknown;
  properties?: Record<string, JsonSchema>; required?: string[];
  additionalProperties?: boolean | JsonSchema; propertyNames?: JsonSchema;
  items?: JsonSchema; minItems?: number; maxItems?: number; uniqueItems?: boolean;
  minLength?: number; maxLength?: number; pattern?: string; format?: string;
  minimum?: number; maximum?: number;
  oneOf?: JsonSchema[]; anyOf?: JsonSchema[];
  [annotation: `x-${string}`]: unknown;
}

/** The fixed event vocabulary, the same property names in every agent, so one workbook covers them all. */
export type KitEventName =
  /** EVERY inbound activity, refusals included: channel, type, kind, outcome (accepted|refused|duplicate|ignored), reason, ms. */
  | 'channel.activity'
  | 'agent.turn' | 'agent.welcome' | 'agent.proactive' | 'agent.send.failed'
  | 'engine.model' | 'engine.tool' | 'engine.plan' | 'engine.step' | 'engine.verify.failed' | 'engine.receipt'
  | 'definitions.loaded' | 'definitions.refused'
  | 'notice.publish' | 'teams.publish';
