// The one JSON Schema validator, its annotations and parameter nodes (the hub kernel's cases, kept as they are).
import { describe, expect, it } from 'vitest';
import { paramName, schemaProblems, validate, type JsonSchema } from '../src/schema.js';
import { regexProblem } from '../src/regex.js';

const codes = (s: JsonSchema, v: unknown) => validate(s, v).problems.map(p => `${p.path} ${p.code}`);

describe('validate: the subset', () => {
  const s: JsonSchema = {
    type: 'object', required: ['name', 'size'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 5 }, size: { type: 'integer', minimum: 1, maximum: 3 },
      tags: { type: 'array', items: { type: 'string', pattern: '^[a-z]+$' }, uniqueItems: true, maxItems: 3 },
      when: { type: 'string', format: 'date' }, mode: { enum: ['a', 'b'] }, fixed: { const: 7 }, maybe: { type: ['string', 'null'] }
    }
  };
  it('accepts a good value', () => {
    expect(validate(s, { name: 'ok', size: 2, tags: ['x', 'y'], when: '2026-12-01', mode: 'a', fixed: 7, maybe: null }).ok).toBe(true);
  });
  it('names each problem with a JSON pointer', () => {
    expect(codes(s, { name: '  ', size: 1.5, tags: ['X', 'y', 'y'], when: '01/12/2026', mode: 'c', fixed: 8, extra: 1 }).sort()).toEqual([
      '/extra unknown', '/fixed const', '/mode enum', '/name min-length', '/size type', '/tags/0 pattern', '/tags/2 unique', '/when format'
    ]);
  });
  it('reports missing required properties', () => {
    expect(codes(s, {})).toEqual(['/name required', '/size required']);
  });
  it('an object schema without properties takes any keys; additionalProperties as a schema checks each', () => {
    expect(validate({ type: 'object' }, { anything: 1 }).ok).toBe(true);
    expect(codes({ type: 'object', additionalProperties: { type: 'number' } }, { a: 1, b: 'x' })).toEqual(['/b type']);
  });
  it('propertyNames', () => {
    expect(codes({ type: 'object', propertyNames: { pattern: '^[a-z]+$' }, additionalProperties: true }, { ok: 1, 'Bad Key': 2 })).toEqual(['/Bad Key property-name']);
  });
  it('local and registered $refs', () => {
    const local: JsonSchema = { $defs: { n: { type: 'number' } }, type: 'object', properties: { a: { $ref: '#/$defs/n' } } };
    expect(codes(local, { a: 'x' })).toEqual(['/a type']);
    const r = validate({ $ref: 'opsdeck:thing@1' }, 'x', { resolve: id => (id === 'opsdeck:thing@1' ? { type: 'number' } : null) });
    expect(r.problems.map(p => p.code)).toEqual(['type']);
    expect(validate({ $ref: 'opsdeck:none@1' }, 1).problems[0].code).toBe('ref');
  });
  it('caps hold whatever the schema says', () => {
    expect(validate({ type: 'array' }, new Array(20).fill(1), { maxArray: 10 }).problems[0].code).toBe('max-items');
    expect(validate({ type: 'string' }, 'x'.repeat(30), { maxString: 10 }).problems[0].code).toBe('max-length');
  });
  it('coerce: tool-input leniency only when asked', () => {
    expect(validate({ type: 'integer' }, '5').ok).toBe(false);
    expect(validate({ type: 'integer' }, '5', { coerce: true }).value).toBe(5);
    expect(validate({ type: 'boolean' }, 'true', { coerce: true }).value).toBe(true);
  });
  it('applyDefaults fills absent properties only when asked', () => {
    const d: JsonSchema = { type: 'object', properties: { n: { type: 'number', default: 3 } } };
    expect(validate(d, {}).value).toEqual({});
    expect(validate(d, {}, { applyDefaults: true }).value).toEqual({ n: 3 });
  });
});

