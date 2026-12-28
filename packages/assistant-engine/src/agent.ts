// An agent: the definitions (data), the tool router, the model, the plans and memory, put together for one turn from
// any channel. "The model may only read or propose; a person confirms; the engine executes, verifies and records."
//
// - Who: the turn's person (Entra object id), their roles and groups from the app's resolver. The agent's audience
//   must admit them; each tool source and skill has its own audience on top.
// - Guards before the model: the agent switched off, the per-person rate, and a PIN, password or code typed into chat
//   (refused, not stored, never sent to the model).
// - The turn: persona, rules and skill instructions from the definitions; the reasoning tier for multi-step asks.
// - Output is neutral (text, cards, citations, step-up) through `emit`; the channel renders it.
import type { Budgets, Caller, CardAction, CardInput, CardModel, ChannelKind, KitErrorCode, Plan, PlanOffer, StepSettlement, ToolSource, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import { friendlyMessage, agentPrincipal } from '@bbmumford/bot-contracts';
import { newId, type AuditSink, type ClaimStore, type KeyValueStore, type Telemetry } from '@bbmumford/core';
import { cancelPlan, propose, repairStale, runStep, settleStep, skipStep, type EngineEnv, type EngineResult, type PlanStore, type Turn } from './engine.js';
import type { DefinitionLoader } from './definitions.js';
import { routeSkills } from './context.js';
import { looksLikeSecret, type ConversationState, type MemoryStore } from './memory.js';
import { ModelError, type ChatMessage, type ModelPort } from './model.js';
import { fillTerms, needsPlanning, systemPrompt, trimHistory } from './prompt.js';
import { admits, createToolRouter, skillAdmits, type ToolRouter } from './router.js';
import { assistantTools, catalogueLines, openPlanLines, routedTools, toolLines } from './tools.js';
import { runTurn, TURN_TEXT, type TurnResult } from './turn.js';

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
  /** Buttons that open a one-step plan (`offer` / `quick`); without a store they can't be made. */
  offers?: KeyValueStore<PlanOffer>;
  /** Can this person be reached in their own 1:1 chat (private tools asked for in a shared chat)? Default: yes. */
  reachPrivately?(turn: TurnContext): Promise<boolean>;
  /** The images that travel with this message (screenshots), as data URLs the model can read; never stored. */
  images?(turn: TurnContext): Promise<{ dataUrl: string }[]>;
  /**
   * How a turn offers the person's tools to the model. 'full' (default): each read and each change that runs at once
   * as a function with its full definition, on every call. 'routed': only the tools of the skills the request needs
   * (context.ts), one line each, through the same five tools on every call (tools.ts routedTools).
   */
  toolContext?: 'full' | 'routed';
  /** 'routed': skills that always come along (small ones the agent needs everywhere, such as memory). */
  alwaysSkills?: string[];
  /** 'routed': the most skills one turn is routed to (default 2), carry-over and always-on skills apart. */
  maxSkills?: number;
}

export type Emit = (o: TurnOutput) => Promise<void>;

export interface AgentPress { verb: 'plan.run' | 'plan.skip' | 'plan.cancel' | 'plan.refresh'; planId: string; index?: number; typed?: string | null }

