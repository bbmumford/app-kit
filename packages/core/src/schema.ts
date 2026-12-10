// The one JSON Schema validator. Every definition, bundle file, tool input and model output is checked here, so every
// caller gets the same answer. Pure; tested in test/schema.test.ts. Copied from the hub kernel's validator (the same
// subset and house rules), so a definition the hub accepts is accepted here.
//
// The subset (JsonSchema): type (incl. null and type lists), properties, required, additionalProperties
// (boolean or schema), propertyNames, enum, const, minLength / maxLength, pattern, format, minimum / maximum, items,
// minItems / maxItems, uniqueItems, oneOf / anyOf, $ref (local "#/$defs/…" and registered ids through `resolve`),
// $defs, title, description, default, examples.
//
// House rules, on purpose:
// - An object schema that lists `properties` refuses keys it doesn't list unless `additionalProperties` says otherwise,
//   so a typo in a file is an error, not a silently ignored key. A schema with no `properties` accepts any keys.
// - `minLength` counts the trimmed text, so a title of spaces is empty.
// - A oneOf whose branches all pin one property with `const` (a discriminated union: Scope, Binding, Trigger …) picks
//   its branch by that property, so the problems are the chosen branch's, not a list of every branch's.
// - Hard caps (depth, string length, array length) hold whatever a schema says.
// - Every problem names a JSON pointer, so the Studio and the copilot can place it.
// - `x-…` keywords are annotations: the validator reports where each one applies (only in the branch that matched),
//   and the kernel reads them (definition references, expressions, secrets, presentation-only positions).
// - `{ "$param": "<name>" }` is a parameter node (configuration-as-code). With `params` given, it is replaced by the
//   value and that value is validated at its position; 'opaque' leaves it in place unchecked (an offline check without
//   values); without `params`, it is an ordinary object. A position marked `x-param: false` never takes one.
import { canonicalJson } from './canonical.js';

/** A JSON Schema in the validator's subset, plus `x-` annotations a caller may read. */
export type JsonType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
export interface JsonSchema {
  $id?: string; $schema?: string; $ref?: string; $defs?: Record<string, JsonSchema>;
  type?: JsonType | JsonType[];
  title?: string; description?: string; default?: unknown; examples?: unknown[];
  enum?: readonly unknown[]; const?: unknown;
  properties?: Record<string, JsonSchema>; required?: string[];
  additionalProperties?: boolean | JsonSchema; propertyNames?: JsonSchema;
  items?: JsonSchema; minItems?: number; maxItems?: number; uniqueItems?: boolean;
  minLength?: number; maxLength?: number; pattern?: string; format?: string;
  minimum?: number; maximum?: number;
  oneOf?: JsonSchema[]; anyOf?: JsonSchema[];
  [annotation: `x-${string}`]: unknown;
}

/** Natural key: lower-case, stable, human-readable. */
export const KEY_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;
/** A secret reference: `vault:<vault>/<secret>`, never a value. */
export const VAULT_REF_PATTERN = /^vault:[A-Za-z0-9-]{3,24}\/[A-Za-z0-9-]{1,127}$/;

export interface SchemaProblem { path: string; code: string; message: string }
export interface Annotation { path: string; annotations: Record<string, unknown>; value: unknown }
export interface ValidateOptions {
  /** Tool-input leniency: quoted numbers and 'true' / 'false' become numbers and booleans; null counts as absent. */
  coerce?: boolean;
  /** Fill absent properties that have a `default`. */
  applyDefaults?: boolean;
  /** Registered schemas by id, for `$ref: "opsdeck:…"`. */
  resolve?: (id: string) => JsonSchema | null;
  /** Parameter values, or 'opaque' to leave parameter nodes unchecked. */
  params?: Readonly<Record<string, unknown>> | 'opaque';
  maxDepth?: number; maxString?: number; maxArray?: number;
}
export interface ValidateResult {
  ok: boolean;
  /** The value as checked: coerced, defaulted and with parameters replaced, as the options asked. */
  value: unknown;
  problems: SchemaProblem[];
  annotations: Annotation[];
  /** The parameter names the value uses. */
  params: string[];
}

export const LIMITS = { maxDepth: 64, maxString: 1_000_000, maxArray: 10_000 } as const;

