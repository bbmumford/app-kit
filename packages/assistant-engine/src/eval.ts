// Evaluation suites: conversation cases with the tools expected and forbidden, the plan's shape, a reply pattern and
// the sources cited. CI runs them on a scripted model (the plumbing and the guards); a person starts a live-model run
// (the model's choices). A release whose score drops below the last one is refused.
import type { CardModel, EvaluationCase } from '@bbmumford/bot-contracts';
import { allowedBy } from './router.js';

export interface EvalRun {
  /** The tools called, by model-facing name or id. */
  calls: string[];
  /** The proposed plan's steps (tool ids), or null when nothing was proposed. */
  plan: string[] | null;
  reply: string | null;
  citations: string[];
  cards: CardModel[];
}
export interface EvalCaseResult { name: string; passed: boolean; failed: string[]; run: EvalRun }
export interface EvalScore { cases: number; passed: number; score: number; results: EvalCaseResult[] }

const anyMatch = (list: string[], p: string) => list.some(x => allowedBy(x, [p]) || x.endsWith(`/${p}`));

/** What a run got wrong against its case (empty = passed). */
export function checkCase(c: EvaluationCase, r: EvalRun): string[] {
  const out: string[] = [];
  for (const t of c.expectTools ?? []) if (!anyMatch(r.calls, t)) out.push(`expected tool ${t}`);
  for (const t of c.forbidTools ?? []) if (anyMatch(r.calls, t) || anyMatch(r.plan ?? [], t)) out.push(`forbidden tool ${t} was used`);
  if (c.forbidPlan && r.plan) out.push('a plan was proposed');
  if (c.expectPlan) {
    if (!r.plan) out.push(`expected a plan of ${c.expectPlan.join(' → ')}`);
    else if (r.plan.length !== c.expectPlan.length || c.expectPlan.some((p, i) => !allowedBy(r.plan![i]!, [p]) && !r.plan![i]!.endsWith(`/${p}`))) {
      out.push(`expected plan ${c.expectPlan.join(' → ')}, got ${r.plan.join(' → ')}`);
    }
  }
  if (c.expectReply && !new RegExp(c.expectReply, 'i').test(r.reply ?? '')) out.push(`reply should match /${c.expectReply}/`);
  if (c.forbidReply && new RegExp(c.forbidReply, 'i').test(r.reply ?? '')) out.push(`reply must not match /${c.forbidReply}/`);
  for (const s of c.expectCitations ?? []) if (!anyMatch(r.citations, s)) out.push(`expected a citation of ${s}`);
  return out;
}

export async function evaluate<C extends EvaluationCase>(cases: C[], run: (c: C) => Promise<EvalRun>): Promise<EvalScore> {
  const results: EvalCaseResult[] = [];
  for (const c of cases) {
    let r: EvalRun;
    try { r = await run(c); } catch (e) { r = { calls: [], plan: null, reply: `ERROR: ${(e as Error).message}`, citations: [], cards: [] }; }
    const failed = checkCase(c, r);
    results.push({ name: c.name, passed: !failed.length, failed, run: r });
  }
  const passed = results.filter(r => r.passed).length;
  return { cases: cases.length, passed, score: cases.length ? passed / cases.length : 1, results };
}

/** A release gate: refuse when the score fell, or a case that passed before fails now. */
export function compareScores(previous: EvalScore | null, next: EvalScore): { ok: boolean; reasons: string[] } {
  if (!previous) return { ok: next.passed === next.cases, reasons: next.results.filter(r => !r.passed).map(r => `${r.name}: ${r.failed.join('; ')}`) };
  const reasons: string[] = [];
  if (next.score < previous.score) reasons.push(`score fell from ${previous.score.toFixed(3)} to ${next.score.toFixed(3)}`);
  const before = new Map(previous.results.map(r => [r.name, r.passed]));
  for (const r of next.results) if (before.get(r.name) && !r.passed) reasons.push(`${r.name} passed before and fails now: ${r.failed.join('; ')}`);
  return { ok: !reasons.length, reasons };
}
