// Plans, grants, approvals and memory: the write protocol shared by every assistant.
import type { ConversationId, EntraObjectId, GrantClaim, KitError, Plan } from '@bbmumford/bot-contracts';
import type { ChatMessage } from './model.js';
import type { SkillContext } from './skills.js';

/** Plan storage + an explicit per-attempt lock key "<plan>:s<i>:a<n>": a step runs at most once per attempt. */
export interface PlanStore {
  save(p: Plan): Promise<void>;
  get(id: string): Promise<Plan | null>;
  openPlans(instanceId: string, conversationId: ConversationId): Promise<Plan[]>;
  lock(key: string, owner: string): Promise<'ok' | 'held'>;
}

export interface GrantService {
  mint(c: Omit<GrantClaim, 'n'>): Promise<string>;
  /**
   * Verifies signature, expiry, action, arguments hash, confirmer, conversation and key epoch; then spends the grant
   * atomically in a durable ClaimStore. A confirmer other than the proposer is refused (grant_not_proposer) unless the
   * action opted into confirmBy 'audience'.
   */
  redeem(grant: string, expect: { act: string; args: Record<string, unknown>; who: EntraObjectId; conv: ConversationId }): Promise<{ ok: true; rid: string } | { ok: false; error: KitError }>;
}

/** Key material from the app's key store, per purpose, rotated by epoch. */
export interface KeyProvider { purposeKey(purpose: string, epoch?: number): Promise<Uint8Array>; currentEpoch(): Promise<number> }

export interface ApprovalsPort {
  request(plan: Plan, index: number, ctx: SkillContext): Promise<string>;
  consume(grant: string, action: string, args: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; requestId?: string }>;
  cancel(requestId: string, by: EntraObjectId): Promise<boolean>;
}

/** Durable, per conversation (+ per person in shared chats). The engine's own records go back to the model as system notes, never in the assistant's voice. */
export interface MemoryStore {
  load(conv: ConversationId, person: EntraObjectId, o: { maxRows: number; maxChars: number; maxAgeDays: number }): Promise<ChatMessage[]>;
  append(conv: ConversationId, person: EntraObjectId, rows: ChatMessage[]): Promise<void>;
  forget(person: EntraObjectId): Promise<number>;
}