/** The parameter node's name, or null. */
export function paramName(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const keys = Object.keys(v);
  const n = (v as Record<string, unknown>).$param;
  return keys.length === 1 && keys[0] === '$param' && typeof n === 'string' ? n : null;
}

/** Who may hold a grant: a person, group or app by object id, a role, an e-mail, or a published definition acting on its own grants (`def:<kind>/<key>@<version>`). */
const PRINCIPAL = /^(user|group|app):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^role:[a-z][a-z0-9-]{1,63}$|^email:[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$|^def:[a-z][a-z0-9-]{1,63}\/[a-z][a-z0-9-]{1,63}@[1-9]\d{0,8}$/i;
const DEF_REF = /^[a-z][a-z-]{1,31}:[a-z][a-z0-9-]{1,63}(@[1-9]\d{0,8})?$/;
const REG_REF = /^[a-z][a-z-]{1,31}:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const tzOk = (s: string) => { try { new Intl.DateTimeFormat('en', { timeZone: s }); return true; } catch { return false; } };

export const FORMATS: Readonly<Record<string, (s: string) => boolean>> = {
  email: s => /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$/.test(s),
  'date-time': s => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)),
  date: s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)),
  time: s => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s),
  uuid: s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s),
  uri: s => /^https:\/\/[^\s/$.?#][^\s]*$/i.test(s),
  key: s => KEY_PATTERN.test(s),
  ref: s => DEF_REF.test(s),
  'reg-ref': s => REG_REF.test(s),
  principal: s => PRINCIPAL.test(s),
  'vault-ref': s => VAULT_REF_PATTERN.test(s),
  semver: s => /^\d+\.\d+\.\d+([-+][A-Za-z0-9.-]+)?$/.test(s),
  'time-zone': s => tzOk(s)
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const esc = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');
const typeOf = (v: unknown): string => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;
const sameJson = (a: unknown, b: unknown) => (a === b) || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && canonicalJson(a) === canonicalJson(b));
/** How long a value quoted in a problem may be. */
const SHOW_MAX = 60;
const MORE = '...';
const show = (v: unknown) => { const t = JSON.stringify(v); return t && t.length > SHOW_MAX ? `${t.slice(0, SHOW_MAX - MORE.length)}${MORE}` : String(t); };
/** $ref hops before a schema is taken to refer to itself. */
const MAX_REF_HOPS = 16;
/** A union told apart by which key a value has is indexed by this prefix and the key. */
const BY_KEY = 'key:';

const regexCache = new Map<string, RegExp>();
function re(pattern: string): RegExp {
  let r = regexCache.get(pattern);
  if (!r) { r = new RegExp(pattern, 'u'); regexCache.set(pattern, r); }
  return r;
}

const discriminants = new WeakMap<readonly JsonSchema[], { prop: string; byValue: Map<string, number> } | null>();

interface State {
  o: ValidateOptions; problems: SchemaProblem[]; annotations: Annotation[]; params: Set<string>;
  maxDepth: number; maxString: number; maxArray: number;
}

/** Validate `value` against `schema`. */
export function validate(schema: JsonSchema, value: unknown, o: ValidateOptions = {}): ValidateResult {
  const st: State = { o, problems: [], annotations: [], params: new Set(),
    maxDepth: Math.min(o.maxDepth ?? LIMITS.maxDepth, LIMITS.maxDepth), maxString: Math.min(o.maxString ?? LIMITS.maxString, LIMITS.maxString),
    maxArray: Math.min(o.maxArray ?? LIMITS.maxArray, LIMITS.maxArray) };
  const out = walk(schema, schema, value, '', st, 0);
  return { ok: st.problems.length === 0, value: out, problems: st.problems, annotations: st.annotations, params: [...st.params].sort() };
}

function deref(s: JsonSchema, root: JsonSchema, st: State, path: string): { s: JsonSchema; root: JsonSchema; extra: Record<string, unknown> } | null {
  let cur = s, curRoot = root;
  const extra: Record<string, unknown> = {};
  for (let hops = 0; cur.$ref; hops++) {
    if (hops > MAX_REF_HOPS) { st.problems.push({ path, code: 'ref', message: 'the schema refers to itself' }); return null; }
    for (const [k, v] of Object.entries(cur)) if (k.startsWith('x-')) extra[k] = v;
    const ref = cur.$ref;
    if (ref.startsWith('#/$defs/')) {
      const t = curRoot.$defs?.[ref.slice('#/$defs/'.length)];
      if (!t) { st.problems.push({ path, code: 'ref', message: `the schema has no definition ${ref}` }); return null; }
      cur = t;
    } else {
      const t = st.o.resolve?.(ref) ?? null;
      if (!t) { st.problems.push({ path, code: 'ref', message: `unknown schema ${ref}` }); return null; }
      cur = t; curRoot = t;
    }
  }
  return { s: cur, root: curRoot, extra };
}

