// Canonical JSON: one byte form per value, so hashes name content and files round-trip byte for byte.
import { describe, expect, it } from 'vitest';
import { canonicalJson, canonicalize, getAt, pointerOf, pointerSegments, sha256Canonical, stableStringify, withoutPointers } from '../src/canonical.js';

describe('canonical JSON', () => {
  it('sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: undefined, x: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"x":2,"z":1}]},"b":1}');
  });
  it('the same content hashes the same whatever the key order or spelling of -0', () => {
    expect(sha256Canonical({ a: 1, b: [0] })).toBe(sha256Canonical({ b: [-0], a: 1 }));
  });
  it('normalises strings and keys to NFC', () => {
    const composed = 'café', decomposed = 'café';
    expect(canonicalJson({ [decomposed]: decomposed })).toBe(canonicalJson({ [composed]: composed }));
  });
  it('refuses what is not JSON', () => {
    expect(() => canonicalize({ a: NaN })).toThrow(/finite/);
    expect(() => canonicalize({ a: new Date(0) })).toThrow(/plain JSON/);
    expect(() => canonicalize({ a: () => 1 })).toThrow(/not JSON/);
    const loop: Record<string, unknown> = {}; loop.self = loop;
    expect(() => canonicalize(loop)).toThrow(/refers to itself/);
  });
  it('the file form is indented, ends with a newline, and puts the named keys first', () => {
    const text = stableStringify({ body: { z: 1, a: 2 }, key: 'k', $schema: 's' }, { first: ['$schema', 'key'] });
    expect(text).toBe('{\n  "$schema": "s",\n  "key": "k",\n  "body": {\n    "a": 2,\n    "z": 1\n  }\n}\n');
    expect(stableStringify(JSON.parse(text), { first: ['$schema', 'key'] })).toBe(text);
  });
});

describe('JSON pointers', () => {
  it('escape and read back', () => {
    const p = pointerOf(['a/b', 'c~d', 0]);
    expect(p).toBe('/a~1b/c~0d/0');
    expect(pointerSegments(p)).toEqual(['a/b', 'c~d', '0']);
    expect(getAt({ 'a/b': { 'c~d': ['x'] } }, p)).toBe('x');
  });
  it('withoutPointers removes members and blanks array items', () => {
    expect(withoutPointers({ a: 1, layout: { x: [1, 2] }, list: [1, 2] }, ['/layout', '/list/1'])).toEqual({ a: 1, list: [1, null] });
  });
});
