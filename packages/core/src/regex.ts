// The static half of safe regular expressions (ReDoS), shared by the API and the browser. A pattern is checked when it
// is written (length ≤ 200, no backreferences, no nested quantifiers, no quantified groups with alternatives, no
// adjacent wildcards); running a pattern that passed is the caller's job, on input capped at MAX_INPUT.
// Conservative on purpose: a refused pattern can be rewritten. Pure.

export const MAX_PATTERN = 200;
export const MAX_INPUT = 4096;
/** A bounded repeat above this many counts as unbounded for the nesting check. */
const BOUNDED_REPEAT_MAX = 10;

/** Why a pattern is refused (null = acceptable). */
export function regexProblem(pattern: string, flags = ''): string | null {
  if (typeof pattern !== 'string' || !pattern.length) return 'pattern is required';
  if (pattern.length > MAX_PATTERN) return `pattern is longer than ${MAX_PATTERN} characters`;
  if (!/^[dgimsuy]*$/.test(flags)) return 'unsupported flags';
  try { new RegExp(pattern, flags); } catch { return 'pattern is not a valid regular expression'; }
  const p = pattern.replace(/\\./g, 'e').replace(/\[[^\]]*\]/g, 'c');          // neutralise escapes and classes
  if (/\\[1-9]|\\k</.test(pattern)) return 'backreferences are not allowed';
  // A group that contains a quantifier (or alternation) and is itself quantified: classic catastrophic shapes.
  const groups = [...p.matchAll(/\(([^()]*)\)\s*([*+?]|\{\d+(,\d*)?\})/g)];
  for (const g of groups) {
    const inner = g[1].replace(/^\?(:|=|!|<=|<!)/, '');
    const q = g[2];
    const bounded = /^\{\d+,(\d+)\}$/.exec(q);
    const repeats = q === '*' || q === '+' || /^\{\d+,\}$/.test(q) || (!!bounded && Number(bounded[1]) > BOUNDED_REPEAT_MAX);
    if (!repeats) continue;
    if (/[*+]|\{\d+,\d*\}/.test(inner)) return 'nested quantifiers (like "(a+)+") are not allowed';
    if (inner.includes('|')) return 'a repeated group with alternatives (like "(a|aa)*") is not allowed';
  }
  if (/\([^()]*\([^()]*[*+][^()]*\)[^()]*\)\s*[*+{]/.test(p)) return 'nested quantifiers are not allowed';
  if (/(\.\*){2,}|(\.\+){2,}|\.\*\.\+|\.\+\.\*/.test(p)) return 'adjacent wildcards (like ".*.*") are not allowed';
  return null;
}

/** The browser's tester: the static check, then the pattern on capped input (no time limit is available there). */
export function staticSafeTest(pattern: string, input: string, flags = 'i'): boolean | null {
  if (regexProblem(pattern, flags)) return null;
  try { return new RegExp(pattern, flags).test(String(input).slice(0, MAX_INPUT)); } catch { return null; }
}