function walk(schemaIn: JsonSchema, rootIn: JsonSchema, v: unknown, path: string, st: State, depth: number): unknown {
  const at = path || '/';
  if (depth > st.maxDepth) { st.problems.push({ path: at, code: 'depth', message: 'nested too deeply' }); return v; }
  const d = deref(schemaIn, rootIn, st, at);
  if (!d) return v;
  const { s, root, extra } = d;
  const xs: Record<string, unknown> = { ...extra };
  for (const [k, x] of Object.entries(s)) if (k.startsWith('x-')) xs[k] = x;

  // A parameter node (configuration-as-code).
  const pn = st.o.params !== undefined ? paramName(v) : null;
  if (pn !== null) {
    if (xs['x-param'] === false) { st.problems.push({ path: at, code: 'param-refused', message: 'a parameter is not allowed here' }); return v; }
    st.params.add(pn);
    if (st.o.params === 'opaque') { st.annotations.push({ path, annotations: { ...xs, 'x-param-node': pn }, value: v }); return v; }
    const values = st.o.params as Readonly<Record<string, unknown>>;
    if (!Object.prototype.hasOwnProperty.call(values, pn)) { st.problems.push({ path: at, code: 'param-unknown', message: `no value for parameter ${pn}` }); return v; }
    return walk(schemaIn, rootIn, values[pn], path, st, depth + 1);
  }

  if (st.o.coerce && v === null) v = undefined;
  if (v === undefined) return st.o.applyDefaults && s.default !== undefined ? structuredClone(s.default) : v;
  if (Object.keys(xs).length) st.annotations.push({ path, annotations: xs, value: v });

  if (s.const !== undefined && !sameJson(v, s.const)) { st.problems.push({ path: at, code: 'const', message: `must be ${show(s.const)}` }); return v; }
  if (s.enum && !s.enum.some(e => sameJson(e, v))) { st.problems.push({ path: at, code: 'enum', message: `must be one of ${s.enum.map(show).join(', ')}` }); return v; }

  if (s.oneOf) return oneOf(s.oneOf, root, v, path, st, depth);
  if (s.anyOf) return anyOf(s.anyOf, root, v, path, st, depth);

  const types = s.type === undefined ? null : Array.isArray(s.type) ? s.type : [s.type];
  if (types) {
    if (st.o.coerce) {
      if (typeof v === 'string' && (types.includes('number') || types.includes('integer')) && /^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
      else if ((v === 'true' || v === 'false') && types.includes('boolean')) v = v === 'true';
    }
    const t = typeOf(v);
    const fits = types.some(x => x === t || (x === 'number' && t === 'integer'));
    if (!fits) {
      if (typeof v === 'number' && !Number.isFinite(v)) st.problems.push({ path: at, code: 'type', message: 'must be a finite number' });
      else st.problems.push({ path: at, code: 'type', message: `must be ${types.map(x => x === 'integer' ? 'a whole number' : x === 'array' ? 'a list' : x === 'object' ? 'an object' : x === 'null' ? 'null' : `a ${x}`).join(' or ')}` });
      return v;
    }
  }

  if (typeof v === 'string') {
    if (v.length > st.maxString) st.problems.push({ path: at, code: 'max-length', message: `is too long (max ${st.maxString})` });
    if (s.maxLength !== undefined && v.length > s.maxLength) st.problems.push({ path: at, code: 'max-length', message: `is too long (max ${s.maxLength} characters)` });
    if (s.minLength !== undefined && v.trim().length < s.minLength) st.problems.push({ path: at, code: 'min-length', message: s.minLength === 1 ? 'is required' : `is too short (min ${s.minLength} characters)` });
    if (s.pattern !== undefined && !re(s.pattern).test(v)) st.problems.push({ path: at, code: 'pattern', message: 'has the wrong format' });
    if (s.format !== undefined) {
      const f = FORMATS[s.format];
      if (!f) st.problems.push({ path: at, code: 'format', message: `the schema names an unknown format ${s.format}` });
      else if (!f(v)) st.problems.push({ path: at, code: 'format', message: `must be a valid ${s.format}` });
    }
    return v;
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) st.problems.push({ path: at, code: 'minimum', message: `must be at least ${s.minimum}` });
    if (s.maximum !== undefined && v > s.maximum) st.problems.push({ path: at, code: 'maximum', message: `must be at most ${s.maximum}` });
    return Object.is(v, -0) ? 0 : v;
  }
  if (Array.isArray(v)) {
    const max = Math.min(s.maxItems ?? st.maxArray, st.maxArray);
    if (v.length > max) { st.problems.push({ path: at, code: 'max-items', message: `has too many items (max ${max})` }); return v; }
    if (s.minItems !== undefined && v.length < s.minItems) st.problems.push({ path: at, code: 'min-items', message: s.minItems === 1 ? 'needs at least one item' : `needs at least ${s.minItems} items` });
    const out = s.items ? v.map((x, i) => walk(s.items!, root, x, `${path}/${i}`, st, depth + 1)) : v.slice();
    if (s.uniqueItems) {
      const seen = new Map<string, number>();
      out.forEach((x, i) => { const k = canonicalJson(x ?? null); const j = seen.get(k); if (j !== undefined) st.problems.push({ path: `${path}/${i}`, code: 'unique', message: `repeats item ${j + 1}` }); else seen.set(k, i); });
    }
    return out;
  }
  if (isObj(v)) {
    const props = s.properties;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) {
      if (s.propertyNames) {
        const before = st.problems.length;
        walk(s.propertyNames, root, k, `${path}/${esc(k)}`, st, depth + 1);
        if (st.problems.length > before) { st.problems.splice(before); st.problems.push({ path: `${path}/${esc(k)}`, code: 'property-name', message: `${show(k)} is not an allowed name here` }); continue; }
      }
      if (props && k in props) continue;
      if (s.additionalProperties && typeof s.additionalProperties === 'object') { out[k] = walk(s.additionalProperties, root, v[k], `${path}/${esc(k)}`, st, depth + 1); continue; }
      if (s.additionalProperties === true || (!props && s.additionalProperties === undefined)) { out[k] = v[k]; continue; }
      st.problems.push({ path: `${path}/${esc(k)}`, code: 'unknown', message: `${k} is not a known property` });
    }
    for (const [k, ps] of Object.entries(props || {})) {
      const child = walk(ps, root, v[k], `${path}/${esc(k)}`, st, depth + 1);
      if (child !== undefined) out[k] = child;
      else if (s.required?.includes(k)) st.problems.push({ path: `${path}/${esc(k)}`, code: 'required', message: `${k} is required` });
    }
    for (const k of s.required || []) if (!(props && k in props) && !(k in v)) st.problems.push({ path: `${path}/${esc(k)}`, code: 'required', message: `${k} is required` });
    return out;
  }
  return v;
}

