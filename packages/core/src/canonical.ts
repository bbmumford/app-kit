// Canonical JSON: one byte form for one value, so a hash names content, not formatting. Pure; tested in
// test/canonical.test.ts. The same rules as the hub kernel's canonical form, so both hash a value alike.
//
// - Object keys are sorted by UTF-16 code unit (the order of RFC 8785, and of a plain JavaScript sort), and keys whose
//   value is `undefined` are dropped (JSON has no undefined).
// - Strings and keys are Unicode NFC, so two spellings of the same text hash the same. Files are written from the
//   canonical form, so a file read back gives the bytes it was written from.
// - Numbers must be finite; -0 is written as 0. JSON.stringify's number form is already deterministic.
// - Anything that isn't JSON (a function, a symbol, a bigint, a Date, a Map, a class instance, a cycle) is refused, never
//   silently converted: a definition holds only JSON.
import { createHash } from 'node:crypto';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const isPlain = (v: object) => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };

/** The canonical value: sorted keys, NFC strings, no undefined, -0 → 0. Throws on anything that isn't JSON. */
export function canonicalize(value: unknown): Json {
  const seen = new Set<object>();
  const walk = (v: unknown, at: string): Json => {
    if (v === null) return null;
    switch (typeof v) {
      case 'boolean': return v;
      case 'string': return v.normalize('NFC');
      case 'number':
        if (!Number.isFinite(v)) throw new TypeError(`${at || '/'}: numbers must be finite`);
        return Object.is(v, -0) ? 0 : v;
      case 'object': {
        if (seen.has(v)) throw new TypeError(`${at || '/'}: a value refers to itself`);
        seen.add(v);
        try {
          if (Array.isArray(v)) return v.map((x, i) => walk(x === undefined ? null : x, `${at}/${i}`));
          if (!isPlain(v)) throw new TypeError(`${at || '/'}: only plain JSON objects are allowed`);
          const out: { [k: string]: Json } = {};
          const keys = Object.keys(v as object).map(k => [k.normalize('NFC'), k] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
          for (let i = 1; i < keys.length; i++) if (keys[i][0] === keys[i - 1][0]) throw new TypeError(`${at || '/'}: two keys are the same text (${JSON.stringify(keys[i][0])})`);
          for (const [nk, k] of keys) {
            const x = (v as Record<string, unknown>)[k];
            if (x !== undefined) out[nk] = walk(x, `${at}/${escapePointer(nk)}`);
          }
          return out;
        } finally { seen.delete(v); }
      }
      default: throw new TypeError(`${at || '/'}: ${typeof v} is not JSON`);
    }
  };
  return walk(value, '');
}

/** The canonical compact text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** sha256 (hex) of the canonical text. */
export function sha256Canonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** sha256 (hex) of text as UTF-8. */
export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * The file form: canonical, two-space indents, LF line ends and a final newline. `first` lists top-level keys written
 * first, in that order (a definition file reads $schema, kind, key, title … before its body); every other key, at every
 * level, is in canonical order. The same value always gives the same bytes.
 */
export function stableStringify(value: unknown, o: { first?: readonly string[] } = {}): string {
  const c = canonicalize(value);
  let top: Json = c;
  if (o.first?.length && c && typeof c === 'object' && !Array.isArray(c)) {
    const ordered: { [k: string]: Json } = {};
    for (const k of o.first) if (k in c) ordered[k] = c[k];
    for (const k of Object.keys(c)) if (!(k in ordered)) ordered[k] = c[k];
    top = ordered;
  }
  return `${JSON.stringify(top, null, 2)}\n`;
}

/** JSON pointer (RFC 6901) segment escape. */
export const escapePointer = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');
/** JSON pointer segments from a pointer ('' = the whole value). */
export function pointerSegments(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) throw new TypeError(`not a JSON pointer: ${pointer}`);
  return pointer.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}
/** A pointer from segments. */
export const pointerOf = (segments: readonly (string | number)[]) => segments.map(s => `/${escapePointer(String(s))}`).join('');

/** The value at a pointer, or undefined. */
export function getAt(value: unknown, pointer: string): unknown {
  let v: unknown = value;
  for (const s of pointerSegments(pointer)) {
    if (v === null || typeof v !== 'object') return undefined;
    v = Array.isArray(v) ? v[Number(s)] : (v as Record<string, unknown>)[s];
  }
  return v;
}

/** A copy of `value` without the values at `pointers` (object members removed; array items kept, set to null). */
export function withoutPointers(value: unknown, pointers: readonly string[]): unknown {
  if (!pointers.length) return value;
  const drop = new Set(pointers);
  const walk = (v: unknown, at: string): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x, i) => { const p = `${at}/${i}`; return drop.has(p) ? null : walk(x, p); });
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const p = `${at}/${escapePointer(k)}`;
      if (!drop.has(p)) out[k] = walk(x, p);
    }
    return out;
  };
  return drop.has('') ? null : walk(value, '');
}
