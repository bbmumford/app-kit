/**
 * @bbmumford/bot-core - the Teams / Bot Connector channel: inbound verification, normalising, the bot.activity event,
 * dedupe, conversation refs, acknowledge + queue, worker, welcome once, proactive delivery, installs, SSO, notices.
 * A thin in-house Bot Connector client behind ports (no Bot Framework SDK); an SDK adapter can replace it later
 * without touching a bot.
 */
import type {
  ActivityId, CardModel, ConversationId, ConversationKind, ConversationRef, EntraObjectId, KitError, MailPort, NoticeService,
  OutboundMessage, ProactiveSender, TenantId, TurnContext
} from '@bbmumford/bot-contracts';
import type { ClaimStore, Telemetry, TokenProvider } from '@bbmumford/core';

export type { DeliveryResult, MailPort, Notice, NoticeService, ProactiveSender } from '@bbmumford/bot-contracts';

function notImplemented(what: string): never {
  throw new Error(`${what} is not implemented yet`);
}

export type RefusalReason =
  | 'no_token' | 'malformed' | 'bad_alg' | 'unknown_kid' | 'keys_unavailable' | 'bad_signature' | 'issuer' | 'audience'
  | 'no_exp' | 'no_nbf' | 'expired' | 'not_yet_valid' | 'endorsement' | 'channel' | 'service_url' | 'tenant' | 'authorization_rewritten';

/**
 * Inbound JWT check, one implementation for every bot.
 * Rules: RS256; signing keys from the Bot Framework OpenID metadata, cached, re-read at once on an unknown kid
 * (rate-limited, so junk tokens can't hammer the metadata endpoint; a failed re-read keeps the keys it has); exp AND nbf
 * REQUIRED, small clock skew (300 s by default); iss in the allowed list (Bot Framework, plus Entra issuers when
 * enabled); aud = one of appIds; the key endorsed for the activity's channelId, which must be one the bot serves;
 * serviceurl claim present and equal to activity.serviceUrl; serviceUrl host allow-list; tenant pinned, fail closed.
 * Every refusal is reported with its reason (bot.activity), never a silent 401.
 *
 * HARD CONSTRAINT: the host must deliver the ORIGINAL Authorization header. A Static Web App linked-API proxy can
 * replace it, so /api/messages must be served by a Function App that is NOT behind an SWA proxy. verify() refuses with
 * 'authorization_rewritten' when it sees a proxy-issued token instead of a Bot Connector token.
 */
export interface InboundAuthenticator {
  verify(headers: Record<string, string | undefined>, activity: { serviceUrl?: string; channelId?: string; conversation?: { tenantId?: string } }):
    Promise<{ ok: true; appId: string } | { ok: false; status: 401 | 403; reason: RefusalReason }>;
}

export interface ConversationStore {
  upsert(ref: ConversationRef): Promise<void>;
  get(id: ConversationId): Promise<ConversationRef | undefined>;
  personalFor(oid: EntraObjectId): Promise<ConversationRef | undefined>;
  list(filter: { tag?: string; kind?: ConversationKind; includeRemoved?: boolean }): AsyncIterable<ConversationRef>;
  markRemoved(id: ConversationId, why: 'uninstalled' | 'forbidden' | 'not_found' | 'blocked'): Promise<void>;
}

/** Deferred turns: acknowledge Teams within about a second, run the turn from a queue. */
export interface TurnQueue { enqueue(turn: TurnContext): Promise<void> }

export interface ChannelPort {
  send(to: ConversationRef, m: OutboundMessage, opts?: { replyToId?: ActivityId }): Promise<ActivityId>;
  update(to: ConversationRef, id: ActivityId, m: OutboundMessage): Promise<void>;
  delete(to: ConversationRef, id: ActivityId): Promise<void>;
  typing(to: ConversationRef): Promise<void>;
  /** Inline Teams images need the bot's token; host allow-listed. */
  download(ref: string, maxBytes: number): Promise<{ contentType: string; bytes: Uint8Array }>;
}