/** One branch, checked alone: its problems and annotations, without touching the caller's. */
function trial(s: JsonSchema, root: JsonSchema, v: unknown, path: string, st: State, depth: number) {
  const sub: State = { ...st, problems: [], annotations: [], params: new Set() };
  const value = walk(s, root, v, path, sub, depth + 1);
  return { value, sub };
}
function adopt(st: State, sub: State) {
  st.problems.push(...sub.problems); st.annotations.push(...sub.annotations);
  for (const p of sub.params) st.params.add(p);
}

function discriminantOf(branches: readonly JsonSchema[], root: JsonSchema, st: State): { prop: string; byValue: Map<string, number> } | null {
  if (discriminants.has(branches)) return discriminants.get(branches)!;
  const resolved = branches.map(b => deref(b, root, { ...st, problems: [] }, '')?.s ?? null);
  let found: { prop: string; byValue: Map<string, number> } | null = null;
  const first = resolved[0]?.properties;
  for (const prop of Object.keys(first || {})) {
    const byValue = new Map<string, number>();
    const ok = resolved.every((b, i) => {
      const c = b?.properties?.[prop]?.const;
      if (c === undefined || typeof c !== 'string' || byValue.has(c)) return false;
      byValue.set(c, i); return true;
    });
    if (ok) { found = { prop, byValue }; break; }
  }
  // A union of shapes told apart by which key they have (Binding: source | capability | expr | flow; Trigger: event |
  // schedule | form …): each branch requires a key no other branch has.
  if (!found) {
    const byValue = new Map<string, number>();
    const keyOf = resolved.map(b => (b?.required || []).find(k => resolved.every(o => o === b || !(o?.required || []).includes(k) && !(k in (o?.properties || {})))));
    if (keyOf.every(k => !!k)) { keyOf.forEach((k, i) => byValue.set(`${BY_KEY}${k}`, i)); found = { prop: '', byValue }; }
  }
  discriminants.set(branches, found);
  return found;
}

