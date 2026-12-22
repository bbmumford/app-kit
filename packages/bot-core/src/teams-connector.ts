// The Teams side: conversation records (the Bot Connector addresses the engine never sees), normalising an activity to
// a neutral turn, and a thin Bot Connector REST client (no SDK) with Teams' error answers mapped to the kit's codes.
import type { ActivityId, ConversationId, ConversationKind, EntraObjectId, InboundAttachment, InboundEvent, KitError, PersonRef, TenantId } from '@bbmumford/bot-contracts';
import { kitError } from '@bbmumford/bot-contracts';
import { isHttpError, type HttpClient, type KeyValueStore, type TokenProvider } from '@bbmumford/core';

/** What the Teams channel keeps per conversation (persisted, never in instance memory only). */
export interface TeamsConversation {
  /** ";messageid=" suffix stripped. */
  conversationId: string;
  teamsKind: 'personal' | 'groupChat' | 'channel';
  tenantId: string;
  /** Regional Bot Connector address from the inbound activity. */
  serviceUrl: string;
  /** "28:<appId>" */
  botId: string;
  /** Personal conversations only. */
  user?: { oid: string; channelUserId: string; name?: string };
  teamId?: string;
  title?: string;
  installedAt?: string;
  removedAt?: string;
  /** 403 MessageWritesBlocked: the person blocked the bot; never retried. */
  blocked?: boolean;
}

export interface TeamsConversationStore {
  upsert(c: TeamsConversation): Promise<void>;
  get(id: string): Promise<TeamsConversation | null>;
  personalFor(oid: string): Promise<TeamsConversation | null>;
  shared(): Promise<TeamsConversation[]>;
  markRemoved(id: string, why: 'uninstalled' | 'forbidden' | 'not_found' | 'blocked'): Promise<void>;
}

export function kvConversationStore(kv: KeyValueStore<TeamsConversation>): TeamsConversationStore {
  return {
    async upsert(c) {
      const cur = (await kv.get(`c:${c.conversationId}`))?.value;
      const next = { ...cur, ...c, ...(cur?.installedAt ? { installedAt: cur.installedAt } : {}) };
      if (cur?.removedAt && !c.removedAt) delete next.removedAt;
      await kv.put(`c:${c.conversationId}`, next);
      if (c.teamsKind === 'personal' && c.user) await kv.put(`p:${c.user.oid.toLowerCase()}`, next);
    },
    async get(id) { return (await kv.get(`c:${id}`))?.value ?? null; },
    async personalFor(oid) { const v = (await kv.get(`p:${oid.toLowerCase()}`))?.value; return v && !v.removedAt && !v.blocked ? v : null; },
    async shared() { const out: TeamsConversation[] = []; for await (const r of kv.list('c:')) if (r.value.teamsKind !== 'personal' && !r.value.removedAt) out.push(r.value); return out; },
    async markRemoved(id, why) {
      const cur = (await kv.get(`c:${id}`))?.value;
      if (!cur) return;
      const next = { ...cur, removedAt: new Date().toISOString(), ...(why === 'blocked' ? { blocked: true } : {}) };
      await kv.put(`c:${id}`, next);
      if (cur.user) await kv.put(`p:${cur.user.oid.toLowerCase()}`, next);
    }
  };
}

/** The raw Bot Framework activity, as far as the kit reads it. */
export interface Activity {
  type: string; id?: string; name?: string; text?: string; textFormat?: string; channelId?: string; serviceUrl?: string; replyToId?: string; timestamp?: string; locale?: string;
  from?: { id?: string; name?: string; aadObjectId?: string };
  recipient?: { id?: string; name?: string };
  conversation?: { id?: string; conversationType?: string; tenantId?: string; name?: string; isGroup?: boolean };
  channelData?: { tenant?: { id?: string }; team?: { id?: string }; channel?: { id?: string }; eventType?: string };
  entities?: { type?: string; mentioned?: { id?: string }; timezone?: string; locale?: string }[];
  attachments?: { contentType?: string; contentUrl?: string; name?: string; content?: unknown }[];
  value?: unknown;
  action?: string;
  membersAdded?: { id?: string; aadObjectId?: string; name?: string }[];
  membersRemoved?: { id?: string; aadObjectId?: string; name?: string }[];
}

export const conversationIdOf = (raw: string): string => raw.split(';messageid=')[0] ?? raw;

