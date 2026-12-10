// The plans: every write an agent drafts is a tool call run through the owning app, as the person who asked, only when
// that person presses the step's button. The model drafts content and picks tools; this module enforces the rest.
// Seeded from the hub assistant's engine (the same rules, the same lock keys and states), with the read-back added.
// Pure: the store, the tools, the clock and memory are injected. Tested in test/engine.test.ts.
//
//   PLANS     the model's single write tool `propose` takes ordered steps (tool + input) → one stored plan → one card.
//             Steps run one at a time, in order, each on its own button.
//   CHECKS    proposing prepares every step through its tool source (schema, the app's own policy as the person): a
//             step the person couldn't run is refused before anyone sees a card. The press runs the full path again.
//   CONFIRM   a tool at `confirm` or `typed` needs the owning app's receipt. The card shows the app's own words. A
//             receipt lives minutes, a plan hours: a press after the receipt expired prepares again, and runs only
//             when the fresh confirmation says exactly what the person saw; otherwise the card is refreshed.
//   PERSON    only a person confirms, never the model: the press is the person's approval, recorded on the receipt
//             (`approve`, where the port has it) before the receipt can count. An app that waits for the person's
//             approval in its own page answers `confirm_by_person`: nothing ran, the step stays open with its receipt.
//   LOCKS     a step runs at most once per ATTEMPT (insert-only `<plan>:s<i>:a<n>`, also the app's idempotency key).
//   RUNNING   a step is saved as running BEFORE the call. A worker that dies mid-run leaves it running; after
//             `staleMinutes` it becomes unknown ("may or may not have happened: check, then Retry").
//   VERIFY    after the call, the tool's read-back (when it has one): a failed read-back is `unverified`, with the
//             evidence, never shown as success.
//   EXPIRY    a plan older than `ttlHours` won't run: its values were read then and may undo newer edits.
//   PROPOSER  only the person who asked presses Confirm; anyone else gets a note and the card stays.
//   SUPERSEDE a newer draft for the same tool and target replaces the same person's older open step.
//   SHADOW    a tool in trial is shown on the card and never run.
//   MEMORY    outcomes go to memory as [PROPOSED …] / [DONE …] / [DONE, NOTHING CHANGED …] / [UNVERIFIED …] /
//             [FAILED …] lines; the persona may only claim what these lines (or a read) show.
import {
  isPrepared, lockKey, nextIndex, OPEN_STEP, RETRYABLE_STEP, type Autonomy, type Caller, type ConfirmLevel, type Plan, type PlanStep,
  type Prepared, type Risk, type StepCard, type StepSettlement, type ToolResult, type VerifyResult
} from '@bbmumford/bot-contracts';

export const PLAN_LIMITS = { steps: 10, title: 200, error: 500, capabilityShown: 64 } as const;
const MS = { minute: 60_000, hour: 3_600_000 } as const;

/** The tools as the engine uses them (the router implements it over the agent's tool sources). */
export interface CapabilityPort {
  info(id: string): { id: string; title: string; risk: Risk; confirm: ConfirmLevel; autonomy: Autonomy } | null;
  prepare(id: string, input: Record<string, unknown>, o: { caller: Caller }): Promise<Prepared | ToolResult>;
  invoke(id: string, input: Record<string, unknown>, o: { caller: Caller; idempotencyKey: string; receipt?: string; typed?: string }): Promise<ToolResult>;
  verify?(id: string, input: Record<string, unknown>, output: unknown, o: { caller: Caller }): Promise<VerifyResult | null>;
  target?(id: string, input: Record<string, unknown>): string | null;
  /** The person pressed the card: approve the receipt as them (false: not theirs, already used, or the words differ). */
  approve?(receipt: string, person: string, typed?: string): Promise<boolean>;
}

export interface PlanStore {
  save(plan: Plan): Promise<void>;
  get(planId: string): Promise<Plan | null>;
  openPlans(agent: string, conversationId: string): Promise<Plan[]>;
  /** Insert-only lock on one attempt of one step: 'held' when that attempt exists. */
  lock(planId: string, index: number, attempt: number, owner: string): Promise<'ok' | 'held'>;
  /** Plans with a step running (for the stale repair timer). */
  running?(): Promise<Plan[]>;
}