function oneOf(branches: readonly JsonSchema[], root: JsonSchema, v: unknown, path: string, st: State, depth: number): unknown {
  const at = path || '/';
  const disc = isObj(v) ? discriminantOf(branches, root, st) : null;
  if (disc && isObj(v)) {
    let i: number | undefined;
    if (disc.prop) {
      const d = v[disc.prop];
      i = typeof d === 'string' ? disc.byValue.get(d) : undefined;
      if (i === undefined) { st.problems.push({ path: `${path}/${esc(disc.prop)}`, code: 'one-of', message: `${disc.prop} must be one of ${[...disc.byValue.keys()].map(show).join(', ')}` }); return v; }
    } else {
      const hits = [...disc.byValue.entries()].filter(([k]) => k.slice(BY_KEY.length) in v);
      if (hits.length !== 1) { st.problems.push({ path: at, code: 'one-of', message: `needs exactly one of ${[...disc.byValue.keys()].map(k => k.slice(BY_KEY.length)).join(', ')}` }); return v; }
      i = hits[0][1];
    }
    const { value, sub } = trial(branches[i], root, v, path, st, depth);
    adopt(st, sub);
    return value;
  }
  const trials = branches.map(b => trial(b, root, v, path, st, depth));
  const good = trials.filter(t => !t.sub.problems.length);
  if (good.length === 1) { adopt(st, good[0].sub); return good[0].value; }
  if (good.length > 1) { st.problems.push({ path: at, code: 'one-of', message: 'matches more than one allowed shape' }); return v; }
  const best = trials.reduce((a, b) => (b.sub.problems.length < a.sub.problems.length ? b : a));
  st.problems.push(...best.sub.problems);
  return v;
}

function anyOf(branches: readonly JsonSchema[], root: JsonSchema, v: unknown, path: string, st: State, depth: number): unknown {
  const trials = branches.map(b => trial(b, root, v, path, st, depth));
  const good = trials.find(t => !t.sub.problems.length);
  if (good) { adopt(st, good.sub); return good.value; }
  const best = trials.reduce((a, b) => (b.sub.problems.length < a.sub.problems.length ? b : a));
  st.problems.push(...best.sub.problems);
  return v;
}

/** Problems with a schema itself (a product bug, caught at registration): unknown formats, unsafe or invalid patterns. */
export function schemaProblems(schema: JsonSchema, regexProblem: (p: string) => string | null, path = ''): string[] {
  const out: string[] = [];
  const visit = (s: JsonSchema, p: string) => {
    if (s.format !== undefined && !FORMATS[s.format]) out.push(`${p || '/'}: unknown format ${s.format}`);
    if (s.pattern !== undefined) { const why = regexProblem(s.pattern); if (why) out.push(`${p || '/'}: pattern ${why}`); }
    for (const [k, c] of Object.entries(s.properties || {})) visit(c, `${p}/properties/${esc(k)}`);
    for (const [k, c] of Object.entries(s.$defs || {})) visit(c, `${p}/$defs/${esc(k)}`);
    if (s.items) visit(s.items, `${p}/items`);
    if (s.additionalProperties && typeof s.additionalProperties === 'object') visit(s.additionalProperties, `${p}/additionalProperties`);
    if (s.propertyNames) visit(s.propertyNames, `${p}/propertyNames`);
    (s.oneOf || []).forEach((c, i) => visit(c, `${p}/oneOf/${i}`));
    (s.anyOf || []).forEach((c, i) => visit(c, `${p}/anyOf/${i}`));
  };
  visit(schema, path);
  return out;
}