/** A post at the top of a Teams channel, its edit or its delete, as resource-specific consent delivers them. */
export interface ChannelPost {
  kind: 'post' | 'edit' | 'delete';
  team: string; channel: string; messageId: string;
  /** Who posted, from the verified activity (Teams sets from.aadObjectId). */
  poster: { oid: string; name?: string } | null;
  at: string;
  /** The post as Teams sends it (HTML); none for a delete. */
  html?: string;
  /** Its pictures (PNG or JPEG), to fetch with downloadPictures. */
  pictures: { name?: string; contentType: string; url: string; auth: 'bot' | 'none' }[];
}

const PICTURE_HOSTS = /(^|\.)(botframework\.com|trafficmanager\.net|asm\.skype\.com|teams\.microsoft\.com)$/i;

/**
 * Pure: the channel post an activity is (a new root post, an edit of one, a delete of one), or null: a reply in a
 * thread, anything outside a channel, the bot's own messages and every other activity are not channel posts.
 */
export function channelPostOf(a: Activity, appIds: string[]): ChannelPost | null {
  if (a.conversation?.conversationType !== 'channel' || !a.id) return null;
  const kind = a.type === 'message' ? 'post'
    : a.type === 'messageUpdate' && (a.channelData?.eventType === 'editMessage' || a.channelData?.eventType === 'undeleteMessage') ? 'edit'
    : a.type === 'messageDelete' && a.channelData?.eventType === 'softDeleteMessage' ? 'delete' : null;
  if (!kind) return null;
  const root = /;messageid=(\d+)$/.exec(String(a.conversation.id ?? ''));
  if (root && root[1] !== String(a.id)) return null;                                 // a reply in a thread
  const from = a.from?.id ?? '';
  if (appIds.some(x => from === `28:${x}`)) return null;                              // the bot's own
  const team = a.channelData?.team?.id ?? '', channel = a.channelData?.channel?.id ?? conversationIdOf(String(a.conversation.id ?? ''));
  if (!team || !/^19:[A-Za-z0-9_.@-]{6,200}$/.test(channel)) return null;
  const oid = a.from?.aadObjectId?.toLowerCase();
  const html = kind === 'delete' ? undefined
    : String((a.attachments ?? []).find(x => x.contentType === 'text/html' && typeof x.content === 'string')?.content ?? a.text ?? '');
  const pictures: ChannelPost['pictures'] = [];
  if (kind !== 'delete') for (const x of a.attachments ?? []) {
    const type = String(x.contentType ?? '').toLowerCase();
    if (/^image\/(png|jpeg)$/.test(type) && x.contentUrl) {
      try { const u = new URL(x.contentUrl); if (u.protocol === 'https:' && PICTURE_HOSTS.test(u.hostname)) pictures.push({ ...(x.name ? { name: x.name } : {}), contentType: type, url: x.contentUrl, auth: 'bot' }); } catch { /* not a URL */ }
    } else if (type === 'application/vnd.microsoft.teams.file.download.info' && x.content && typeof (x.content as { downloadUrl?: unknown }).downloadUrl === 'string') {
      const c = x.content as { downloadUrl: string; fileType?: string };
      const ft = String(c.fileType ?? '').toLowerCase(), ct = ft === 'png' ? 'image/png' : ft === 'jpg' || ft === 'jpeg' ? 'image/jpeg' : '';
      try { const u = new URL(c.downloadUrl); if (ct && u.protocol === 'https:' && /\.sharepoint\.com$/i.test(u.hostname)) pictures.push({ ...(x.name ? { name: x.name } : {}), contentType: ct, url: u.toString(), auth: 'none' }); } catch { /* not a URL */ }
    }
  }
  return { kind, team, channel, messageId: String(a.id), poster: oid ? { oid, ...(a.from?.name ? { name: a.from.name } : {}) } : null,
    at: String(a.timestamp ?? new Date().toISOString()), ...(html !== undefined ? { html } : {}), pictures };
}

const toKind = (t: TeamsConversation['teamsKind']): ConversationKind => (t === 'personal' ? 'personal' : t === 'channel' ? 'channel' : 'group');

