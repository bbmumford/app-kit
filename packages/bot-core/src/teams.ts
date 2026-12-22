// The Teams channel: POST /api/messages → verify → record `channel.activity` → dedupe → keep the conversation record →
// acknowledge at once (an invoke gets "Working on it…" within its 5 seconds) → queue or run → the agent → cards and
// text back through the Bot Connector. Proactive delivery and notice routes are data. Rules kept from the bots that
// ran before it: answer in group chats only when mentioned; welcome once per conversation; a plan card is updated in
// place; anything about a press in a shared chat (a refusal, someone else's plan) goes only to the presser's 1:1 chat,
// or nowhere; proactive messages only to people who have written first.
import type {
  ActivityId, CardModel, ChannelRef, ConversationId, Delivery, DeliveryResult, HostAbilities, OutboundMessage, PersonRef, ProactiveSender, TurnContext, TurnOutput
} from '@bbmumford/bot-contracts';
import { friendlyMessage, kitError } from '@bbmumford/bot-contracts';
import { attachment, formValues, typedOf, type RenderOptions } from '@bbmumford/bot-cards';
import { newId, type ClaimStore, type KeyValueStore, type Telemetry } from '@bbmumford/core';
import type { InboundAuthenticator } from './teams-auth.js';
import type { TeamsSso } from './teams-sso.js';
import { channelPostOf, connectorError, normalise, type Activity, type ChannelPost, type ConnectorClient, type TeamsConversation, type TeamsConversationStore } from './teams-connector.js';

export type Emit = (o: TurnOutput) => Promise<void>;
export type PlanVerb = 'plan.run' | 'plan.skip' | 'plan.cancel' | 'plan.refresh';

/** The agent as a channel sees it (implemented by @bbmumford/assistant-engine's createAgent). */
export interface ChannelAgent {
  respond(turn: TurnContext, emit: Emit): Promise<unknown>;
  press(turn: TurnContext, p: { verb: PlanVerb; planId: string; index?: number; typed?: string | null }, emit: Emit): Promise<unknown>;
  /** A button that opens a one-step plan (`plan.quick` with an offer id and the form's values). */
  quick?(turn: TurnContext, p: { offer: string; values: Record<string, string> }, emit: Emit): Promise<unknown>;
}
/** The app's own card verbs (an alert's Acknowledge …). Return true when handled. */
export type ActionHandler = (turn: TurnContext, emit: Emit) => Promise<boolean>;

export interface TeamsJob { activity: Activity; correlationId: string; receivedAt: string }

export interface TeamsChannelOptions {
  /** The connection key this channel runs under. */
  connection: string;
  appIds: string[];
  verifier: InboundAuthenticator;
  connector: ConnectorClient;
  conversations: TeamsConversationStore;
  claims: ClaimStore;
  /** Where each keyed card was posted, per conversation (plan cards update in place). */
  posts: KeyValueStore<{ activityId: string }>;
  /** Run turns from a queue (acknowledge within a second); without one, turns run inline. */
  queue?: { enqueue(job: TeamsJob): Promise<void> };
  agent: ChannelAgent;
  actions?: ActionHandler;
  render: RenderOptions;
  welcome?: () => string | null;
  /** The person's token for the agent's registration, for on-behalf-of. Default with `sso`: the token service's. */
  assertion?: (conversation: TeamsConversation, person: PersonRef) => (() => Promise<string | null>) | undefined;
  /** Teams single sign-on: the `signin/tokenExchange` and `signin/verifyState` invokes, and the sign-in card. */
  sso?: TeamsSso;
  /** Where "Open to confirm" goes (the web chat). */
  stepUpUrl?: (reason: string) => string;
  /** Notice routes: route → conversation ids, or ['*'] for every shared conversation on purpose. */
  routes: () => Record<string, string[]>;
  /** An unset or empty route: nowhere (the default), or every shared conversation. */
  unrouted?: 'nowhere' | 'all-shared';
  groupChats?: { requireMention: boolean };
  /** A conversation more than one person reads (default: a channel or a group chat). */
  isShared?: (c: TeamsConversation) => boolean;
  /**
   * Every root post, edit and delete in a channel of a team that granted the app resource-specific consent, before the
   * mention filter (an app that hands a channel's posts to another app). `reply` answers in the post's thread. A post
   * that also mentions the agent is then answered as usual.
   */
  channelPosts?: (post: ChannelPost, reply: (text: string) => Promise<void>) => Promise<void>;
  telemetry: Telemetry;
  now?: () => number;
}