export interface EngineEnv {
  store: PlanStore;
  caps: CapabilityPort;
  now(): number;
  newId(): string;
  ttlHours: number;
  staleMinutes: number;
  memory(line: string): Promise<void>;
  metric(name: string, data: Record<string, unknown>): void;
  bundleVersion?: number | null;
}

/** Who is asking, in which conversation of which agent. */
export interface Turn { caller: Caller; name: string; agent: string; conversationId: string }

export interface StepCall { capability: string; input: Record<string, unknown> }
export interface EngineResult {
  plan: Plan | null;
  note: string | null;
  /** What the model is told (propose) or what ran (a press). */
  data?: unknown;
  error?: string;
  ran?: boolean;
  superseded?: Plan[];
  /** Someone other than the proposer pressed Confirm: say the note, leave the card as it is. */
  notProposer?: boolean;
  /** The owning app wants the person to step up (a claims challenge): only a web host can. */
  stepUp?: { claims: string | null; reason: string };
}

const stamp = (ms: number) => new Date(ms).toISOString();
const isExpired = (env: EngineEnv, p: Plan) => Date.parse(p.createdAt) < env.now() - env.ttlHours * MS.hour;
const isStale = (env: EngineEnv, s: PlanStep) => !s.startedAt || Date.parse(s.startedAt) < env.now() - env.staleMinutes * MS.minute;
const finishIfDone = (p: Plan) => { if (p.state === 'open' && nextIndex(p) === -1) p.state = 'done'; };
const sameCard = (a: StepCard, b: StepCard) => a.summary === b.summary && JSON.stringify(a.lines ?? []) === JSON.stringify(b.lines ?? []);
export const principalOf = (c: Caller): string => (c.person ? `user:${String(c.person.oid).toLowerCase()}` : c.agent);

/** A tool with no confirmation card of its own: its title and the input's plain values. */
export function plainCard(title: string, input: Record<string, unknown>): StepCard {
  const lines = Object.entries(input).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object' && String(v).trim())
    .map(([k, v]) => `${k.replace(/[_-]/g, ' ')}: ${String(v).slice(0, 300)}`);
  return { summary: title, ...(lines.length ? { lines } : {}) };
}

const refusalText = (r: ToolResult): string => r.refused?.reason ?? r.error ?? 'refused';

function withOpenUrl(card: StepCard, p: Prepared): StepCard {
  return 'openUrl' in p && p.openUrl ? { ...card, lines: [...(card.lines ?? []), `Approve it in the app first: ${p.openUrl}`] } : card;
}

/** Prepare one step: refused → the reason; else the card, the confirm level and any receipt. */
async function prepareStep(env: EngineEnv, t: Turn, call: StepCall): Promise<{ refused: string; stepUp?: EngineResult['stepUp'] } | Omit<PlanStep, 'state' | 'attempt'>> {
  const info = env.caps.info(call.capability);
  if (!info) return { refused: `Unknown tool '${call.capability.slice(0, PLAN_LIMITS.capabilityShown)}'. Use only the tools you were given.` };
  if (info.risk === 'read') return { refused: `'${info.id}' only reads: call it as a tool, it needs no plan.` };
  const shadow = info.autonomy === 'shadow';
  const r = await env.caps.prepare(info.id, call.input, { caller: t.caller });
  if (!isPrepared(r)) {
    const stepUp = r.refused?.code === 'step_up_required' ? { claims: r.refused.claims ?? null, reason: r.refused.reason } : undefined;
    return { refused: refusalText(r), ...(stepUp ? { stepUp } : {}) };
  }
  const target = env.caps.target?.(info.id, call.input) ?? null;
  if (r.needs === 'none') {
    // The class's floor still holds: a write the app runs without its own receipt is confirmed by the press.
    return { capability: info.id, input: call.input, card: plainCard(info.title, call.input), confirm: info.confirm === 'typed' ? 'typed' : 'confirm', target,
      ...(info.confirm === 'typed' ? { phrase: 'CONFIRM' } : {}), ...(shadow ? { shadow } : {}) };
  }
  return { capability: info.id, input: call.input, card: withOpenUrl(r.card, r), confirm: r.needs, target, receipt: r.receipt, receiptExpiresAt: r.expiresAt,
    phrase: r.phrase ?? null, ...(shadow ? { shadow } : {}) };
}