/** The Graph side of proactive delivery: is the app installed for the person, and install it when allowed (off by default). */
export interface InstallPort {
  installedFor(oid: EntraObjectId): Promise<boolean>;
  installFor(oid: EntraObjectId): Promise<'installed' | 'already' | 'not_in_catalog' | 'blocked_by_policy' | 'not_permitted'>;
}

/** Teams SSO: OAuth card with tokenExchangeResource, signin/tokenExchange + verifyState, then on-behalf-of. Tokens never in instance memory only. */
export interface SsoPort {
  userToken(turn: TurnContext): Promise<{ ok: true; token: string } | { ok: false; prompt: OutboundMessage }>;
  onBehalfOf(userToken: string, scope: string): Promise<string>;
}

export interface Reply {
  send(m: OutboundMessage): Promise<ActivityId>;
  update(id: ActivityId, m: OutboundMessage): Promise<void>;
  typing(): Promise<void>;
}
export type InvokeResponse = { status: 200; card?: CardModel; message?: string } | { status: 412 | 400 | 500; error: KitError };

/** What a bot plugs in. Authentication, normalising, dedupe, ack, queue, welcome-once, registry and telemetry are the kit's. */
export interface BotHandlers {
  onMessage(turn: TurnContext, reply: Reply): Promise<void>;
  /** Runs inside the invoke (must answer in < 5 s): return the "working" card; the real work is queued. */
  onCardAction?(turn: TurnContext, reply: Reply): Promise<InvokeResponse | void>;
  onMessageExtensionQuery?(turn: TurnContext): Promise<unknown>;
  /** Called at most once per conversation: the kit claims "welcome:<conversationId>" first and releases it if the send fails. */
  welcome?(turn: TurnContext, reply: Reply): Promise<void>;
  onInstall?(turn: TurnContext): Promise<void>;
  onUninstall?(turn: TurnContext): Promise<void>;
  onChannelEvent?(turn: TurnContext): Promise<void>;
}

export interface BotHostOptions {
  /** One per instance; the token's aud selects the instance. */
  appIds: string[];
  /** Exactly one for single-tenant bots; required, no default. */
  tenants: TenantId[];
  /** Channels the bot serves (default ['msteams']); the signing key must be endorsed for the activity's channel. */
  channels?: string[];
  tokens: TokenProvider;
  /** Default: the kit's verifier. */
  auth?: InboundAuthenticator;
  conversations: ConversationStore;
  /** Dedupe "activity:<conv>:<id>", welcome-once, notice-once, step locks. */
  claims: ClaimStore;
  /** Omit only for bots whose every handler answers in < 2 s. */
  queue?: TurnQueue;
  /** Proactive install stays off unless given AND enabled per send (installIfMissing). */
  install?: InstallPort;
  sso?: SsoPort;
  telemetry: Telemetry;
  handlers: BotHandlers;
  groupChats?: { requireMention: boolean; followUpSeconds?: number };
  /** Default: a channel, or a group chat with at least two people. */
  sharedChat?: (ref: ConversationRef, memberCount: number) => boolean;
}

export interface BotHost {
  /** POST /api/messages: verify -> record bot.activity -> dedupe -> upsert ref -> ack -> enqueue or run. Never throws. */
  http(req: { headers: Record<string, string | undefined>; body: unknown }): Promise<{ status: number; body?: unknown }>;
  /** Queue trigger body. Idempotent; a poison message is recorded, not retried forever. */
  worker(turn: TurnContext): Promise<void>;
  proactive: ProactiveSender;
  channel: ChannelPort;
}

export function createBotHost(_o: BotHostOptions): BotHost { return notImplemented('createBotHost'); }

/** Notices to tagged chats + e-mail, one card per notice id, updated in place on a new version. */
export function createNoticeService(_o: { proactive: ProactiveSender; mail?: MailPort; claims: ClaimStore }): NoticeService { return notImplemented('createNoticeService'); }
