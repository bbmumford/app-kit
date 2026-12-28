// The agent's tools for one turn: the router's entries for this person.
//   - a READ runs at once (as the person; nothing changes);
//   - a change the agent may make at once (`act`: internal, no confirmation) runs at once too, is recorded, and says so
//     on a card (act and notify);
//   - every other change runs only from a plan card press (`propose`);
//   - once the conversation has read anything that may carry someone else's words (a read without `trustedOutput`, a
//     screenshot), nothing changes anything at once in it again: a change that would run at once is proposed on a card.
// Two ways to offer them, the agent's `toolContext`:
//   - 'full' (assistantTools): each read and each change that runs at once is a function with its full definition; the
//     other changes are lines in the prompt (catalogueLines) and in `propose`'s list;
//   - 'routed' (routedTools): the same five tools on every call (find_tools, describe_tools, use_tool, propose,
//     list_open_plans) and one line per tool of the skills the turn needs (toolLines), so the provider's prompt cache
//     stays warm and the context small; a tool's full definition comes when the model asks for it.
// Seeded from the hub assistant's tools.
import { nextIndex, type CardModel, type Caller, type Plan, type ToolEntry } from '@bbmumford/bot-contracts';
import { validate } from '@bbmumford/core';
import { words } from './context.js';
import { PLAN_LIMITS, type CapabilityPort, type EngineResult, type StepCall } from './engine.js';
import type { AgentTool, AgentToolResult } from './turn.js';

/** Runs at once: a read, or a change the agent may make at once (`act`) that needs no confirmation. In a shared chat a
 *  private tool never does: its done notice would show its input there, so it is proposed and its card goes to the
 *  person's own 1:1 chat. */
export const runsAtOnce = (e: ToolEntry, o: { shared?: boolean } = {}): boolean =>
  e.risk === 'read' || (e.autonomy === 'act' && e.confirm === 'none' && !(o.shared && e.private));

/** The lines the model sees for what it may propose; after a read of someone else's words, the changes that would
 *  otherwise run at once too. */
export function catalogueLines(entries: readonly ToolEntry[], o: { untrusted?: boolean; shared?: boolean } = {}): string {
  return entries.filter(e => e.risk !== 'read' && (o.untrusted || !runsAtOnce(e, o))).map(e =>
    `- ${e.id}: ${e.title}. ${e.description}${e.autonomy === 'shadow' ? ' (in trial: shown only)' : e.confirm !== 'none' ? ' (the person confirms on its card)' : ''}`).join('\n');
}

/** One line per tool ('routed'): its id and title; describe_tools gives the rest. */
export const toolLines = (entries: readonly ToolEntry[]): string => entries.map(e => `- ${e.id}: ${e.title}`).join('\n');