describe('validate: unions', () => {
  const scope: JsonSchema = { oneOf: [
    { type: 'object', properties: { kind: { const: 'global' } }, required: ['kind'] },
    { type: 'object', properties: { kind: { const: 'team' }, team: { type: 'string', format: 'key' } }, required: ['kind', 'team'] }
  ] };
  it('a discriminated oneOf reports the chosen branch only', () => {
    expect(codes(scope, { kind: 'team', team: 'Not A Key' })).toEqual(['/team format']);
    expect(codes(scope, { kind: 'planet' })).toEqual(['/kind one-of']);
    expect(validate(scope, { kind: 'global' }).ok).toBe(true);
  });
  it('a union told apart by which key it has (Binding-like)', () => {
    const binding: JsonSchema = { oneOf: [
      { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] },
      { type: 'object', properties: { flow: { type: 'string' } }, required: ['flow'] }
    ] };
    expect(validate(binding, { flow: 'f' }).ok).toBe(true);
    expect(codes(binding, { flow: 'f', source: 's' })).toEqual(['/ one-of']);
  });
  it('a plain oneOf needs exactly one match; anyOf at least one', () => {
    expect(codes({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 3)).toEqual(['/ one-of']);
    expect(validate({ anyOf: [{ type: 'number' }, { type: 'string' }] }, 'x').ok).toBe(true);
  });
});

describe('validate: annotations and parameters', () => {
  const s: JsonSchema = { type: 'object', properties: {
    page: { type: 'string', 'x-ref': 'page' }, layout: { type: 'object', 'x-presentation': true },
    token: { type: 'string', 'x-secret': true, 'x-param': false }, n: { type: 'number' }
  } };
  it('reports where each annotation applies', () => {
    const r = validate(s, { page: 'page:home', layout: {}, n: 1 });
    expect(r.annotations.map(a => [a.path, Object.keys(a.annotations).join(',')])).toEqual([['/page', 'x-ref'], ['/layout', 'x-presentation']]);
  });
  it('replaces a parameter node with its value and checks the value', () => {
    const ok = validate(s, { n: { $param: 'size' } }, { params: { size: 4 } });
    expect(ok.ok).toBe(true);
    expect(ok.value).toEqual({ n: 4 });
    expect(ok.params).toEqual(['size']);
    expect(codes(s, { n: { $param: 'size' } })).toEqual(['/n type']);
    expect(validate(s, { n: { $param: 'size' } }, { params: { size: 'big' } }).problems.map(p => p.code)).toEqual(['type']);
    expect(validate(s, { n: { $param: 'nope' } }, { params: {} }).problems.map(p => p.code)).toEqual(['param-unknown']);
    expect(validate(s, { token: { $param: 't' } }, { params: { t: 'x' } }).problems.map(p => p.code)).toEqual(['param-refused']);
    expect(validate(s, { n: { $param: 'size' } }, { params: 'opaque' }).ok).toBe(true);
    expect(paramName({ $param: 'x' })).toBe('x');
    expect(paramName({ $param: 'x', other: 1 })).toBeNull();
  });
});

describe('schema checks at registration', () => {
  it('principals: a person, group or app by id, a role, an e-mail, or a published definition on its own grants', () => {
    const p: JsonSchema = { type: 'string', format: 'principal' };
    for (const ok of ['user:0f0f0f0f-1111-4222-8333-444444444444', 'role:technician', 'email:pat@example.test', 'def:flow/new-starter@3']) expect(validate(p, ok).ok).toBe(true);
    for (const bad of ['flow:new-starter@3', 'def:flow/new-starter', 'def:flow@3', 'user:pat']) expect(validate(p, bad).ok).toBe(false);
  });

  it('unknown formats and unsafe patterns are schema problems', () => {
    expect(schemaProblems({ type: 'object', properties: { a: { type: 'string', format: 'colour' }, b: { type: 'string', pattern: '(a+)+$' } } }, regexProblem).length).toBe(2);
  });
});