/** propose: prepare every step (read-only), supersede this person's older drafts of the same thing, store the plan. */
export async function propose(env: EngineEnv, t: Turn, steps: StepCall[]): Promise<EngineResult> {
  if (!Array.isArray(steps) || !steps.length) return { plan: null, note: null, error: 'propose needs at least one step.' };
  if (steps.length > PLAN_LIMITS.steps) return { plan: null, note: null, error: `At most ${PLAN_LIMITS.steps} steps in one plan: split the request.` };
  const prepared: PlanStep[] = [];
  for (const s of steps) {
    const input = (s?.input && typeof s.input === 'object' && !Array.isArray(s.input) ? s.input : {}) as Record<string, unknown>;
    const r = await prepareStep(env, t, { capability: String(s?.capability ?? ''), input });
    if ('refused' in r) return { plan: null, note: null, error: r.refused, ...(r.stepUp ? { stepUp: r.stepUp } : {}) };
    prepared.push({ ...r, card: { ...r.card, summary: r.card.summary.slice(0, PLAN_LIMITS.title) }, state: 'proposed', attempt: 0 });
  }
  const principal = principalOf(t.caller);
  const superseded: Plan[] = [];
  for (const old of await env.store.openPlans(t.agent, t.conversationId)) {
    if (old.principal !== principal) continue;                              // a colleague's draft is theirs to finish
    let hit = false;
    for (const os of old.steps) {
      if (RETRYABLE_STEP.includes(os.state) && prepared.some(n => n.capability === os.capability && n.target && n.target === os.target)) { os.state = 'superseded'; hit = true; }
    }
    if (hit) { if (nextIndex(old) === -1) old.state = 'superseded'; await env.store.save(old); superseded.push(old); }
  }
  const plan: Plan = { id: env.newId(), agent: t.agent, conversationId: t.conversationId, principal, principalName: t.name,
    state: 'open', createdAt: stamp(env.now()), steps: prepared, bundleVersion: env.bundleVersion ?? null };
  await env.store.save(plan);
  const list = prepared.map(s => `${s.capability} '${s.card.summary}'`).join('; ');
  await env.memory(`[PROPOSED plan ${plan.id}: ${list}: not done yet]`);
  env.metric('engine.plan', { steps: prepared.length, capabilities: prepared.map(s => s.capability).join(',') });
  const trial = prepared.some(s => s.shadow) ? ' Steps marked "in trial" are shown only: they cannot be run yet.' : '';
  return {
    plan, note: null, superseded,
    data: `Plan card shown with ${prepared.length} step(s): ${list}. NOTHING has happened yet: each step runs only when the person presses its button, one at a time. Don't say anything is done.${trial}`
  };
}

export interface PressInput {
  planId: string; index: number; typed?: string | null;
  /** Called once the step is recorded as running and before it runs (a copy of the plan), so the card can show it at once. */
  onRunning?: (plan: Plan) => Promise<void>;
}