/** The card a change that ran at once posts (act and notify): its title and the input's plain values, none it redacts. */
export function doneNotice(e: ToolEntry, input: Record<string, unknown>): CardModel {
  const hidden = new Set((e.redact ?? []).map(p => p.replace(/^\//, '')));
  const props = (e.input.properties ?? {}) as Record<string, { title?: unknown }>;
  const label = (k: string) => (typeof props[k]?.title === 'string' && props[k]!.title ? String(props[k]!.title) : k.replace(/[_-]/g, ' '));
  const facts = Object.entries(input).filter(([k, v]) => !hidden.has(k) && v !== null && v !== undefined && typeof v !== 'object' && String(v).trim())
    .map(([k, v]) => ({ label: label(k), value: String(v).slice(0, 300) }));
  return { kind: 'notice', tone: 'done', title: e.title, facts };
}

export interface ToolDeps {
  entries: readonly ToolEntry[];
  caps: CapabilityPort;
  caller: Caller;
  propose(steps: StepCall[]): Promise<EngineResult>;
  openPlans(): Promise<Plan[]>;
  /** The plan was stored: post its card (the channel records where). A string replaces the closing line. */
  onPlan?(plan: Plan, superseded: Plan[]): Promise<void | string>;
  /** A change ran at once: audit it. */
  onDirect?(entry: ToolEntry, input: Record<string, unknown>, ok: boolean): Promise<void>;
  /** The owning app asked for a step-up while drafting. */
  onStepUp?(claims: string | null, reason: string): Promise<void>;
  /** The conversation has already read someone else's words (an earlier turn, a screenshot in this one). */
  untrusted?: boolean;
  /** The chat is shared (a channel, a group chat): a private tool doesn't run at once in it (runsAtOnce). */
  shared?: boolean;
  /** This turn read something that may carry someone else's words: the agent keeps that with the conversation. */
  onUntrusted?(): Promise<void>;
  /** A tool was used or described ('routed'): the agent keeps its skills for the next turn. */
  onTouched?(entry: ToolEntry): void;
}

/** The ways both offers share: a read, a change at once, a proposal, and the conversation's untrusted mark. */
function runner(d: ToolDeps) {
  let readSomething = d.untrusted === true;
  return {
    untrusted: () => readSomething,
    async read(e: ToolEntry, args: Record<string, unknown>): Promise<AgentToolResult> {
      const r = await d.caps.invoke(e.id, args, { caller: d.caller, idempotencyKey: `read:${e.id}` });
      if (!r.ok && r.refused?.code === 'step_up_required') await d.onStepUp?.(r.refused.claims ?? null, r.refused.reason);
      if (r.ok && !e.trustedOutput && !readSomething) { readSomething = true; await d.onUntrusted?.(); }
      return { data: r.ok ? r.output : { error: r.refused?.reason ?? r.error ?? 'it could not be read' }, ...(r.ok && r.card ? { card: r.card } : {}) };
    },
    async act(e: ToolEntry, args: Record<string, unknown>): Promise<AgentToolResult> {
      const r = await d.caps.invoke(e.id, args, { caller: d.caller, idempotencyKey: `act:${e.id}:${Date.now()}` });
      await d.onDirect?.(e, args, r.ok);
      return r.ok
        ? { data: { done: true, output: r.output ?? null }, memory: `[DONE ${e.id}: ${e.title}]`, card: doneNotice(e, args) }
        : { data: { error: r.refused?.reason ?? r.error ?? 'it failed' }, memory: `[FAILED ${e.id}: ${r.refused?.reason ?? r.error ?? 'it failed'}]` };
    },
    async propose(steps: StepCall[]): Promise<AgentToolResult> {
      const r = await d.propose(steps);
      if (r.stepUp) await d.onStepUp?.(r.stepUp.claims, r.stepUp.reason);
      if (r.error || !r.plan) return { data: { error: r.error }, terminal: false };          // nothing shown: the model explains
      const line = await d.onPlan?.(r.plan, r.superseded ?? []);
      return { data: r.data, reply: typeof line === 'string' ? line : `Here’s the card: ${r.plan.steps.length === 1 ? 'nothing happens until you press its button' : 'each step runs only when you press its button'}.` };
    }
  };
}

const PROPOSE_TEXT = 'The ONLY way to change anything that doesn\'t run at once. Propose one or more steps in the order they should run; the person checks and confirms each step on one card. Each step: { capability: <id from the list>, input: { … its input } }.';

function proposeTool(run: ReturnType<typeof runner>, ids: string[] | null): AgentTool {
  return {
    name: 'propose', terminal: true, trusted: true, description: PROPOSE_TEXT,
    input: { type: 'object', additionalProperties: false, required: ['steps'], properties: {
      steps: { type: 'array', minItems: 1, maxItems: PLAN_LIMITS.steps, items: { type: 'object', additionalProperties: false, required: ['capability', 'input'], properties: {
        capability: ids ? { enum: ids } : { type: 'string', minLength: 1, maxLength: 200 }, input: { type: 'object', additionalProperties: true } } } } } },
    run: args => run.propose((args.steps as StepCall[]) || [])
  };
}

function openPlansTool(d: ToolDeps): AgentTool {
  return {
    name: 'list_open_plans', trusted: true,
    description: 'Plans (proposed cards) in THIS chat that still have steps waiting, running, failed or unknown: check before proposing again.',
    input: { type: 'object', additionalProperties: false, properties: {} },
    async run() {
      const plans = await d.openPlans();
      return { data: plans.map(p => ({ plan: p.id, by: p.principalName, created: p.createdAt, next: nextIndex(p),
        steps: p.steps.map(s => `${s.state}: ${s.capability} '${s.card.summary}'${s.error ? `: ${s.error}` : ''}`) })) };
    }
  };
}

/** 'full': each read and each change that runs at once is a function; every change may also be proposed. */
export function assistantTools(d: ToolDeps): AgentTool[] {
  const run = runner(d);
  const tools: AgentTool[] = d.entries.filter(e => e.risk === 'read').map(e => ({
    name: e.fn, description: `${e.title}. ${e.description}`, input: e.input, run: args => run.read(e, args)
  }));
  // A change that runs at once is a function only while the conversation is trusted; once this turn reads someone
  // else's words, calling it puts it on a card instead (and that ends the turn, as propose does).
  if (!d.untrusted) {
    for (const e of d.entries.filter(x => x.risk !== 'read' && runsAtOnce(x, d))) {
      tools.push({
        name: e.fn, description: `${e.title}. ${e.description}`, input: e.input, terminal: true,
        async run(args) {
          if (run.untrusted()) return run.propose([{ capability: e.id, input: args }]);
          return { ...(await run.act(e, args)), terminal: false };
        }
      });
    }
  }
  const writes = d.entries.filter(e => e.risk !== 'read');
  if (!writes.length) return tools;
  tools.push(proposeTool(run, writes.map(e => e.id)), openPlansTool(d));
  return tools;
}

/** 'routed': the same five tools on every call, whatever the person may use; ids are opaque names. */
export function routedTools(d: ToolDeps): AgentTool[] {
  const run = runner(d);
  const byId = new Map(d.entries.map(e => [e.id, e]));
  const entryOf = (id: unknown): ToolEntry | null => (typeof id === 'string' ? byId.get(id) ?? d.entries.find(e => e.fn === id) ?? null : null);
  const notYours = (id: unknown) => `${String(id).slice(0, 200)} is not one of your tools.`;
  const how = (e: ToolEntry) => (e.risk === 'read' || (runsAtOnce(e, d) && !run.untrusted()) ? 'use_tool' : 'propose');
  return [
    {
      name: 'find_tools', trusted: true, uses: () => null,
      description: 'Search all of your tools by what they do when none of the listed ones fits: up to 10, one line each.',
      input: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 1, maxLength: 200 } } },
      async run(args) {
        const q = words(String(args.query));
        const hits = d.entries.map((e, i) => {
          const w = words(`${e.id.replace(/[/_]/g, ' ')} ${e.title} ${e.description}`);
          let n = 0; for (const x of q) if (w.has(x)) n++;
          return { e, n, i };
        }).filter(h => h.n > 0).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, 10);
        return { data: hits.length ? toolLines(hits.map(h => h.e)) : 'No tool matches that: say plainly what you can\'t do.' };
      }
    },
    {
      name: 'describe_tools', trusted: true, uses: () => null,
      description: 'The full description and input of up to 8 tools, by id, before you use or propose them.',
      input: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', maxLength: 200 } } } },
      async run(args) {
        return { data: (args.ids as unknown[]).map(id => {
          const e = entryOf(id);
          if (!e) return { id, error: notYours(id) };
          d.onTouched?.(e);
          return { id: e.id, title: e.title, description: e.description, input: e.input, how: how(e) };
        }) };
      }
    },
    {
      name: 'use_tool', uses: args => entryOf(args.id)?.id ?? String(args.id ?? ''),
      description: 'Run one tool now as the person: a read, or a change that runs at once (describe_tools says "how": use_tool). Its input must match the tool\'s input. Any other change: propose it.',
      input: { type: 'object', additionalProperties: false, required: ['id', 'input'], properties: { id: { type: 'string', minLength: 1, maxLength: 200 }, input: { type: 'object', additionalProperties: true } } },
      async run(args) {
        const e = entryOf(args.id);
        if (!e) return { data: { error: notYours(args.id) } };
        d.onTouched?.(e);
        const v = validate(e.input, args.input ?? {}, { coerce: true });
        if (!v.ok) return { data: { error: `Invalid input for ${e.id}: ${v.problems.map(p => `${p.path || '/'} ${p.message}`).join('; ')}`, input: e.input } };
        const input = (v.value ?? {}) as Record<string, unknown>;
        if (e.risk === 'read') return run.read(e, input);
        if (!runsAtOnce(e, d) || run.untrusted()) {
          return { data: { error: `${e.id} changes something and needs the person's confirmation here: propose it, as { capability: '${e.id}', input }.` } };
        }
        return run.act(e, input);
      }
    },
    proposeTool(run, null),
    openPlansTool(d)
  ];
}

/** One line per open plan for the prompt's dynamic tail. */
export const openPlanLines = (plans: readonly Plan[]): string[] =>
  plans.map(p => `- plan ${p.id} by ${p.principalName}: ${p.steps.map(s => `${s.state} ${s.capability}`).join(', ')}`);
