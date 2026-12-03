// Durable state goes through these ports, never instance memory: a key-value store with ETags (adapters: memory for
// tests and local runs, Azure Table storage), and the "first writer wins" claim store built on it (dedupe, welcome
// once, notice once, step locks, spent receipts).
import { randomBytes } from 'node:crypto';

export interface Stored<T> { value: T; etag: string }
export type PutResult = { ok: true; etag: string } | { ok: false; reason: 'conflict' };

export interface KeyValueStore<T> {
  get(key: string): Promise<Stored<T> | null>;
  /** `ifNoneMatch: '*'` = insert only; `ifMatch` = replace only that version. */
  put(key: string, value: T, o?: { ifMatch?: string; ifNoneMatch?: '*' }): Promise<PutResult>;
  delete(key: string): Promise<void>;
  /** Keys starting with `prefix`, in key order. */
  list(prefix: string, o?: { limit?: number }): AsyncIterable<{ key: string; value: T }>;
}

/** In memory: tests, local runs and single-instance development only. Values are copied in and out. */
export function memoryStore<T>(): KeyValueStore<T> & { size(): number } {
  const rows = new Map<string, { value: string; etag: string }>();
  const tag = () => randomBytes(6).toString('hex');
  return {
    size: () => rows.size,
    async get(key) { const r = rows.get(key); return r ? { value: JSON.parse(r.value) as T, etag: r.etag } : null; },
    async put(key, value, o = {}) {
      const r = rows.get(key);
      if (o.ifNoneMatch === '*' && r) return { ok: false, reason: 'conflict' };
      if (o.ifMatch && (!r || r.etag !== o.ifMatch)) return { ok: false, reason: 'conflict' };
      const etag = tag();
      rows.set(key, { value: JSON.stringify(value), etag });
      return { ok: true, etag };
    },
    async delete(key) { rows.delete(key); },
    async *list(prefix, o = {}) {
      let n = 0;
      for (const key of [...rows.keys()].filter(k => k.startsWith(prefix)).sort()) {
        if (o.limit !== undefined && n++ >= o.limit) return;
        const r = rows.get(key);
        if (r) yield { key, value: JSON.parse(r.value) as T };
      }
    }
  };
}

/** "First writer wins" with a time to live. */
export interface ClaimStore {
  claim(key: string, ttlSeconds: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

/** A claim store on any key-value store: insert-only, and an expired claim is taken over by version. */
export function claimStore(kv: KeyValueStore<{ exp: number }>, now: () => number = Date.now): ClaimStore {
  return {
    async claim(key, ttlSeconds) {
      const exp = now() + ttlSeconds * 1000;
      const first = await kv.put(key, { exp }, { ifNoneMatch: '*' });
      if (first.ok) return true;
      const cur = await kv.get(key);
      if (!cur) return (await kv.put(key, { exp }, { ifNoneMatch: '*' })).ok;
      if (cur.value.exp > now()) return false;
      return (await kv.put(key, { exp }, { ifMatch: cur.etag })).ok;
    },
    async release(key) { await kv.delete(key); }
  };
}

export const memoryClaimStore = (now: () => number = Date.now): ClaimStore => claimStore(memoryStore<{ exp: number }>(), now);

/** A short random id with a prefix (`plan_…`), URL-safe. */
export const newId = (prefix: string, bytes = 12): string => `${prefix}_${randomBytes(bytes).toString('base64url').replace(/[-_]/g, 'x')}`;