/** A press: order, proposer, expiry, once-only, confirmation (the app's receipt), the call as the person, read-back, memory. */
export async function runStep(env: EngineEnv, t: Turn, i: PressInput): Promise<EngineResult> {
  const plan = await env.store.get(i.planId);
  if (!plan || plan.agent !== t.agent) return { plan: null, note: 'That plan has expired or doesn’t exist any more: ask me again.' };
  const s = plan.steps[i.index];
  const show = (note: string | null, extra: Partial<EngineResult> = {}): EngineResult => ({ plan, note, ...extra });
  if (!s) return show('That step no longer exists.');
  if (plan.state !== 'open') return show(`This plan is ${plan.state}: nothing ran.`);
  if (['done', 'unverified', 'skipped', 'superseded'].includes(s.state)) return show(`Step ${i.index + 1} was already handled (${s.state}${s.at ? ` at ${s.at}` : ''}): not run again.`);
  if (s.state === 'running') {
    if (!isStale(env, s)) return show(null, { data: 'already running' });
    markUnknown(s); await env.store.save(plan);
    await env.memory(`[UNKNOWN ${s.capability} '${s.card.summary}': the run was interrupted, it may or may not have happened]`);
    return show(null);
  }
  if (isExpired(env, plan)) {
    plan.state = 'expired'; await env.store.save(plan);
    return show(`Nothing ran: this draft is over ${env.ttlHours} hours old and its values may undo newer edits. Ask me again and I'll draft it from the current record.`);
  }
  if (plan.principal.toLowerCase() !== principalOf(t.caller).toLowerCase()) {
    return { plan, note: `Only ${plan.principalName || 'the person who asked for this'} can confirm it. If you need something done, ask me and I'll draft it for you.`, notProposer: true };
  }
  const next = nextIndex(plan);
  if (i.index !== next) return show(`Do step ${next + 1} first: steps run in order.`);
  if (s.shadow) return show('That step is in trial: it is shown so you can see what it would do, and it can’t be run yet.');

  // The confirmation: a live receipt, or a fresh one that says exactly what the person saw.
  let receipt: string | undefined;
  if (s.receipt !== undefined || s.receiptExpiresAt !== undefined) {
    const live = s.receipt && s.receiptExpiresAt && Date.parse(s.receiptExpiresAt) > env.now();
    if (live) receipt = s.receipt!;
    else {
      const r = await env.caps.prepare(s.capability, s.input, { caller: t.caller });
      if (!isPrepared(r)) {
        s.state = 'failed'; s.error = refusalText(r).slice(0, PLAN_LIMITS.error); await env.store.save(plan);
        return show(null, r.refused?.code === 'step_up_required' ? { stepUp: { claims: r.refused.claims ?? null, reason: r.refused.reason } } : {});
      }
      if (r.needs !== 'none') {
        const card = withOpenUrl(r.card, r);
        const changed = !sameCard(card, s.card);
        s.receipt = r.receipt; s.receiptExpiresAt = r.expiresAt; s.card = card; s.confirm = r.needs; s.phrase = r.phrase ?? null;
        if (changed) { await env.store.save(plan); return show('The details changed since this was drafted. Check the card and press again.'); }
        receipt = r.receipt;
      }
    }
  }
  if (s.confirm === 'typed' && s.phrase && String(i.typed ?? '').trim().toLowerCase() !== s.phrase.trim().toLowerCase()) {
    return show(`Type ${s.phrase} exactly to confirm: nothing ran.`);
  }
  // The person's press is the approval (only a person confirms, never the model): it is recorded on the receipt, with
  // the typed words checked there, before the receipt can count.
  if (receipt && env.caps.approve) {
    const typed = s.confirm === 'typed' ? String(i.typed ?? '') : undefined;
    if (!(await env.caps.approve(receipt, principalOf(t.caller), typed))) {
      if (s.confirm === 'typed') return show(`Type ${s.phrase ?? 'the words shown'} exactly to confirm: nothing ran.`);
      s.receipt = null; s.receiptExpiresAt = null;                         // the next press prepares a fresh one
      await env.store.save(plan);
      return show('That confirmation is no longer waiting: press again.');
    }
  }
  const attempt = (s.attempt || 0) + 1;
  const key = lockKey(plan.id, i.index, attempt);
  if ((await env.store.lock(plan.id, i.index, attempt, principalOf(t.caller))) === 'held') return show(null, { data: 'attempt already taken' });
  const before = s.state;
  s.attempt = attempt;
  s.state = 'running'; s.startedAt = stamp(env.now()); s.at = s.startedAt; s.by = t.name; s.error = null; s.evidence = null;
  try { await env.store.save(plan); } catch (e) { s.state = attempt > 1 ? 'failed' : 'proposed'; return show(`Not run: ${(e as Error).message}`); }
  if (i.onRunning) await i.onRunning(structuredClone(plan)).catch(() => undefined);

  let r: ToolResult;
  try {
    r = await env.caps.invoke(s.capability, s.input, { caller: t.caller, idempotencyKey: key, ...(receipt ? { receipt } : {}), ...(s.confirm === 'typed' ? { typed: String(i.typed ?? '') } : {}) });
  } catch (e) {
    // The call may have reached the app: never leave it looking untouched.
    s.state = 'unknown'; s.error = `The run stopped with an error (${(e as Error).message.slice(0, PLAN_LIMITS.error)}): it may or may not have happened. Check the record before you press Retry.`;
    await env.store.save(plan).catch(() => undefined);
    await env.memory(`[UNKNOWN ${s.capability} '${s.card.summary}': ${s.error}]`);
    return show(null);
  }
  if (!r.ok && r.refused?.code === 'confirm_by_person') {
    // Nothing ran: the owning app waits for the person's approval in its own page. The receipt wasn't used: keep it.
    s.state = before; s.startedAt = null;
    await env.store.save(plan).catch(() => undefined);
    env.metric('engine.step', { capability: s.capability, state: 'awaiting-approval', attempt });
    const link = s.card.lines?.find(l => l.startsWith('Approve it in the app first:'));
    const why = r.refused.reason.replace(/[.\s]+$/, '');
    return show(`Nothing ran yet: ${why.charAt(0).toLowerCase()}${why.slice(1)}. ${link ? `${link.replace(/^Approve it in the app first:\s*/, 'Approve it at ')}, then press again.` : 'Approve it in the app, then press again.'}`);
  }
  s.receipt = null; s.receiptExpiresAt = null;                             // a receipt is single use
  if (!r.ok) {
    s.state = 'failed'; s.error = refusalText(r).slice(0, PLAN_LIMITS.error);
    await env.store.save(plan).catch(() => undefined);
    await env.memory(`[FAILED ${s.capability} '${s.card.summary}': ${s.error}]`);
    env.metric('engine.step', { capability: s.capability, state: 'failed', code: r.refused?.code ?? null, attempt });
    return show(null, r.refused?.code === 'step_up_required' ? { stepUp: { claims: r.refused.claims ?? null, reason: r.refused.reason } } : {});
  }
  let verified: VerifyResult | null = null;
  if (!r.handle && env.caps.verify) {
    try { verified = await env.caps.verify(s.capability, s.input, r.output, { caller: t.caller }); }
    catch (e) { verified = { ok: false, evidence: `The read-back failed (${(e as Error).message.slice(0, 200)})` }; }
  }
  s.acted = r.acted ?? null; s.handle = r.handle ?? null; s.evidence = verified?.evidence ?? null;
  if (verified && !verified.ok) {
    s.state = 'unverified';
    s.outcome = `${s.card.summary}: ran, but not confirmed by reading it back.`;
    env.metric('engine.verify.failed', { capability: s.capability, attempt });
  } else {
    s.state = 'done';
    s.outcome = r.handle ? `${s.card.summary}: started, it finishes in the background.` : r.acted === false ? `${s.card.summary}: nothing needed changing.` : `${s.card.summary}: done.`;
  }
  finishIfDone(plan);
  try { await env.store.save(plan); }
  catch (e) {
    s.state = 'unknown'; s.error = `It ran, but recording the result failed (${(e as Error).message}): check the record before you press Retry.`;
    await env.store.save(plan).catch(() => undefined);
    await env.memory(`[UNKNOWN ${s.capability} '${s.card.summary}': ran, result not recorded]`);
    return show(null);
  }
  env.metric('engine.step', { capability: s.capability, state: s.state, acted: s.acted, attempt });
  const tag = s.state === 'unverified' ? `UNVERIFIED (${s.evidence})` : r.acted === false ? 'DONE, NOTHING CHANGED' : 'DONE';
  await env.memory(`[${tag} ${s.capability} '${s.card.summary}': ${s.outcome}]`);
  return show(null, { ran: true, data: r.output });
}

