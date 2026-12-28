// Which skills a turn carries (toolContext 'routed'): picked before the model is called, with no model call of its own.
//
// - Each skill admitting the person is scored on the request's words against its example asks (weight 3, the best ask),
//   its title (2) and its purpose (1). Never its instructions (long how-to that would drown the score) nor its evaluation
//   cases (an agent would pass its own evaluation by matching them).
// - The best skill is taken, and the second when it scores at least 0.6 of the best; never more than `max` (default 2).
// - When the request scores nothing (a follow-up, "and the next one?"), the previous message's words are scored instead.
// - Skills whose tools the conversation's last turns used or described come along (carry-over), as do the app's
//   always-on skills.
// - Nothing at all: every skill (fallback), so a miss costs size, never a tool.
// Pure; consumed by the agent's turn (agent.ts), tested in test/agent.test.ts.

/** What routing reads of a skill. */
export interface RoutableSkill { key: string; title: string; purpose?: string; examples?: string[] }

const STOP = new Set(('a an the and or but of to for from by my me mine our your you i is are was be it its this that these those what who how ' +
  'when where which why any some please can could would will do does did has have had with on in at as about there their they them we us so if ' +
  'not no yes ok hi hello thanks thank').split(' '));

const stem = (w: string): string => (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** A text's content words: lower case, no stop words, numbers or single letters, a plural's last s off. */
export function words(s: string | undefined): Set<string> {
  return new Set((s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem));
}

const overlap = (q: Set<string>, s: Set<string>): number => { let n = 0; for (const w of s) if (q.has(w)) n++; return n; };

function scored(skills: readonly RoutableSkill[], q: Set<string>): { key: string; score: number }[] {
  if (!q.size) return [];
  return skills.map(s => ({
    key: s.key,
    score: 3 * Math.max(0, ...(s.examples ?? []).map(e => overlap(q, words(e)))) + 2 * overlap(q, words(s.title)) + overlap(q, words(s.purpose))
  })).filter(s => s.score > 0);
}

export function routeSkills(o: {
  skills: readonly RoutableSkill[]; text: string; previous?: string; recent?: readonly string[]; always?: readonly string[]; max?: number;
}): { keys: string[]; fallback: boolean } {
  const known = new Set(o.skills.map(s => s.key));
  const max = Math.max(1, o.max ?? 2);
  let hits = scored(o.skills, words(o.text));
  if (!hits.length) hits = scored(o.skills, words(o.previous));
  // Highest first; equal scores keep the agent's own order.
  const ranked = hits.map((h, i) => ({ ...h, i })).sort((a, b) => b.score - a.score || a.i - b.i);
  const picked = ranked.filter((h, n) => n === 0 || h.score >= 0.6 * ranked[0]!.score).slice(0, max).map(h => h.key);
  const recent = (o.recent ?? []).filter(k => known.has(k));
  if (!picked.length && !recent.length) return { keys: o.skills.map(s => s.key), fallback: true };
  const keys = [...picked, ...recent, ...(o.always ?? []).filter(k => known.has(k))];
  return { keys: o.skills.map(s => s.key).filter(k => keys.includes(k)).sort((a, b) => keys.indexOf(a) - keys.indexOf(b)), fallback: false };
}