/** A button on one of the app's own cards that opens a one-step plan as whoever presses it. */
export interface OfferSpec {
  /** The tool's id in the router (`<source>/<tool>`). */
  capability: string;
  /** The fixed input. Inputs listed in `form` start from these values and are the only ones the presser may change. */
  input: Record<string, unknown>;
  title: string;
  /** The form's inputs (ids are input keys) and its submit button's title (default "Confirm"). */
  form?: { inputs: CardInput[]; submit?: string };
  style?: 'positive' | 'destructive';
  /** How long the button works (default 7 days). */
  ttlHours?: number;
}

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
  /** A button for one of the app's own cards (an alert's "Log a ticket"): the offer is kept; the button carries its id. */
  offer(spec: OfferSpec): Promise<CardAction>;
  /** That button pressed: a one-step plan drafted as the presser, from the offer and the form's values. The press was
   *  the confirmation, so a step at the `confirm` level runs at once; a typed or destructive one waits on its card. */
  quick(turn: TurnContext, p: { offer: string; values: Record<string, string> }, emit: Emit): Promise<EngineResult>;
  /** A background result for a step that read back "still running" (see `settleStep`): the plan to redraw, null when
   *  that step no longer waits, 'busy' when the press is still being recorded (try again later). */
  settle(planId: string, index: number, attempt: number, r: StepSettlement): Promise<Plan | null | 'busy'>;
}

const say = async (emit: Emit, text: string) => { await emit({ type: 'text', text, final: true }); await emit({ type: 'done', reply: text }); };