/** The activity's event, its conversation record and its person. */
export function normalise(a: Activity, appIds: string[]): { event: InboundEvent; conversation: TeamsConversation; person: PersonRef | null; timezone?: string; locale?: string } {
  const tenantId = String(a.conversation?.tenantId ?? a.channelData?.tenant?.id ?? '');
  const teamsKind: TeamsConversation['teamsKind'] = a.conversation?.conversationType === 'channel' ? 'channel' : a.conversation?.conversationType === 'groupChat' ? 'groupChat' : 'personal';
  const botId = a.recipient?.id ?? `28:${appIds[0] ?? ''}`;
  const oid = a.from?.aadObjectId?.toLowerCase();
  const person: PersonRef | null = oid ? { tenantId: tenantId as TenantId, oid: oid as EntraObjectId, ...(a.from?.id ? { channelUserId: a.from.id as never } : {}), ...(a.from?.name ? { name: a.from.name } : {}) } : null;
  const conversation: TeamsConversation = {
    conversationId: conversationIdOf(String(a.conversation?.id ?? '')), teamsKind, tenantId, serviceUrl: String(a.serviceUrl ?? ''), botId,
    ...(teamsKind === 'personal' && oid && a.from?.id ? { user: { oid, channelUserId: a.from.id, ...(a.from.name ? { name: a.from.name } : {}) } } : {}),
    ...(a.channelData?.team?.id ? { teamId: a.channelData.team.id } : {}), ...(a.conversation?.name ? { title: a.conversation.name } : {})
  };
  const tz = a.entities?.find(e => e.type === 'clientInfo');
  const extra = { ...(tz?.timezone ? { timezone: tz.timezone } : {}), ...((a.locale ?? tz?.locale) ? { locale: String(a.locale ?? tz?.locale) } : {}) };
  const isBot = (id?: string) => !!id && (id === botId || appIds.some(x => id === `28:${x}`));
  let event: InboundEvent;
  switch (a.type) {
    case 'message': {
      const v = a.value && typeof a.value === 'object' ? a.value as Record<string, unknown> : null;
      if (v && !a.text && typeof v.verb === 'string') { event = { type: 'action', verb: v.verb, data: v, ...(a.replyToId ? { cardActivityId: a.replyToId as ActivityId } : {}) }; break; }
      const mentionedAgent = (a.entities ?? []).some(e => e.type === 'mention' && isBot(e.mentioned?.id));
      const text = String(a.text ?? '').replace(/<at>[^<]*<\/at>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
      const attachments: InboundAttachment[] = (a.attachments ?? []).filter(x => x.contentType !== 'text/html').map(x => ({
        kind: /^image\//.test(String(x.contentType)) ? 'image' : x.contentType === 'application/vnd.microsoft.teams.file.download.info' ? 'file' : /card/.test(String(x.contentType)) ? 'card' : 'other',
        contentType: String(x.contentType ?? ''), ...(x.name ? { name: x.name } : {}), ref: String(x.contentUrl ?? '')
      }));
      event = { type: 'message', text, attachments, mentionedAgent: teamsKind === 'personal' || mentionedAgent, ...(a.replyToId ? { replyToId: a.replyToId as ActivityId } : {}) };
      break;
    }
    case 'invoke': {
      const v = (a.value ?? {}) as { action?: { verb?: string; data?: Record<string, unknown> } };
      if (a.name === 'adaptiveCard/action' && v.action?.verb) event = { type: 'action', verb: v.action.verb, data: v.action.data ?? {}, ...(a.replyToId ? { cardActivityId: a.replyToId as ActivityId } : {}) };
      else event = { type: 'ignored', name: `invoke:${a.name ?? ''}` };
      break;
    }
    case 'conversationUpdate': {
      const added = a.membersAdded ?? [], removed = a.membersRemoved ?? [];
      const list = added.length ? added : removed;
      event = { type: added.length ? 'membersAdded' : 'membersRemoved', agentIncluded: list.some(m => isBot(m.id)),
        members: list.filter(m => m.aadObjectId).map(m => ({ tenantId: tenantId as TenantId, oid: m.aadObjectId!.toLowerCase() as EntraObjectId, ...(m.name ? { name: m.name } : {}) })) };
      break;
    }
    case 'installationUpdate':
      event = { type: a.action === 'remove' || a.action === 'remove-upgrade' ? 'uninstalled' : 'installed' };
      break;
    default:
      event = { type: 'ignored', name: a.type };
  }
  return { event, conversation, person, ...extra };
}

export const BOT_CONNECTOR_SCOPE = 'https://api.botframework.com/.default';

export interface ConnectorClient {
  send(c: TeamsConversation, activity: Record<string, unknown>, replyToId?: string): Promise<string>;
  update(c: TeamsConversation, id: string, activity: Record<string, unknown>): Promise<void>;
  delete(c: TeamsConversation, id: string): Promise<void>;
  typing(c: TeamsConversation): Promise<void>;
  /** A 1:1 conversation with a person by Entra object id (never the "8:orgid:" MRI, never a UPN). */
  createPersonal(serviceUrl: string, botId: string, tenantId: string, oid: string): Promise<string>;
  /** Bytes from Teams (a picture in a post), with the bot's token, at most maxBytes. */
  download(url: string, maxBytes: number): Promise<Uint8Array>;
}

/** Teams' answers as the kit's codes: blocked, not installed, gone, busy. */
export function connectorError(e: unknown): KitError {
  if (!isHttpError(e)) return kitError('internal', { detail: String((e as Error)?.message ?? e) });
  const up = JSON.stringify(e.upstream ?? '');
  if (e.status === 403 && /MessageWritesBlocked/i.test(up)) return kitError('blocked_by_user');
  if ((e.status === 403 && /ForbiddenOperation|BotNotInConversationRoster|ConversationBlocked/i.test(up)) || (e.status === 400 && /BadArgument/i.test(up))) return kitError('not_installed');
  if (e.status === 404) return kitError('not_found');
  if (e.status === 429) return kitError('rate_limited', e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {});
  return kitError(e.status >= 500 || e.status === 0 ? 'upstream_unavailable' : 'upstream_rejected', { detail: `HTTP ${e.status}` });
}

export function createConnectorClient(o: { http: HttpClient; tokens?: TokenProvider; scope?: string }): ConnectorClient {
  const scope = o.scope ?? BOT_CONNECTOR_SCOPE;
  const base = (c: { serviceUrl: string }) => c.serviceUrl.replace(/\/$/, '');
  const conv = (c: TeamsConversation) => `${base(c)}/v3/conversations/${encodeURIComponent(c.conversationId)}/activities`;
  const req = <T>(method: string, url: string, body?: unknown) => o.http.request<T>({ method, url, ...(body !== undefined ? { body } : {}), scope, retry: { max: 2 } });
  return {
    async send(c, activity, replyToId) {
      const r = await req<{ id?: string }>('POST', replyToId ? `${conv(c)}/${encodeURIComponent(replyToId)}` : conv(c), { type: 'message', ...activity, ...(replyToId ? { replyToId } : {}) });
      return String(r?.id ?? '');
    },
    async update(c, id, activity) { await req('PUT', `${conv(c)}/${encodeURIComponent(id)}`, { type: 'message', id, ...activity }); },
    async delete(c, id) { await req('DELETE', `${conv(c)}/${encodeURIComponent(id)}`); },
    async typing(c) { await req('POST', conv(c), { type: 'typing' }).catch(() => undefined); },
    async download(url, maxBytes) { return o.http.request<Uint8Array>({ method: 'GET', url, scope, binary: { maxBytes }, retry: { max: 1 } }); },
    async createPersonal(serviceUrl, botId, tenantId, oid) {
      const r = await req<{ id?: string }>('POST', `${base({ serviceUrl })}/v3/conversations`, { bot: { id: botId }, members: [{ id: oid }], channelData: { tenant: { id: tenantId } }, isGroup: false, tenantId });
      return String(r?.id ?? '');
    }
  };
}

export type { ConversationId };

/** A post's pictures as data: at most `max` of at most `maxBytes` each; a picture that can't be read is left out. */
export async function downloadPictures(post: ChannelPost, connector: Pick<ConnectorClient, 'download'>, http: { request<T>(r: { method: string; url: string; binary: { maxBytes: number } }): Promise<T> },
  o: { max: number; maxBytes: number }): Promise<{ name?: string; contentType: string; base64: string }[]> {
  const out: { name?: string; contentType: string; base64: string }[] = [];
  for (const p of post.pictures) {
    if (out.length >= o.max) break;
    try {
      const bytes = p.auth === 'bot' ? await connector.download(p.url, o.maxBytes) : await http.request<Uint8Array>({ method: 'GET', url: p.url, binary: { maxBytes: o.maxBytes } });
      if (bytes.length) out.push({ ...(p.name ? { name: p.name } : {}), contentType: p.contentType, base64: Buffer.from(bytes).toString('base64') });
    } catch { /* an unreadable picture is left out */ }
  }
  return out;
}
