// The web chat channel (in a host app: the hub's panel, The Yard's chat). The host app's server swaps the person's
// token for the agent's `Agent.Chat` scope (rule 5) and calls this API with it; the token is checked the one way
// (rule 6: tenant, delegated, scope, calling app) and becomes the person's assertion for every tool the agent calls on
// their behalf. Replies stream as NDJSON events the chat component draws. Web chat can confirm and can step up: a
// claims challenge from an app goes back to the browser, which signs in again with those claims and presses again.
import type { ChannelRef, ConversationId, EntraObjectId, HostAbilities, TenantId, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import { toWebView } from '@bbmumford/bot-cards';
import { newId, type DelegatedPerson, type DelegatedRefusal, type Telemetry } from '@bbmumford/core';
import type { ChannelAgent, PlanVerb } from './teams.js';

export interface WebChatRequest { conversationId?: string; text?: string; action?: { verb: string; plan?: string; step?: number; typed?: string; offer?: string; values?: Record<string, string> } }
export interface WebChatResponse { status: number; headers: Record<string, string>; events: AsyncIterable<string> | null; body?: unknown }

export interface WebChannelOptions {
  connection: string;
  /** The delegated-token check for the agent's chat scope (verifyDelegatedToken with the host apps on the allow-list). */
  authenticate(headers: Record<string, string | undefined>): Promise<{ ok: true; person: DelegatedPerson } | { ok: false; reason: DelegatedRefusal | string }>;
  agent: ChannelAgent;
  telemetry: Telemetry;
  timezone?: string;
  now?: () => number;
  maxText?: number;
}

const HOST: HostAbilities = { confirm: true, stepUp: true, cards: true, stream: true };
const ID = /^[A-Za-z0-9_-]{6,64}$/;

/** One event as a line: card events carry the web view model, never the raw card. */
export function webEvent(o: TurnOutput): Record<string, unknown> {
  return o.type === 'card' ? { type: 'card', key: o.key ?? null, card: toWebView(o.card) } : { ...o };
}

export function createWebChannel(o: WebChannelOptions) {
  const now = o.now ?? Date.now;
  return {
    async http(req: { headers: Record<string, string | undefined>; body: unknown }): Promise<WebChatResponse> {
      const auth = await o.authenticate(req.headers);
      if (!auth.ok) {
        o.telemetry.event('channel.activity', { channel: 'web', outcome: 'refused', reason: auth.reason });
        return { status: 401, headers: {}, events: null, body: { error: 'unauthorized' } };
      }
      const b = (req.body ?? {}) as WebChatRequest;
      const conv = b.conversationId && ID.test(b.conversationId) ? b.conversationId : newId('web', 9);
      const text = typeof b.text === 'string' ? b.text.slice(0, o.maxText ?? 8000) : '';
      if (!text.trim() && !b.action) return { status: 400, headers: {}, events: null, body: { error: 'text or action required' } };
      const p = auth.person;
      const channel: ChannelRef = { kind: 'web', connection: o.connection, conversationId: `${p.oid}:${conv}` as ConversationId, conversationKind: 'personal', shared: false };
      const token = p.token;
      const turn: TurnContext = {
        correlationId: newId('cid', 9), turnId: newId('turn', 9), channel, host: HOST,
        from: { tenantId: p.tid as TenantId, oid: p.oid as EntraObjectId, ...(p.name ? { name: p.name } : {}) },
        assertion: async () => token, ...(o.timezone ? { timezone: o.timezone } : {}),
        event: b.action ? { type: 'action', verb: String(b.action.verb), data: { plan: b.action.plan, step: b.action.step, ...(b.action.typed ? { typed: b.action.typed } : {}) } }
          : { type: 'message', text, attachments: [], mentionedAgent: true },
        receivedAt: new Date(now()).toISOString()
      };
      o.telemetry.event('channel.activity', { channel: 'web', outcome: 'accepted', correlationId: turn.correlationId });
      const queue: string[] = [];
      const signal: { wake: (() => void) | null; finished: boolean } = { wake: null, finished: false };
      const emit = async (e: TurnOutput) => { queue.push(JSON.stringify(webEvent(e))); signal.wake?.(); };
      const work = (async () => {
        try {
          if (b.action) {
            const a = b.action;
            if (a.verb === 'plan.quick' && typeof a.offer === 'string' && o.agent.quick) {
              const values = Object.fromEntries(Object.entries(a.values ?? {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v).slice(0, 6000)]));
              await o.agent.quick(turn, { offer: a.offer, values }, emit);
            } else if (!a.verb.startsWith('plan.') || typeof a.plan !== 'string') await emit({ type: 'text', text: "That isn't something I can do here.", final: true });
            else await o.agent.press(turn, { verb: a.verb as PlanVerb, planId: a.plan, ...(typeof a.step === 'number' ? { index: a.step } : {}), ...(a.typed ? { typed: a.typed } : {}) }, emit);
          } else await o.agent.respond(turn, emit);
        } catch (e) {
          o.telemetry.exception(e, { where: 'web.turn', correlationId: turn.correlationId });
          await emit({ type: 'text', text: `Something went wrong on my side. Reference: ${turn.correlationId}.`, final: true });
        } finally {
          queue.push(JSON.stringify({ type: 'end', conversationId: conv, correlationId: turn.correlationId }));
          signal.finished = true; signal.wake?.();
        }
      })();
      async function* events(): AsyncIterable<string> {
        for (;;) {
          while (queue.length) yield `${queue.shift()}\n`;
          if (signal.finished) break;
          await new Promise<void>(r => { signal.wake = r; if (queue.length || signal.finished) r(); });
          signal.wake = null;
        }
        await work;
      }
      return { status: 200, headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-conversation-id': conv }, events: events() };
    }
  };
}
