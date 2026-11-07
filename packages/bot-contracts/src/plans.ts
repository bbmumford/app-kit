import type { CardModel } from './cards.js';
import type { ActivityId, ConversationId, PersonRef } from './ids.js';

export type StepStatus = 'proposed' | 'running' | 'done' | 'unverified' | 'unknown' | 'failed' | 'skipped' | 'superseded' | 'expired' | 'awaiting_approval' | 'refused';

export interface PlanStep { action: string; title: string; args: Record<string, unknown>; argsHash: string; status: StepStatus; evidence?: string; attempts: number }

export interface Plan {
  id: string;
  instanceId: string;
  conversationId: ConversationId;
  /** The person the plan was drafted for. By default only they can confirm its steps (see SkillAction.confirmBy). */
  proposer: PersonRef;
  steps: PlanStep[];
  createdAt: string;
  /** 24 h by default: values read then may undo newer edits. */
  expiresAt: string;
  supersedes?: string[];
  cardActivityId?: ActivityId;
}

/**
 * Grant = single-use permission to run ONE step: base64url({rid, act, h, exp, n, who, conv}).HMAC(purposeKey), where
 * h = SHA-256 of the action and its canonical arguments, who = the confirmer's object id and conv = the conversation.
 * Spent through a DURABLE ledger (ClaimStore), never instance memory: a per-instance record lets a replay run again on
 * another instance until the grant expires.
 */
export interface GrantClaim { rid: string; act: string; h: string; exp: number; n: string; who: string; conv: string }

export interface PreparedStep { args: Record<string, unknown>; title: string; target?: string | null; context?: string[]; subject?: PersonRef | null; before?: Record<string, unknown> | null }
/** Read-back after a write: the card shows the evidence; a failed read-back is shown as unverified, never as success. */
export interface VerifyResult { ok: boolean; evidence: string }
export interface ReadResult { data: unknown; card?: CardModel | null; memory?: string | null }