export interface TeamsChannel {
  http(req: { headers: Record<string, string | undefined>; body: unknown }): Promise<{ status: number; body?: unknown }>;
  worker(job: TeamsJob): Promise<void>;
  proactive: ProactiveSender;
  /** Send to a conversation by id (a reply outside a turn: background job results). */
  send(conversationId: string, m: OutboundMessage, key?: string): Promise<DeliveryResult>;
}

const HOST: HostAbilities = { confirm: true, stepUp: false, cards: true, stream: false };

export function createTeamsChannel(o: TeamsChannelOptions): TeamsChannel {
  const now = o.now ?? Date.now;
  const shared = o.isShared ?? (c => c.teamsKind !== 'personal');
  const requireMention = o.groupChats?.requireMention ?? true;
  const sso = o.sso;
  const ssoToken = async (p: PersonRef): Promise<string | null> =>
    (sso && p.channelUserId ? (await sso.tokens.getToken(String(p.channelUserId), 'msteams').catch(() => null))?.token ?? null : null);
  const assertionFor = o.assertion ?? (sso ? (_c: TeamsConversation, p: PersonRef) => () => ssoToken(p) : undefined);

  function activityOf(m: OutboundMessage): Record<string, unknown> {
    const cites = m.citations?.length ? `\n\nSources: ${m.citations.map(c => (c.url ? `[${c.label}](${c.url})` : c.label)).join(' · ')}` : '';
    return {
      ...(m.text ? { text: `${m.text}${cites}`, textFormat: 'markdown' } : {}),
      ...(m.card ? { attachments: [attachment(m.card, o.render)] } : {}),
      ...(m.suggestions?.length ? { suggestedActions: { actions: m.suggestions.slice(0, 5).map(s => ({ type: 'imBack', title: s, value: s })) } } : {})
    };
  }
  const delivery = (c: TeamsConversation, id: string): Delivery => ({ channel: 'teams', connection: o.connection, conversationId: c.conversationId, messageId: id as ActivityId });

  async function deliver(c: TeamsConversation, m: OutboundMessage, key?: string, onceKey?: string): Promise<DeliveryResult> {
    if (c.removedAt || c.blocked) return { ok: false, error: kitError(c.blocked ? 'blocked_by_user' : 'not_installed'), conversationId: c.conversationId };
    if (onceKey && !(await o.claims.claim(`once:${onceKey}:${c.conversationId}`, 30 * 86_400))) return { ok: false, error: kitError('conflict', { message: 'already sent' }), conversationId: c.conversationId };
    try {
      const post = key ? (await o.posts.get(`${c.conversationId}|${key}`))?.value : null;
      if (post) { await o.connector.update(c, post.activityId, activityOf(m)); return { ok: true, ...delivery(c, post.activityId) }; }
      const id = await o.connector.send(c, activityOf(m));
      if (key) await o.posts.put(`${c.conversationId}|${key}`, { activityId: id });
      o.telemetry.event('agent.proactive', { channel: 'teams', kind: c.teamsKind, ok: true });
      return { ok: true, ...delivery(c, id) };
    } catch (e) {
      const err = connectorError(e);
      if (onceKey) await o.claims.release(`once:${onceKey}:${c.conversationId}`);
      if (err.code === 'blocked_by_user') await o.conversations.markRemoved(c.conversationId, 'blocked');
      else if (err.code === 'not_installed') await o.conversations.markRemoved(c.conversationId, 'forbidden');
      else if (err.code === 'not_found') await o.conversations.markRemoved(c.conversationId, 'not_found');
      o.telemetry.event('agent.send.failed', { channel: 'teams', code: err.code });
      return { ok: false, error: err, conversationId: c.conversationId };
    }
  }

  async function toPerson(p: PersonRef, m: OutboundMessage, onceKey?: string, key?: string): Promise<DeliveryResult> {
    const c = await o.conversations.personalFor(String(p.oid));
    if (!c) return { ok: false, error: kitError('not_installed'), person: p };
    return deliver(c, m, key, onceKey);
  }

  const proactive: ProactiveSender = {
    toPerson: (p, m, opts) => toPerson(p, m, opts?.onceKey),
    async toRoute(route, m, opts) {
      const ids = o.routes()[route] ?? [];
      const all = await o.conversations.shared();
      let targets: TeamsConversation[];
      if (ids.includes('*') || (!ids.length && o.unrouted === 'all-shared')) targets = all;
      else targets = all.filter(c => ids.includes(c.conversationId));
      if (!targets.length) o.telemetry.event('notice.publish', { channel: 'teams', route, outcome: 'no_target' });
      const out: DeliveryResult[] = [];
      for (const c of targets) if (!(opts.exclude ?? []).includes(c.conversationId)) out.push(await deliver(c, m, undefined, opts.onceKey));
      return out;
    },
    async update(d, m) {
      const c = await o.conversations.get(d.conversationId);
      if (!c) return { ok: false, error: kitError('not_found') };
      try { await o.connector.update(c, d.messageId, activityOf(m)); return { ok: true }; } catch (e) { return { ok: false, error: connectorError(e) }; }
    },
    async remove(d) {
      const c = await o.conversations.get(d.conversationId);
      if (!c) return { ok: false, error: kitError('not_found') };
      try { await o.connector.delete(c, d.messageId); return { ok: true }; } catch (e) { return { ok: false, error: connectorError(e) }; }
    }
  };

  function turnOf(job: TeamsJob, n: ReturnType<typeof normalise>): TurnContext {
    const c = n.conversation;
    const channel: ChannelRef = { kind: 'teams', connection: o.connection, conversationId: c.conversationId as ConversationId,
      conversationKind: c.teamsKind === 'personal' ? 'personal' : c.teamsKind === 'channel' ? 'channel' : 'group', shared: shared(c) };
    const assertion = n.person && assertionFor ? assertionFor(c, n.person) : undefined;
    return { correlationId: job.correlationId, turnId: String(job.activity.id ?? newId('turn')), channel, host: HOST, from: n.person,
      ...(assertion ? { assertion } : {}), ...(n.timezone ? { timezone: n.timezone } : {}), ...(n.locale ? { locale: n.locale } : {}), event: n.event, receivedAt: job.receivedAt };
  }

  /** How a turn's output reaches Teams. In a shared chat, text about a press goes only to the presser's 1:1. */
  function emitter(c: TeamsConversation, turn: TurnContext): Emit {
    const pressInShared = turn.event.type === 'action' && turn.channel.shared;
    let citations: OutboundMessage['citations'];
    return async out => {
      switch (out.type) {
        case 'typing': if (!pressInShared) await o.connector.typing(c); return;
        case 'citations': citations = out.citations; return;
        case 'text': {
          if (!out.final || !out.text) return;
          const m: OutboundMessage = { text: out.text, ...(citations ? { citations } : {}) };
          if (pressInShared) { if (turn.from) await toPerson(turn.from, m); return; }
          await deliver(c, m);
          return;
        }
        case 'card': {
          if (out.private) { if (turn.from) await toPerson(turn.from, { card: out.card }, undefined, out.key); return; }
          await deliver(c, { card: out.card }, out.key);
          return;
        }
        case 'stepUp': {
          const card: CardModel = { kind: 'stepUp', title: 'Confirm it in the web chat', reason: `${out.reason} Teams can't do that check, so open the web chat to carry on.`,
            openUrl: o.stepUpUrl ? o.stepUpUrl(out.reason) : 'about:blank' };
          if (turn.from) await toPerson(turn.from, { card }); return;
        }
        case 'done': return;
      }
    };
  }

  async function run(job: TeamsJob): Promise<void> {
    const n = normalise(job.activity, o.appIds);
    const c = (await o.conversations.get(n.conversation.conversationId)) ?? n.conversation;
    const cp = o.channelPosts ? channelPostOf(job.activity, o.appIds) : null;
    if (cp) {
      const reply = async (text: string) => { await o.connector.send(c, { text, textFormat: 'markdown' }, cp.messageId); };
      await o.channelPosts!(cp, reply).catch(e => o.telemetry.exception(e, { where: 'teams.channelPost', correlationId: job.correlationId }));
      o.telemetry.event('channel.post', { channel: 'teams', kind: cp.kind, correlationId: job.correlationId });
    }
    if (n.event.type === 'ignored') return;
    const turn = turnOf(job, n);
    const emit = emitter(c, turn);
    const ev = n.event;
    if ((ev.type === 'membersAdded' && ev.agentIncluded) || ev.type === 'installed') {
      const text = o.welcome?.();
      if (text && (await o.claims.claim(`welcome:${c.conversationId}`, 10 * 365 * 86_400))) {
        const r = await deliver(c, { text });
        if (!r.ok) await o.claims.release(`welcome:${c.conversationId}`);
        else o.telemetry.event('agent.welcome', { channel: 'teams', kind: c.teamsKind });
      }
      return;
    }
    if (ev.type === 'message') {
      if (turn.channel.shared && requireMention && !ev.mentionedAgent) return;
      if (!ev.text && !ev.attachments.length) return;
      if (sso && (sso.prompt ?? 'personal') === 'personal' && !turn.channel.shared && n.person && !(await ssoToken(n.person))
        && (await o.claims.claim(`signin:${c.conversationId}`, 3600))) {
        await deliver(c, { card: { kind: 'signin', text: sso.text ?? 'Sign in once so I can work in other apps as you.', connection: sso.connectionName, tokenExchangeResource: sso.resource } });
      }
      await o.agent.respond(turn, emit);
      return;
    }
    if (ev.type === 'action') {
      if (ev.verb === 'plan.quick' && typeof ev.data.offer === 'string' && o.agent.quick) {
        await o.agent.quick(turn, { offer: ev.data.offer, values: formValues(ev.data) }, emit);
        return;
      }
      if (ev.verb.startsWith('plan.') && typeof ev.data.plan === 'string') {
        const index = typeof ev.data.step === 'number' ? ev.data.step : ev.data.step !== undefined ? Number(ev.data.step) : undefined;
        await o.agent.press(turn, { verb: ev.verb as PlanVerb, planId: ev.data.plan, ...(index !== undefined ? { index, typed: typedOf(ev.data, index) } : {}) }, emit);
        return;
      }
      let handled = false;
      try { handled = !!o.actions && (await o.actions(turn, emit)); }
      catch (e) {                                   // a failing button: a reference for the presser alone, never the error itself
        o.telemetry.exception(e, { where: 'teams.action', verb: ev.verb, correlationId: job.correlationId });
        if (turn.from) await toPerson(turn.from, { text: friendlyMessage('internal', job.correlationId) });
        return;
      }
      if (!handled && turn.from) await toPerson(turn.from, { text: "That button isn't something I can do." });
    }
  }

  /** Teams' sign-in invokes, answered inline: the answer's status tells Teams whether to fall back to a sign-in prompt. */
  async function signin(a: Activity): Promise<{ status: number; body?: unknown }> {
    const userId = String(a.from?.id ?? '');
    const channelId = String(a.channelId ?? 'msteams');
    const v = (a.value ?? {}) as { id?: string; token?: string; state?: string };
    if (a.name === 'signin/verifyState') {
      const t = v.state && userId ? await sso!.tokens.getToken(userId, channelId, v.state).catch(() => null) : null;
      o.telemetry.event('channel.activity', { channel: 'teams', type: 'invoke', name: 'signin/verifyState', outcome: t ? 'accepted' : 'refused' });
      return { status: 200, body: {} };
    }
    if (v.id && !(await o.claims.claim(`tokenexchange:${v.id}`, 600))) return { status: 200, body: {} };   // another client's copy
    const t = v.token && userId ? await sso!.tokens.exchange(userId, channelId, v.token).catch(() => null) : null;
    o.telemetry.event('channel.activity', { channel: 'teams', type: 'invoke', name: 'signin/tokenExchange', outcome: t ? 'accepted' : 'refused' });
    if (t) return { status: 200, body: {} };
    if (v.id) await o.claims.release(`tokenexchange:${v.id}`);
    return { status: 412, body: { id: v.id ?? '', connectionName: sso!.connectionName, failureDetail: 'The sign-in token could not be exchanged.' } };
  }

  return {
    proactive,
    async send(conversationId, m, key) {
      const c = await o.conversations.get(conversationId);
      return c ? deliver(c, m, key) : { ok: false, error: kitError('not_found'), conversationId };
    },
    async http(req) {
      const t0 = now();
      const a = (req.body ?? {}) as Activity;
      const v = await o.verifier.verify(req.headers, a);
      if (!v.ok) {
        o.telemetry.event('channel.activity', { channel: 'teams', type: a.type ?? null, outcome: 'refused', reason: v.reason, ms: now() - t0 });
        return { status: v.status };
      }
      const n = normalise(a, o.appIds);
      const convId = n.conversation.conversationId;
      const correlationId = newId('cid', 9);
      // An edit or a delete carries the message's own id, so its key also names its kind and time (each is new).
      const dedupe = a.type === 'messageUpdate' || a.type === 'messageDelete' ? `activity:${convId}:${a.type}:${a.id}:${a.timestamp ?? ''}` : `activity:${convId}:${a.id}`;
      if (a.id && !(await o.claims.claim(dedupe, 86_400))) {
        o.telemetry.event('channel.activity', { channel: 'teams', type: a.type, outcome: 'duplicate', ms: now() - t0 });
        return a.type === 'invoke' ? { status: 200, body: { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: 'Already on it.' } } : { status: 200 };
      }
      if (a.type === 'invoke' && sso && (a.name === 'signin/tokenExchange' || a.name === 'signin/verifyState')) return signin(a);
      if (n.event.type === 'uninstalled') await o.conversations.markRemoved(convId, 'uninstalled');
      else if (convId && n.conversation.serviceUrl) await o.conversations.upsert({ ...n.conversation, ...(n.event.type === 'installed' ? { installedAt: new Date(now()).toISOString() } : {}) });
      o.telemetry.event('channel.activity', { channel: 'teams', type: a.type, kind: n.conversation.teamsKind, outcome: n.event.type === 'ignored' ? 'ignored' : 'accepted', correlationId, ms: now() - t0 });
      const channelPost = !!o.channelPosts && !!channelPostOf(a, o.appIds);
      if (n.event.type === 'ignored' && !channelPost) return a.type === 'invoke' ? { status: 200, body: { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: '' } } : { status: 200 };
      const job: TeamsJob = { activity: a, correlationId, receivedAt: new Date(now()).toISOString() };
      if (o.queue) await o.queue.enqueue(job); else await run(job).catch(e => o.telemetry.exception(e, { where: 'teams.run', correlationId }));
      return a.type === 'invoke' ? { status: 200, body: { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: 'Working on it…' } } : { status: 200 };
    },
    async worker(job) {
      try { await run(job); }
      catch (e) { o.telemetry.exception(e, { where: 'teams.worker', correlationId: job.correlationId }); }
    }
  };
}
