// Ports shared by @bbmumford/bot-core (which implements them) and @bbmumford/assistant-engine (whose skills use them),
// kept here so neither package depends on the other.
import type { CardModel } from './cards.js';
import type { ConversationRef, OutboundMessage } from './conversation.js';
import type { KitError } from './errors.js';
import type { ActivityId, ConversationId, PersonRef } from './ids.js';

export type DeliveryResult =
  | { ok: true; conversation: ConversationRef; activityId: ActivityId }
  | { ok: false; error: KitError; conversation?: ConversationRef; person?: PersonRef };

/**
 * Proactive delivery. toPerson: stored personal ref -> send; else POST /v3/conversations
 * { bot: { id: "28:<appId>" }, members: [{ id: <oid> }], channelData: { tenant: { id } } } at the stored regional
 * serviceUrl (never the "8:orgid:" MRI, never a UPN). 403 ForbiddenOperationException / 400 BadArgument ->
 * not_installed; 403 MessageWritesBlocked -> blocked_by_user; 429 -> backoff with Retry-After.
 *
 * installIfMissing defaults to FALSE: a person must have written to the bot (or have it installed) first. Turning it on
 * needs the bot identity to hold Graph TeamsAppInstallation.ReadWriteSelfForUser.All, a permission the app owner grants
 * deliberately.
 */
export interface ProactiveSender {
  toPerson(p: PersonRef, m: OutboundMessage, opts?: { installIfMissing?: boolean; onceKey?: string }): Promise<DeliveryResult>;
  toConversation(ref: ConversationRef, m: OutboundMessage, opts?: { onceKey?: string }): Promise<DeliveryResult>;
  broadcast(filter: { tag: string }, m: OutboundMessage, opts: { onceKey: string; exclude?: ConversationId[]; concurrency?: number }): Promise<DeliveryResult[]>;
}

/** E-mail fan-out (BCC batching is the adapter's job). */
export interface MailPort {
  send(m: { to: string[]; bcc?: string[]; subject: string; html: string; text: string; replyTo?: string }): Promise<{ id: string } | KitError>;
}

export interface Notice {
  /** e.g. "change:123", "announcement:4", "occasion:<date>:<hash>" */
  id: string;
  /** Same id + same version = no resend; a new version updates the posted cards in place. */
  version: number;
  card: CardModel;
  to: { chatsTagged?: string; people?: PersonRef[]; emails?: string[]; excludeConversation?: ConversationId };
}
export interface NoticeService { publish(n: Notice): Promise<DeliveryResult[]>; withdraw(id: string): Promise<void> }