export function markUnknown(s: PlanStep): void {
  s.state = 'unknown';
  s.error = `The run that started ${s.startedAt || s.at || 'earlier'} was cut off before it finished: it may or may not have happened. Check the record, then press Retry if it didn't.`;
}

/** Skip or cancel: the person it acts for, or someone the app lets manage it (`manage`). */
export async function skipStep(env: EngineEnv, t: Turn, planId: string, index: number, manage = false): Promise<EngineResult> {
  const plan = await env.store.get(planId);
  if (!plan) return { plan: null, note: 'That plan has expired.' };
  if (!manage && plan.principal !== principalOf(t.caller)) return { plan, note: 'That’s someone else’s plan: only they can change it.', notProposer: true };
  const s = plan.steps[index];
  if (plan.state === 'open' && s && RETRYABLE_STEP.includes(s.state) && index === nextIndex(plan)) {
    s.state = 'skipped'; s.by = t.name; finishIfDone(plan); await env.store.save(plan);
    await env.memory(`[SKIPPED ${s.capability} '${s.card.summary}']`);
  }
  return { plan, note: null };
}

export async function cancelPlan(env: EngineEnv, t: Turn, planId: string, manage = false): Promise<EngineResult> {
  const plan = await env.store.get(planId);
  if (!plan) return { plan: null, note: 'That plan has expired.' };
  if (!manage && plan.principal !== principalOf(t.caller)) return { plan, note: 'That’s someone else’s plan: only they can change it.', notProposer: true };
  if (plan.state !== 'open') return { plan, note: null };
  if (plan.steps.some(s => s.state === 'running' && !isStale(env, s))) return { plan, note: 'A step is running right now: cancel once it finishes.' };
  for (const s of plan.steps) if (OPEN_STEP.includes(s.state)) { s.state = 'skipped'; s.by = t.name; }
  plan.state = 'cancelled';
  await env.store.save(plan);
  await env.memory(`[CANCELLED plan ${plan.id}: the remaining steps were not run]`);
  return { plan, note: null };
}

