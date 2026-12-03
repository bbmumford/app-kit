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
