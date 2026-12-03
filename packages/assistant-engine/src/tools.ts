// The agent's tools for one turn: the router's entries for this person.
//   - a READ tool is a function the model calls directly (as the person; nothing changes);
//   - an `act` write (internal, no confirmation: a note to self, a preference) is called directly too, and recorded;
//   - every other write is never a function: it is a line in `propose`'s list, and runs only from a plan card press;
//   - `propose` and `list_open_plans` when there is anything to propose.
// Seeded from the hub assistant's tools.
import { nextIndex, type Caller, type Plan, type ToolEntry } from '@bbmumford/bot-contracts';
import { PLAN_LIMITS, type CapabilityPort, type EngineResult, type StepCall } from './engine.js';
import type { AgentTool } from './turn.js';

/** The lines the model sees for what it may propose. */
export function catalogueLines(entries: readonly ToolEntry[]): string {
  return entries.filter(e => e.risk !== 'read' && e.autonomy !== 'act').map(e =>
    `- ${e.id}: ${e.title}. ${e.description}${e.autonomy === 'shadow' ? ' (in trial: shown only)' : e.confirm !== 'none' ? ' (the person confirms on its card)' : ''}`).join('\n');
}

export interface ToolDeps {
  entries: readonly ToolEntry[];
  caps: CapabilityPort;
  caller: Caller;
  propose(steps: StepCall[]): Promise<EngineResult>;
  openPlans(): Promise<Plan[]>;
  /** The plan was stored: post its card (the channel records where). A string replaces the closing line. */
  onPlan?(plan: Plan, superseded: Plan[]): Promise<void | string>;
  /** A direct write ran: audit it. */
  onDirect?(entry: ToolEntry, input: Record<string, unknown>, ok: boolean): Promise<void>;
  /** The owning app asked for a step-up while drafting. */
  onStepUp?(claims: string | null, reason: string): Promise<void>;
}

export function assistantTools(d: ToolDeps): AgentTool[] {
  const direct = d.entries.filter(e => e.risk === 'read' || (e.autonomy === 'act' && e.confirm === 'none'));
  const tools: AgentTool[] = direct.map(e => ({
    name: e.fn, description: `${e.title}. ${e.description}`, input: e.input,
    async run(args) {
      if (e.risk === 'read') {
        const r = await d.caps.invoke(e.id, args, { caller: d.caller, idempotencyKey: `read:${e.id}` });
        if (!r.ok && r.refused?.code === 'step_up_required') await d.onStepUp?.(r.refused.claims ?? null, r.refused.reason);
        return { data: r.ok ? r.output : { error: r.refused?.reason ?? r.error ?? 'it could not be read' }, ...(r.ok && r.card ? { card: r.card } : {}) };
      }
      const r = await d.caps.invoke(e.id, args, { caller: d.caller, idempotencyKey: `act:${e.id}:${Date.now()}` });
      await d.onDirect?.(e, args, r.ok);
      return { data: r.ok ? { done: true, output: r.output ?? null } : { error: r.refused?.reason ?? r.error ?? 'it failed' },
        memory: r.ok ? `[DONE ${e.id}: ${e.title}]` : `[FAILED ${e.id}: ${r.refused?.reason ?? r.error ?? 'it failed'}]` };
    }
  }));
  const writes = d.entries.filter(e => e.risk !== 'read' && !direct.includes(e));
  if (!writes.length) return tools;
  tools.push({
    name: 'propose', terminal: true, trusted: true,
    description: 'The ONLY way to change anything. Propose one or more steps in the order they should run; the person checks and confirms each step on one card. Each step: { capability: <id from the list>, input: { … its input } }.',
    input: { type: 'object', additionalProperties: false, required: ['steps'], properties: {
      steps: { type: 'array', minItems: 1, maxItems: PLAN_LIMITS.steps, items: { type: 'object', additionalProperties: false, required: ['capability', 'input'], properties: {
        capability: { enum: writes.map(c => c.id) }, input: { type: 'object', additionalProperties: true } } } } } },
    async run(args) {
      const r = await d.propose((args.steps as StepCall[]) || []);
      if (r.stepUp) await d.onStepUp?.(r.stepUp.claims, r.stepUp.reason);
      if (r.error || !r.plan) return { data: { error: r.error }, terminal: false };          // nothing shown: the model explains
      const line = await d.onPlan?.(r.plan, r.superseded ?? []);
      return { data: r.data, reply: typeof line === 'string' ? line : `Here’s the card: ${r.plan.steps.length === 1 ? 'nothing happens until you press its button' : 'each step runs only when you press its button'}.` };
    }
  });
  tools.push({
    name: 'list_open_plans', trusted: true,
    description: 'Plans (proposed cards) in THIS chat that still have steps waiting, running, failed or unknown: check before proposing again.',
    input: { type: 'object', additionalProperties: false, properties: {} },
    async run() {
      const plans = await d.openPlans();
      return { data: plans.map(p => ({ plan: p.id, by: p.principalName, created: p.createdAt, next: nextIndex(p),
        steps: p.steps.map(s => `${s.state}: ${s.capability} '${s.card.summary}'${s.error ? `: ${s.error}` : ''}`) })) };
    }
  });
  return tools;
}

/** One line per open plan for the prompt's dynamic tail. */
export const openPlanLines = (plans: readonly Plan[]): string[] =>
  plans.map(p => `- plan ${p.id} by ${p.principalName}: ${p.steps.map(s => `${s.state} ${s.capability}`).join(', ')}`);