/**
 * A background result for a step whose tool started work it couldn't finish in the press (it read back as unverified,
 * "still running"). Only that attempt of that step, and only while it waits: done, unverified (`partial`) or failed
 * (Retry offered, so the plan opens again). 'busy' = the press is still being recorded: try again on the next tick.
 */
export async function settleStep(env: EngineEnv, planId: string, index: number, attempt: number, r: StepSettlement): Promise<Plan | null | 'busy'> {
  const plan = await env.store.get(planId);
  const s = plan?.steps[index];
  if (!plan || !s || s.attempt !== attempt) return null;
  if (s.state === 'running' && !isStale(env, s)) return 'busy';
  if (!['unverified', 'running', 'unknown'].includes(s.state)) return null;
  s.state = r.ok ? 'done' : r.partial ? 'unverified' : 'failed';
  s.evidence = r.evidence.slice(0, PLAN_LIMITS.error); s.at = stamp(env.now());
  s.error = s.state === 'failed' ? r.evidence.slice(0, PLAN_LIMITS.error) : null;
  s.outcome = r.outcome ?? (r.ok ? `${s.card.summary}: finished.` : r.partial ? `${s.card.summary}: not confirmed.` : `${s.card.summary}: didn’t work.`);
  if (plan.state === 'open' || plan.state === 'done') plan.state = nextIndex(plan) === -1 ? 'done' : 'open';
  await env.store.save(plan);
  const tag = s.state === 'done' ? 'DONE' : s.state === 'unverified' ? `UNVERIFIED (${s.evidence})` : 'FAILED';
  await env.memory(`[${tag} ${s.capability} '${s.card.summary}': ${s.state === 'failed' ? s.error : s.outcome}]`);
  env.metric('engine.step', { capability: s.capability, state: s.state, settled: true, attempt });
  return plan;
}

/** Timer: steps stuck in running (the worker died) become unknown. Returns the plans changed (their cards need updating). */
export async function repairStale(env: EngineEnv, plans: Plan[]): Promise<Plan[]> {
  const changed: Plan[] = [];
  for (const p of plans) {
    let hit = false;
    for (const s of p.steps) if (s.state === 'running' && isStale(env, s)) { markUnknown(s); hit = true; }
    if (hit) { await env.store.save(p); changed.push(p); }
  }
  return changed;
}
