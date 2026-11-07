import type { CardModel } from './cards.js';
import type { ActivityId, ConversationId, PersonRef, TenantId } from './ids.js';

export type ConversationKind = 'personal' | 'groupChat' | 'channel';

export interface ConversationRef {
  /** ";messageid=" suffix stripped. */
  conversationId: ConversationId;
  kind: ConversationKind;
  tenantId: TenantId;
  /** Regional Bot Connector address from the inbound activity, persisted (never kept in instance memory only). */
  serviceUrl: string;
  /** "28:<appId>" */
  botId: string;
  /** Personal conversations only. */
  user?: PersonRef;
  teamId?: string;
  channelId?: string;
  title?: string;
  installedAt?: string;
  welcomedAt?: string;
  /** Set on uninstall, 403 or 404. */
  removedAt?: string;
  /** 403 with subCode MessageWritesBlocked: the person blocked the bot; never retried. */
  blocked?: boolean;
  /** Bot-defined labels, e.g. "notices" = a shared chat that receives broadcast notices. */
  tags: string[];
}

export interface InboundAttachment { kind: 'image' | 'file' | 'card' | 'other'; contentType: string; name?: string; ref: string }

/** One normalised inbound turn. */
export type InboundEvent =
  | { type: 'message'; text: string; attachments: InboundAttachment[]; mentionedBot: boolean; replyToId?: ActivityId }
  | { type: 'cardAction'; verb: string; data: Record<string, unknown>; style: 'execute' | 'submit'; cardActivityId?: ActivityId }
  /** installationUpdate */
  | { type: 'installed' | 'uninstalled' }
  /** conversationUpdate */
  | { type: 'membersAdded' | 'membersRemoved'; botIncluded: boolean; members: PersonRef[] }
  | { type: 'signin'; name: 'tokenExchange' | 'verifyState'; value: Record<string, unknown> }
  /** Message extensions (search commands). */
  | { type: 'messageExtensionQuery'; commandId: string; parameters: Record<string, string> }
  /** Channel message edits and deletes (resource-specific consent). */
  | { type: 'channelMessageEdited' | 'channelMessageDeleted'; messageId: string }
  | { type: 'reaction'; added: string[]; removed: string[]; replyToId?: ActivityId }
  | { type: 'ignored'; name: string };

export interface TurnContext {
  /** One id through bot, engine, skills, telemetry, audit and the reference a person is given when something fails. */
  correlationId: string;
  activityId: ActivityId;
  conversation: ConversationRef;
  from: PersonRef;
  locale?: string;
  /** From the client, else the bot's configured time zone; never hard-coded. */
  timezone?: string;
  event: InboundEvent;
  receivedAt: string;
}

export interface OutboundMessage {
  text?: string;
  card?: CardModel;
  mentions?: PersonRef[];
  suggestions?: string[];
}
