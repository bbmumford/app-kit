// Plans: the write protocol every agent shares. The model's single write tool `propose` takes ordered steps (tool +
// input) → one stored plan → one card. Steps run one at a time, in order, each on its own press by the person the plan
// was drafted for, and each is verified by reading back. Same shape as the hub assistant's plans, plus `unverified`.
import type { ConfirmLevel } from './risk.js';

export type StepState = 'proposed' | 'running' | 'done' | 'unverified' | 'failed' | 'skipped' | 'superseded' | 'unknown';
export const OPEN_STEP: readonly StepState[] = ['proposed', 'failed', 'unknown', 'running'];
export const RETRYABLE_STEP: readonly StepState[] = ['proposed', 'failed', 'unknown'];
export type PlanState = 'open' | 'done' | 'cancelled' | 'superseded' | 'expired';

/** The confirmation card: plain statements of what will happen, names resolved (never raw ids). */
export interface StepCard { summary: string; lines?: string[] }

export interface PlanStep {
  /** The tool's id in the agent's router (`<source>/<tool>`). */
  capability: string;
  input: Record<string, unknown>;
  card: StepCard;
  confirm: ConfirmLevel;
  /** The record it acts on (`<type>:<id>`), for supersede and the card's link. */
  target: string | null;
  state: StepState;
  attempt: number;
  /** The owning app's receipt from the last prepare (single use, minutes long). */
  receipt?: string | null;
  receiptExpiresAt?: string | null;
  /** For `typed`: the words the person types. */
  phrase?: string | null;
  /** The tool is in trial (autonomy `shadow`): shown, never run. */
  shadow?: boolean;
  startedAt?: string | null;
  at?: string | null;
  by?: string | null;
  outcome?: string | null;
  /** Whether anything changed (false: it was already so, or a replay). */
  acted?: boolean | null;
  handle?: string | null;
  error?: string | null;
  /** What the read-back showed. */
  evidence?: string | null;
}

export interface Plan {
  id: string;
  /** The agent key. */
  agent: string;
  conversationId: string;
  /** The person it acts for (`user:<oid>`): only they confirm. */
  principal: string;
  principalName: string;
  state: PlanState;
  createdAt: string;
  steps: PlanStep[];
  /** The definition bundle version it was drafted under. */
  bundleVersion?: number | null;
  /** Where its card was posted (channel-specific ids, opaque to the engine). */
  cardRef?: string | null;
}

export const nextIndex = (p: Plan): number => p.steps.findIndex(s => OPEN_STEP.includes(s.state));
export const lockKey = (planId: string, index: number, attempt: number): string => `${planId}:s${index}:a${attempt}`;
/** A tool's idempotency key back to its plan step (a tool that finishes in the background reports to that step later). */
export function parseLockKey(key: string | undefined): { planId: string; index: number; attempt: number } | null {
  const m = /^(.+):s(\d+):a(\d+)$/.exec(key ?? '');
  return m ? { planId: m[1]!, index: Number(m[2]), attempt: Number(m[3]) } : null;
}

/** A background result for a step whose tool started work it could not finish in the press (a long job). */
export interface StepSettlement { ok: boolean; /** It did its part but the effect isn't confirmed yet: unverified, not failed. */ partial?: boolean; evidence: string; outcome?: string }

/** A button that opens a one-step plan as the presser (an alert's "Log a ticket"). Kept by the agent; the card
 *  carries only its id. `fields` are the input keys the button's form may set; everything else is fixed. */
export interface PlanOffer { id: string; capability: string; input: Record<string, unknown>; fields: string[]; expiresAt: string }