/** How long a turn on this channel may take: the channel's own limit, else the agent's. */
export function turnTimeoutFor(b: Pick<Budgets, 'turnTimeoutMs' | 'turnTimeoutMsByChannel'>, channel: ChannelKind): number {
  return b.turnTimeoutMsByChannel?.[channel] ?? b.turnTimeoutMs;
}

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
  // A conversation's state (memory.ts ConversationState): in the memory store when it keeps one, else in this process.
  const localState = new Map<string, ConversationState>();
  const stateKey = (conv: string, c: Caller) => `${key}:${conv}:${personKey(c)}`;
  async function stateOf(conv: string, c: Caller): Promise<ConversationState> {
    return o.memory.conversation ? o.memory.conversation(key, conv, personKey(c)) : localState.get(stateKey(conv, c)) ?? {};
  }
  async function keepState(conv: string, c: Caller, s: ConversationState): Promise<void> {
    if (o.memory.keepConversation) await o.memory.keepConversation(key, conv, personKey(c), s);
    else localState.set(stateKey(conv, c), s);
  }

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
  /** The audit line for a step a press ran (not for a press that ran nothing). */
  async function audited(turn: TurnContext, c: Caller, r: EngineResult, index: number) {
    const step = r.plan?.steps[index];
    if (!step || r.note !== null || r.data === 'already running' || r.data === 'attempt already taken' || !['done', 'unverified', 'failed', 'unknown'].includes(step.state)) return;
    await o.audit.write({ correlationId: turn.correlationId, who: `user:${personKey(c)}`, via: c.agent, roles: c.roles, op: step.capability,
      ...(step.target ? { target: step.target } : {}), decision: step.state === 'done' ? 'done' : step.state === 'unverified' ? 'unverified' : 'failed', ...(step.evidence ? { detail: step.evidence } : {}) });
  }

  return {
    key,
    router,
    caller,
    async respond(turn, emit) {
      const d = defs();
      const a = d.agentDefinition;
      const t0 = now();
      if (turn.event.type !== 'message') return null;
      const images = o.images ? await o.images(turn).catch(() => []) : [];
      const text = turn.event.text.trim() || (images.length ? '(sent a screenshot)' : '');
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
        const conv = turn.channel.conversationId;
        // Someone else's words already in the conversation (an earlier turn's read, this message's screenshot): nothing
        // that changes anything runs at once in it again.
        let state = await stateOf(conv, c);
        const untrusted = state.untrusted === true || images.length > 0;
        if (untrusted && !state.untrusted) { state = { ...state, untrusted: true }; await keepState(conv, c, state); }
        const routed = (o.toolContext ?? 'full') === 'routed'
          ? routeSkills({ skills, text, previous: [...history].reverse().find(m => m.role === 'user' && typeof m.content === 'string')?.content as string | undefined,
              recent: (state.recentSkills ?? []).flat(), ...(o.alwaysSkills ? { always: o.alwaysSkills } : {}), ...(o.maxSkills ? { max: o.maxSkills } : {}) })
          : null;
        const carried = routed ? skills.filter(s => routed.keys.includes(s.key)) : skills;
        const belongs = (x: { id: string; name: string }, of: typeof skills) => of.some(s => skillAdmits(x.id, x.name, s.tools));
        const hostNotes = [
          ...(turn.host.stepUp ? [] : ['this channel can’t confirm who someone is beyond sign-in: when a step needs that, the card offers “Open to confirm”, which opens the web chat.']),
          ...(turn.host.confirm ? [] : ['nothing can be confirmed here: a proposed change is sent as a link to confirm in Teams or the web chat.'])
        ];
        const system = systemPrompt({
          persona: fillTerms(a.persona, a.terms), name: a.title, rules: a.rules.map(r => fillTerms(r, a.terms)),
          skills: carried.map(s => ({ title: s.title, instructions: fillTerms(s.instructions, a.terms) })), catalogue: catalogueLines(port.entries, { untrusted, shared: turn.channel.shared }), hostNotes,
          ...(routed ? { routed: {
            tools: toolLines(port.entries.filter(x => belongs(x, carried))),
            otherSkills: skills.filter(s => !routed.keys.includes(s.key)).map(s => ({ title: s.title, ...(s.purpose ? { purpose: fillTerms(s.purpose, a.terms) } : {}) }))
          } } : {}),
          now: new Date(now()).toISOString(), timezone: turn.timezone ?? a.timezone,
          person: { name: nameOf(c), principal: `user:${personKey(c)}` }, openPlans: openPlanLines(open), notes: notes.map(n => n.text),
          extra: o.context ? await o.context(turn, c) : null
        });
        // The skills whose tools this turn used or described ('routed'): the next turns carry them too.
        const touched = new Set<string>();
        // A private tool asked for in a shared chat: its card goes to the person's 1:1 chat, or it isn't drafted at all.
        const isPrivate = (plan: { steps: { capability: string }[] }) => turn.channel.shared && plan.steps.some(s => port.entries.find(x => x.id === s.capability)?.private);
        const tools = (routed ? routedTools : assistantTools)({
          entries: port.entries, caps: port, caller: c, untrusted, shared: turn.channel.shared,
          onUntrusted: async () => { state = { ...state, untrusted: true }; await keepState(conv, c, state); },
          onTouched: entry => { for (const s of skills) if (skillAdmits(entry.id, entry.name, s.tools)) touched.add(s.key); },
          propose: async steps => {
            if (isPrivate({ steps: (Array.isArray(steps) ? steps : []).map(s => ({ capability: String(s?.capability ?? '') })) }) && o.reachPrivately && !(await o.reachPrivately(turn))) {
              return { plan: null, note: null, error: 'That is drafted only in the person\'s own 1:1 chat with you, and they have none yet: tell them to message you 1:1 once, then ask again. Nothing was drafted.' };
            }
            const r = await propose(e, t, steps);
            if (r.plan && isPrivate(r.plan)) r.data = `${String(r.data ?? '')} The card went to the person's own 1:1 chat with you, not this shared chat: say so in one line.`;
            return r;
          },
          openPlans: () => o.plans.openPlans(a.key, turn.channel.conversationId),
          onPlan: async plan => {
            const priv = isPrivate(plan);
            await emit({ type: 'card', card: { kind: 'plan', plan } as CardModel, key: `plan:${plan.id}`, ...(priv ? { private: true } : {}) });
            return priv ? 'I’ve put the card in our 1:1 chat: nothing happens until you press its button there.' : undefined;
          },
          onDirect: async (entry, _input, ok) => { await o.audit.write({ correlationId: turn.correlationId, who: `user:${personKey(c)}`, via: c.agent, roles: c.roles, op: entry.id, decision: ok ? 'done' : 'failed' }); },
          onStepUp: async (claims, reason) => { await emit({ type: 'stepUp', claims: claims ?? '', reason }); }
        });
        // The turn's time: at the deadline the model call in flight is abandoned and no further step starts (a tool already
        // running finishes: a confirmed write is never cut off).
        const clock = new AbortController();
        const timer = setTimeout(() => clock.abort(), turnTimeoutFor(a.budgets, turn.channel.kind));
        const r = await runTurn({
          model: o.model, tier: needsPlanning(text) && a.model.reasoning ? 'reasoning' : 'chat', maxTokens: a.model.maxTokens ?? 1500,
          ...(a.model.temperature !== undefined ? { temperature: a.model.temperature } : {}), ...(a.model.effort !== undefined ? { effort: a.model.effort } : {}),
          system, history: trimHistory(history as ChatMessage[], a.memory.maxChars), tools, maxRounds: a.budgets.maxRounds, maxToolCallsPerRound: a.budgets.maxToolCallsPerRound,
          emit, memory: (role, line) => o.memory.append(a.key, turn.channel.conversationId, personKey(c), [{ role, content: line }]),
          metric: (name, data) => o.telemetry.event(name, { agent: a.key, correlationId: turn.correlationId, ...data }),
          signal: clock.signal, timedOutText: turn.channel.kind === 'teams' ? TURN_TEXT.timedOutInTeams : TURN_TEXT.timedOut
        }, text, images).finally(() => clearTimeout(timer));
        if (routed) { state = { ...state, recentSkills: [...(state.recentSkills ?? []).slice(-1), [...touched]] }; await keepState(conv, c, state); }
        if (r.citations.length) await emit({ type: 'citations', citations: r.citations });
        if (r.reply) await emit({ type: 'text', text: r.reply, final: true });
        await emit({ type: 'done', reply: r.reply });
        o.telemetry.event('agent.turn', { agent: key, channel: turn.channel.kind, outcome: r.timedOut ? 'timeout' : 'answered', rounds: r.rounds, tools: r.calls.length, cards: r.cards, ms: now() - t0, bundle: d.version, correlationId: turn.correlationId });
        return r;
      } catch (err) {
        const code: KitErrorCode = err instanceof ModelError ? (err.code === 'model_refused' ? 'model_unavailable' : err.code) : 'internal';
        if (code === 'internal') o.telemetry.exception(err, { where: 'agent.respond', correlationId: turn.correlationId });
        o.telemetry.event('agent.turn', { agent: key, outcome: 'failed', code, ms: now() - t0, correlationId: turn.correlationId });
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
      else r = await runStep(e, t, { planId: p.planId, index: p.index ?? -1, ...(p.typed !== undefined ? { typed: p.typed } : {}),
        onRunning: plan => emit({ type: 'card', card: { kind: 'plan', plan }, key: `plan:${plan.id}` }) });  // the buttons go at once
      if (r.notProposer) { if (r.note) await emit({ type: 'text', text: r.note, final: true }); }
      else if (r.plan) {
        await emit({ type: 'card', card: { kind: 'plan', plan: r.plan, ...(r.note ? { note: r.note } : {}) }, key: `plan:${r.plan.id}` });
        if (p.verb === 'plan.run' && p.index !== undefined) await audited(turn, c, r, p.index);
      } else if (r.note) await emit({ type: 'text', text: r.note, final: true });
      if (r.stepUp) await emit({ type: 'stepUp', claims: r.stepUp.claims ?? '', reason: r.stepUp.reason });
      await emit({ type: 'done', reply: null });
      return r;
    },
    async offer(spec) {
      if (!o.offers) throw new Error('This agent has no store for card buttons (offers).');
      const id = newId('offer');
      const inputs = (spec.form?.inputs ?? []).map(i => ({ ...i, ...(i.value === undefined && spec.input[i.id] !== undefined && spec.input[i.id] !== null ? { value: String(spec.input[i.id]) } : {}) }));
      const off: PlanOffer = { id, capability: spec.capability, input: { ...spec.input }, fields: inputs.map(i => i.id), expiresAt: new Date(now() + (spec.ttlHours ?? 168) * 3_600_000).toISOString() };
      await o.offers.put(id, off);
      return { title: spec.title, verb: 'plan.quick', data: { offer: id }, ...(spec.style ? { style: spec.style } : {}), form: { inputs, submit: spec.form?.submit ?? 'Confirm' } };
    },
    async quick(turn, p, emit) {
      const a = defs().agentDefinition;
      const stop = async (text: string): Promise<EngineResult> => { await emit({ type: 'text', text, final: true }); await emit({ type: 'done', reply: null }); return { plan: null, note: text }; };
      const off = o.offers ? (await o.offers.get(String(p.offer)))?.value ?? null : null;
      if (!off || Date.parse(off.expiresAt) < now()) return stop('That button has expired: ask me instead.');
      if (!a.enabled) return stop(errorText('disabled', turn.correlationId));
      const c = await caller(turn);
      if (!c.person || !admits(a.audience, c)) return stop("That button isn't available to you.");
      const input = { ...off.input };
      for (const k of off.fields) {                     // an emptied field is left out (optional fields stay unset)
        if (typeof p.values[k] !== 'string') continue;
        const v = p.values[k]!.trim();
        if (v) input[k] = v; else delete input[k];
      }
      const port = await router.port(c);
      const e = env(turn, c, port);
      const t: Turn = { caller: c, name: nameOf(c), agent: a.key, conversationId: turn.channel.conversationId };
      const made = await propose(e, t, [{ capability: off.capability, input }]);
      if (!made.plan) return stop(`That didn't go through: ${made.error ?? 'it was refused'}.`);
      const step = made.plan.steps[0]!;
      const info = port.info(off.capability);
      let r: EngineResult = made;
      if (step.confirm === 'confirm' && !step.shadow && info?.risk !== 'destructive') {
        await emit({ type: 'card', card: { kind: 'plan', plan: made.plan, busy: 0 }, key: `plan:${made.plan.id}` });
        r = await runStep(e, t, { planId: made.plan.id, index: 0 });
        if (r.plan) await audited(turn, c, r, 0);
      }
      if (r.plan) await emit({ type: 'card', card: { kind: 'plan', plan: r.plan, ...(r.note ? { note: r.note } : {}) }, key: `plan:${r.plan.id}` });
      else if (r.note) await emit({ type: 'text', text: r.note, final: true });
      if (r.stepUp) await emit({ type: 'stepUp', claims: r.stepUp.claims ?? '', reason: r.stepUp.reason });
      await emit({ type: 'done', reply: null });
      return r;
    },
    async settle(planId, index, attempt, result) {
      const plan = await o.plans.get(planId);
      if (!plan) return null;
      const oid = plan.principal.replace(/^user:/, '');
      const caps = { info: () => null, prepare: async () => ({ ok: false }), invoke: async () => ({ ok: false }) };
      const r = await settleStep({ store: o.plans, caps, now, newId: () => newId('plan'), ttlHours: o.ttlHours ?? 24, staleMinutes: o.staleMinutes ?? 5,
        memory: line => o.memory.append(plan.agent, plan.conversationId, oid, [{ role: 'system', content: line }]),
        metric: (name, data) => o.telemetry.event(name, { agent: plan.agent, ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v as string])) }) },
      planId, index, attempt, result);
      if (r && r !== 'busy') {
        const s = r.steps[index]!;
        await o.audit.write({ correlationId: `settle:${planId}`, who: plan.principal, via: agentPrincipal(key), roles: [], op: s.capability, ...(s.target ? { target: s.target } : {}),
          decision: s.state === 'done' ? 'done' : s.state === 'unverified' ? 'unverified' : 'failed', ...(s.evidence ? { detail: s.evidence } : {}) });
      }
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
