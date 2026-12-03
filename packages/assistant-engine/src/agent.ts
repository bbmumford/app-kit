// An agent: the definitions (data), the tool router, the model, the plans and memory, put together for one turn from
// any channel. "The model may only read or propose; a person confirms; the engine executes, verifies and records."
//
// - Who: the turn's person (Entra object id), their roles and groups from the app's resolver. The agent's audience
//   must admit them; each tool source and skill has its own audience on top.
// - Guards before the model: the agent switched off, the per-person rate, and a PIN, password or code typed into chat
//   (refused, not stored, never sent to the model).
// - The turn: persona, rules and skill instructions from the definitions; the reasoning tier for multi-step asks.
// - Output is neutral (text, cards, citations, step-up) through `emit`; the channel renders it.
import type { Caller, CardModel, KitErrorCode, Plan, ToolSource, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import { friendlyMessage, agentPrincipal } from '@bbmumford/bot-contracts';
import { newId, type AuditSink, type ClaimStore, type Telemetry } from '@bbmumford/core';
import { cancelPlan, propose, repairStale, runStep, skipStep, type EngineEnv, type EngineResult, type PlanStore, type Turn } from './engine.js';
import type { DefinitionLoader } from './definitions.js';
import { looksLikeSecret, type MemoryStore } from './memory.js';
import { ModelError, type ChatMessage, type ModelPort } from './model.js';
import { fillTerms, needsPlanning, systemPrompt, trimHistory } from './prompt.js';
import { admits, createToolRouter, type ToolRouter } from './router.js';
import { assistantTools, catalogueLines, openPlanLines } from './tools.js';
import { runTurn, type TurnResult } from './turn.js';

/** The person's roles and groups for the agent's own policy, and the name and e-mail a channel didn't carry (display and
 *  mail only: never an identity decision). */
export interface WhoResolver { resolve(turn: TurnContext): Promise<{ roles: string[]; groups: string[]; name?: string; email?: string }> }

export interface AgentOptions {
  definitions: Pick<DefinitionLoader, 'current'>;
  /** Tool sources by connection key (MCP servers, packs, the agent's own actions). */
  sources: ReadonlyMap<string, ToolSource>;
  model: ModelPort;
  plans: PlanStore;
  memory: MemoryStore;
  who: WhoResolver;
  claims: ClaimStore;
  telemetry: Telemetry;
  audit: AuditSink;
  now?: () => number;
  /** Plan lifetime (default 24 h) and when a running step counts as cut off (default 5 min). */
  ttlHours?: number;
  staleMinutes?: number;
  /** Extra dynamic context for the prompt (open items, the person's queue size …). */
  context?(turn: TurnContext, caller: Caller): Promise<string | null>;
}

export type Emit = (o: TurnOutput) => Promise<void>;

export interface AgentPress { verb: 'plan.run' | 'plan.skip' | 'plan.cancel' | 'plan.refresh'; planId: string; index?: number; typed?: string | null }

export interface Agent {
  readonly key: string;
  router: ToolRouter;
  /** A message: one turn. Never throws: failures become a friendly message (with the turn's reference). */
  respond(turn: TurnContext, emit: Emit): Promise<TurnResult | null>;
  /** A card press or a web action on a plan. Emits the updated card (or a private note for someone else's plan). */
  press(turn: TurnContext, p: AgentPress, emit: Emit): Promise<EngineResult>;
  /** Timer: running steps cut off become unknown; returns the plans whose cards need redrawing. */
  repairStale(): Promise<Plan[]>;
  caller(turn: TurnContext): Promise<Caller>;
}

const say = async (emit: Emit, text: string) => { await emit({ type: 'text', text, final: true }); await emit({ type: 'done', reply: text }); };

export function createAgent(o: AgentOptions): Agent {
  const now = o.now ?? Date.now;
  const defs = () => o.definitions.current().bundle;
  const key = defs().agent;
  const router = createToolRouter({ definitions: () => ({ agent: defs().agentDefinition, skills: defs().skills }), sources: o.sources });

  async function caller(turn: TurnContext): Promise<Caller> {
    const w: Awaited<ReturnType<WhoResolver['resolve']>> = turn.from ? await o.who.resolve(turn) : { roles: [], groups: [] };
    return {
      person: turn.from ? { ...turn.from, ...(w.name && !turn.from.name ? { name: w.name } : {}), ...(w.email && !turn.from.email ? { email: w.email.toLowerCase() } : {}) } : null,
      agent: agentPrincipal(key),
      ...(turn.assertion ? { assertion: turn.assertion } : {}), roles: w.roles, groups: w.groups,
      channel: turn.channel.kind, conversationId: turn.channel.conversationId, correlationId: turn.correlationId
    };
  }
  const personKey = (c: Caller) => (c.person ? String(c.person.oid).toLowerCase() : 'none');
  const nameOf = (c: Caller) => c.person?.name ?? 'someone';

  function env(turn: TurnContext, c: Caller, caps: EngineEnv['caps']): EngineEnv {
    const a = defs().agentDefinition;
    return {
      store: o.plans, caps, now, newId: () => newId('plan'), ttlHours: o.ttlHours ?? 24, staleMinutes: o.staleMinutes ?? 5, bundleVersion: defs().version,
      memory: line => o.memory.append(a.key, turn.channel.conversationId, personKey(c), [{ role: 'system', content: line }]),
      metric: (name, data) => o.telemetry.event(name, { agent: a.key, correlationId: turn.correlationId, ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v as string])) })
    };
  }
  async function rateOk(c: Caller, perMinute: number): Promise<boolean> {
    const minute = Math.floor(now() / 60_000);
    for (let n = 1; n <= perMinute; n++) if (await o.claims.claim(`rate:${key}:${personKey(c)}:${minute}:${n}`, 120)) return true;
    return false;
  }
  const errorText = (code: KitErrorCode, cid: string) => friendlyMessage(code, cid);

  return {
    key,
    router,
    caller,
    async respond(turn, emit) {
      const d = defs();
      const a = d.agentDefinition;
      const t0 = now();
      if (turn.event.type !== 'message') return null;
      const text = turn.event.text.trim();
      try {
        if (!a.enabled) { await say(emit, errorText('disabled', turn.correlationId)); return null; }
        const c = await caller(turn);
        if (!c.person || !admits(a.audience, c)) { await say(emit, errorText('not_permitted', turn.correlationId)); o.telemetry.event('agent.turn', { agent: key, outcome: 'refused', reason: 'audience' }); return null; }
        if (!(await rateOk(c, a.budgets.perPersonPerMinute))) { await say(emit, 'You’re going faster than I can keep up with. Give me a minute and ask again.'); return null; }
        if (looksLikeSecret(text)) {
          await o.memory.append(a.key, turn.channel.conversationId, personKey(c), [{ role: 'user', content: text }]);   // stored withheld
          await say(emit, 'Please don’t type a PIN, password or code into a chat. I haven’t kept it. If it’s real, change it now, and I can help with the rest.');
          o.telemetry.event('agent.turn', { agent: key, outcome: 'refused', reason: 'secret_in_chat' });
          return null;
        }
        const port = await router.port(c);
        const e = env(turn, c, port);
        const t: Turn = { caller: c, name: nameOf(c), agent: a.key, conversationId: turn.channel.conversationId };
        const [history, notes, open] = await Promise.all([
          o.memory.history(a.key, turn.channel.conversationId, personKey(c), { maxRows: a.memory.maxRows, maxChars: a.memory.maxChars, maxAgeDays: a.memory.conversationDays }),
          o.memory.notes(a.key, personKey(c)), o.plans.openPlans(a.key, turn.channel.conversationId)
        ]);
        const skills = router.skillsFor(c);
        const hostNotes = [
          ...(turn.host.stepUp ? [] : ['this channel can’t confirm who someone is beyond sign-in: when a step needs that, the card offers “Open to confirm”, which opens the web chat.']),
          ...(turn.host.confirm ? [] : ['nothing can be confirmed here: a proposed change is sent as a link to confirm in Teams or the web chat.'])
        ];
        const system = systemPrompt({
          persona: fillTerms(a.persona, a.terms), name: a.title, rules: a.rules.map(r => fillTerms(r, a.terms)),
          skills: skills.map(s => ({ title: s.title, instructions: fillTerms(s.instructions, a.terms) })), catalogue: catalogueLines(port.entries), hostNotes,
          now: new Date(now()).toISOString(), timezone: turn.timezone ?? a.timezone,
          person: { name: nameOf(c), principal: `user:${personKey(c)}` }, openPlans: openPlanLines(open), notes: notes.map(n => n.text),
          extra: o.context ? await o.context(turn, c) : null
        });
        const tools = assistantTools({
          entries: port.entries, caps: port, caller: c,
          propose: steps => propose(e, t, steps), openPlans: () => o.plans.openPlans(a.key, turn.channel.conversationId),
          onPlan: async plan => { await emit({ type: 'card', card: { kind: 'plan', plan } as CardModel, key: `plan:${plan.id}` }); },
          onDirect: async (entry, _input, ok) => { await o.audit.write({ correlationId: turn.correlationId, who: `user:${personKey(c)}`, via: c.agent, roles: c.roles, op: entry.id, decision: ok ? 'done' : 'failed' }); },
          onStepUp: async (claims, reason) => { await emit({ type: 'stepUp', claims: claims ?? '', reason }); }
        });
        const r = await runTurn({
          model: o.model, tier: needsPlanning(text) && a.model.reasoning ? 'reasoning' : 'chat', maxTokens: a.model.maxTokens ?? 1500,
          ...(a.model.temperature !== undefined ? { temperature: a.model.temperature } : {}), ...(a.model.effort !== undefined ? { effort: a.model.effort } : {}),
          system, history: trimHistory(history as ChatMessage[], a.memory.maxChars), tools, maxRounds: a.budgets.maxRounds, maxToolCallsPerRound: a.budgets.maxToolCallsPerRound,
          emit, memory: (role, line) => o.memory.append(a.key, turn.channel.conversationId, personKey(c), [{ role, content: line }]),
          metric: (name, data) => o.telemetry.event(name, { agent: a.key, correlationId: turn.correlationId, ...data })
        }, text);
        if (r.citations.length) await emit({ type: 'citations', citations: r.citations });
        if (r.reply) await emit({ type: 'text', text: r.reply, final: true });
        await emit({ type: 'done', reply: r.reply });
        o.telemetry.event('agent.turn', { agent: key, channel: turn.channel.kind, outcome: 'answered', rounds: r.rounds, tools: r.calls.length, cards: r.cards, ms: now() - t0, bundle: d.version });
        return r;
      } catch (err) {
        const code: KitErrorCode = err instanceof ModelError ? (err.code === 'model_refused' ? 'model_unavailable' : err.code) : 'internal';
        if (code === 'internal') o.telemetry.exception(err, { where: 'agent.respond', correlationId: turn.correlationId });
        o.telemetry.event('agent.turn', { agent: key, outcome: 'failed', code, ms: now() - t0 });
        await say(emit, errorText(code, turn.correlationId));
        return null;
      }
    },
    async press(turn, p, emit) {
      const a = defs().agentDefinition;
      const c = await caller(turn);
      const port = await router.port(c);
      const e = env(turn, c, port);
      const t: Turn = { caller: c, name: nameOf(c), agent: a.key, conversationId: turn.channel.conversationId };
      let r: EngineResult;
      if (p.verb === 'plan.refresh') { const plan = await o.plans.get(p.planId); r = { plan, note: null }; }
      else if (p.verb === 'plan.skip') r = await skipStep(e, t, p.planId, p.index ?? -1);
      else if (p.verb === 'plan.cancel') r = await cancelPlan(e, t, p.planId);
      else r = await runStep(e, t, { planId: p.planId, index: p.index ?? -1, ...(p.typed !== undefined ? { typed: p.typed } : {}) });
      if (r.notProposer) { if (r.note) await emit({ type: 'text', text: r.note, final: true }); }
      else if (r.plan) {
        await emit({ type: 'card', card: { kind: 'plan', plan: r.plan, ...(r.note ? { note: r.note } : {}) }, key: `plan:${r.plan.id}` });
        const step = p.index !== undefined ? r.plan.steps[p.index] : undefined;
        if (p.verb === 'plan.run' && step && r.note === null && r.data !== 'already running' && r.data !== 'attempt already taken'
          && ['done', 'unverified', 'failed', 'unknown'].includes(step.state)) {
          await o.audit.write({ correlationId: turn.correlationId, who: `user:${personKey(c)}`, via: c.agent, roles: c.roles, op: step.capability,
            ...(step.target ? { target: step.target } : {}), decision: step.state === 'done' ? 'done' : step.state === 'unverified' ? 'unverified' : 'failed', ...(step.evidence ? { detail: step.evidence } : {}) });
        }
      } else if (r.note) await emit({ type: 'text', text: r.note, final: true });
      if (r.stepUp) await emit({ type: 'stepUp', claims: r.stepUp.claims ?? '', reason: r.stepUp.reason });
      await emit({ type: 'done', reply: null });
      return r;
    },
    async repairStale() {
      if (!o.plans.running) return [];
      const plans = await o.plans.running();
      const caps = { info: () => null, prepare: async () => ({ ok: false }), invoke: async () => ({ ok: false }) };
      return repairStale({ store: o.plans, caps, now, newId: () => newId('plan'), ttlHours: o.ttlHours ?? 24, staleMinutes: o.staleMinutes ?? 5,
        memory: async () => undefined, metric: () => undefined }, plans);
    }
  };
}
