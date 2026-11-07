/** One error vocabulary and one friendly-message table, shared by all bots. */
export type KitErrorCode =
  | 'not_permitted' | 'not_found' | 'invalid_input' | 'conflict' | 'stale_plan' | 'grant_invalid' | 'grant_spent'
  | 'grant_expired' | 'grant_not_proposer' | 'upstream_unavailable' | 'upstream_rejected' | 'rate_limited' | 'timeout'
  | 'not_installed' | 'blocked_by_user' | 'model_unavailable' | 'content_filtered' | 'budget_exceeded' | 'internal';

export interface KitError {
  code: KitErrorCode;
  /** Safe for the person: no ids, stack traces or upstream bodies. Unexpected errors give the turn's correlation id as a reference. */
  message: string;
  /** Logs only. */
  detail?: string;
  retryable: boolean;
  retryAfterMs?: number;
}

export type JsonSchema = Record<string, unknown>;

/** The fixed event vocabulary, the same property names in every bot, so one workbook covers them all. */
export type KitEventName =
  /** EVERY inbound activity, refusals included: type, kind, outcome (accepted|refused|duplicate|ignored|tenant_refused), reason, ms. */
  | 'bot.activity'
  | 'bot.turn' | 'bot.welcome' | 'bot.install' | 'bot.proactive' | 'bot.send.failed'
  | 'engine.model' | 'engine.tool' | 'engine.plan' | 'engine.step' | 'engine.verify.failed' | 'engine.grant'
  | 'notice.publish' | 'teams.publish';
