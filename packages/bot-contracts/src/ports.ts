// Ports shared by the channels (which implement them) and the engine and tools (which use them), kept here so neither
// depends on the other.
import type { CardModel } from './cards.js';
import type { KitError } from './errors.js';
import type { ActivityId, PersonRef } from './ids.js';
import type { ChannelKind, OutboundMessage } from './turn.js';

/** Where a message went: the channel's own conversation and message ids. */
export interface Delivery { channel: ChannelKind; connection: string; conversationId: string; messageId: ActivityId }

export type DeliveryResult =
  | ({ ok: true } & Delivery)
  | { ok: false; error: KitError; conversationId?: string; person?: PersonRef };

/**
 * Proactive delivery. `toPerson` reaches the person's own 1:1 conversation, which exists only once they have written
 * to the agent (installing it for them is off unless the app turns it on and holds the right). A route names shared
 * conversations by data (the agent's channel routes); an unknown route goes nowhere unless the route says `*`.
 */
export interface ProactiveSender {
  toPerson(p: PersonRef, m: OutboundMessage, opts?: { onceKey?: string }): Promise<DeliveryResult>;
  toRoute(route: string, m: OutboundMessage, opts: { onceKey: string; exclude?: string[] }): Promise<DeliveryResult[]>;
  /** Replace a posted message in place (a notice's new version, an alert's state). */
  update(d: Delivery, m: OutboundMessage): Promise<{ ok: boolean; error?: KitError }>;
  remove(d: Delivery): Promise<{ ok: boolean; error?: KitError }>;
}

/** An image the HTML shows by `cid:<id>` (a logo), sent with the message. */
export interface InlineImage { id: string; name: string; contentType: string; base64: string }
/** One e-mail message. Recipients' names are optional; nobody sees a BCC list. */
export interface MailMessage { to: string[]; bcc?: string[]; subject: string; html: string; text: string; replyTo?: string; inline?: InlineImage[] }
/** E-mail out. One call is one message (callers split large BCC lists to the provider's limit). */
export interface MailPort {
  send(m: MailMessage): Promise<{ id: string } | KitError>;
}

export interface Notice {
  /** e.g. "change:123", "announcement:4" */
  id: string;
  /** Same id + same version = no resend; a new version updates the posted cards in place. */
  version: number;
  card: CardModel;
  /** `exclude`: conversations of the route left out (the chat the thing was asked in already has its own card). */
  to: { route?: string; exclude?: string[]; people?: PersonRef[]; emails?: { subject: string; html: string; text: string; to: string[]; bcc?: string[] } };
}
export interface NoticeService {
  publish(n: Notice): Promise<DeliveryResult[]>;
  withdraw(id: string): Promise<number>;
  /** Where a notice was posted (for edits). */
  posts(id: string): Promise<Delivery[]>;
}
