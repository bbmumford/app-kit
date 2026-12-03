// What may leave the tenant for the model, and what a trace or a memory row may keep: ONE rule for every AI use. Pure;
// tested in test/redact.test.ts.
//
// - Fields whose field type is `secret` or `card` never leave: they are removed, not blanked (W3's sensitivity, the
//   same floor the policy engine applies). The caller names them; a record's compiled type knows them.
// - `personal` fields follow the skill's rule: keep (the skill needs the name), mask, or drop.
// - Free text is scanned for look-alikes a person may have typed into a description: card numbers (13 to 19 digits that
//   pass the Luhn check, spaces or dashes allowed) keep their last four; `password: …`, `token=…`, bearer tokens, JWTs
//   and long key-like strings become [redacted].
// - Every string and the whole value are capped, so one huge field can't crowd out the rest or run up the bill.

export const REDACTED = '[redacted]';
export const REDACT_LIMITS = { stringChars: 8000, totalChars: 64_000, depth: 12, listItems: 500, keepDigits: 4 } as const;

export type PersonalRule = 'keep' | 'mask' | 'drop';
export interface RedactRules {
  /** Field names (leaf names or dotted paths) whose type is secret or card: removed. */
  never?: string[];
  /** Field names (leaf or dotted) that are personal: handled by `personal`. */
  personalFields?: string[];
  personal?: PersonalRule;
  stringChars?: number;
}

/** The Luhn check (card numbers): every second digit from the right doubled, digits summed, a multiple of ten. */
const LUHN = { base: 10, fold: 9 } as const;
export function luhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > LUHN.fold) d -= LUHN.fold; }
    sum += d;
  }
  return sum % LUHN.base === 0;
}

const CARD_LIKE = /\b\d(?:[ -]?\d){12,18}\b/g;
const SECRET_PAIR = /\b(password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|apikey|access[_-]?key|token|sas|connection[_-]?string)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi;
const BEARER = /\b(bearer)\s+[A-Za-z0-9._~+/-]{12,}=*/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const KEYISH = /\b(?=[A-Za-z0-9+/_-]{40,}={0,2}\b)(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/g;

/** Mask what looks like a card number or a credential in free text. */
export function maskText(s: string): string {
  return s
    .replace(CARD_LIKE, m => { const d = m.replace(/\D/g, ''); return luhn(d) ? `•••• ${d.slice(-REDACT_LIMITS.keepDigits)}` : m; })
    .replace(SECRET_PAIR, (_m, k: string, sep: string) => `${k}${sep}${REDACTED}`)
    .replace(BEARER, (_m, k: string) => `${k} ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(KEYISH, REDACTED);
}

/** Initials for a masked personal value ("Alex Rivera" → "A. R."). */
export function maskPersonal(v: unknown): string {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.includes('@')) return `${s[0]}…@…`;
  return s.split(/\s+/).map(w => `${w[0]!.toUpperCase()}.`).join(' ');
}

const named = (list: string[] | undefined, path: string, key: string) => !!list?.some(n => n === key || n === path);

/**
 * A copy of `value` that is safe to send or keep: never-fields removed, personal fields per rule, text masked, sizes
 * capped. Non-plain values (dates, buffers) become strings.
 */
export function redact(value: unknown, rules: RedactRules = {}, path = '', depth = 0): unknown {
  const cap = rules.stringChars ?? REDACT_LIMITS.stringChars;
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return clip(maskText(value), cap);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= REDACT_LIMITS.depth) return REDACTED;
  if (Array.isArray(value)) return value.slice(0, REDACT_LIMITS.listItems).map((v, i) => redact(v, rules, path ? `${path}.${i}` : String(i), depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const p = path ? `${path}.${k}` : k;
      if (named(rules.never, p, k)) continue;
      if (named(rules.personalFields, p, k)) {
        const r = rules.personal ?? 'keep';
        if (r === 'drop') continue;
        out[k] = r === 'mask' ? maskPersonal(v) : redact(v, rules, p, depth + 1);
        continue;
      }
      out[k] = redact(v, rules, p, depth + 1);
    }
    return out;
  }
  return clip(maskText(String(value)), cap);
}

/** Cut text to `n` characters with an ellipsis. */
export function clip(s: string, n: number): string { return s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s; }

/** The size the model sees, in characters of JSON (what `maxInputChars` limits). */
export const sizeOf = (v: unknown): number => { try { return JSON.stringify(v ?? null).length; } catch { return Number.POSITIVE_INFINITY; } };
