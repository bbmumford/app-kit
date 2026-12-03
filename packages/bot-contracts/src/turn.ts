// One turn, whatever the channel. A channel adapter (Teams, web chat, e-mail, MCP, schedule) turns its inbound event
// into a neutral TurnContext; the engine answers with neutral output; the adapter renders it for its host. Nothing
// channel-specific (Bot Connector addresses, "28:" ids) is in here: those stay in the channel's own records.
import type { CardModel } from './cards.js';
import type { ActivityId, ConversationId, PersonRef } from './ids.js';

export type ChannelKind = 'teams' | 'web' | 'mail' | 'mcp' | 'schedule';
export type ConversationKind = 'personal' | 'group' | 'channel' | 'none';

/** Where a turn came from: the channel, the connection (definition key) and the channel's own conversation id. */
export interface ChannelRef {
  kind: ChannelKind;
  /** The `connection` (or host) key this channel entry runs under. */
  connection: string;
  conversationId: ConversationId;
  conversationKind: ConversationKind;
  /** A conversation more than one person reads (a channel, or a group chat of two or more). */
  shared: boolean;
}

/** What the host can do, from its host profile (U29): Teams can't step up, e-mail can't confirm. */
export interface HostAbilities {
  /** A person can press Confirm here and it proves who they are. */
  confirm: boolean;
  /** A claims challenge (MFA, an authentication context) can be satisfied here. */
  stepUp: boolean;
  /** Cards render here (otherwise text). */
  cards: boolean;
  /** Replies can stream. */
  stream: boolean;
}

export interface InboundAttachment { kind: 'image' | 'file' | 'card' | 'other'; contentType: string; name?: string; ref: string }

/** One normalised inbound event. */
export type InboundEvent =
  | { type: 'message'; text: string; attachments: InboundAttachment[]; mentionedAgent: boolean; replyToId?: ActivityId; subject?: string }
  /** A card button or a web action: verb + ids only (inputs are never trusted beyond the person's own typed words). */
  | { type: 'action'; verb: string; data: Record<string, unknown>; cardActivityId?: ActivityId }
  | { type: 'installed' | 'uninstalled' }
  | { type: 'membersAdded' | 'membersRemoved'; agentIncluded: boolean; members: PersonRef[] }
  /** A schedule or a hub event: no person. */
  | { type: 'tick'; job: string; data?: Record<string, unknown> }
  | { type: 'ignored'; name: string };

export interface TurnContext {
  /** One id through channel, engine, tools, telemetry, audit and the reference a person is given when something fails. */
  correlationId: string;
  turnId: string;
  channel: ChannelRef;
  host: HostAbilities;
  /** Null only for schedule turns. */
  from: PersonRef | null;
  /**
   * The person's token for the agent's own registration, for the on-behalf-of exchange. A function, so the token never
   * sits in a serialised turn, a queue message or a log. Absent when the channel has no proof of the person (e-mail).
   */
  assertion?: () => Promise<string | null>;
  locale?: string;
  /** From the client, else the agent's configured time zone; never hard-coded. */
  timezone?: string;
  event: InboundEvent;
  receivedAt: string;
}

/** A source the answer rests on: a record, a definition, a tool result or a document. */
export interface Citation { label: string; ref: string; url?: string | null }

export interface OutboundMessage {
  text?: string;
  card?: CardModel;
  citations?: Citation[];
  suggestions?: string[];
  /** Only the person this answers may see it (the channel sends it to their 1:1, or nowhere). */
  private?: boolean;
}

/** What the engine emits during a turn; channels render or stream it. */
export type TurnOutput =
  | { type: 'typing' }
  | { type: 'text'; text: string; final: boolean }
  | { type: 'card'; card: CardModel; key?: string; private?: boolean }
  | { type: 'citations'; citations: Citation[] }
  /** The host must satisfy a claims challenge before this can go on (web chat only). */
  | { type: 'stepUp'; claims: string; reason: string }
  | { type: 'done'; reply: string | null };
