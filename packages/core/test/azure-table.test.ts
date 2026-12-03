import { describe, expect, it } from 'vitest';
import { azureTableStore, claimStore, createHttpClient, escapeKey, unescapeKey, type FetchLike } from '../src/index.js';

/** A tiny Table service: entities by (PK, RK), ETags, insert-only conflicts, If-Match, prefix queries, paging. */
function fakeTable() {
  const rows = new Map<string, { e: Record<string, unknown>; etag: string }>();
  let n = 0;
  const k = (pk: string, rk: string) => `${pk}\u0000${rk}`;
  const res = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
    const h = new Map(Object.entries({ 'content-type': 'application/json', ...headers }));
    return { status, headers: { get: (x: string) => h.get(x.toLowerCase()) ?? null }, text: async () => (body === undefined ? '' : JSON.stringify(body)) };
  };
  const fetch: FetchLike = async (url, init) => {
    expect(init.headers.authorization).toBe('Bearer storage-token');
    const u = new URL(url);
    const m = /\(PartitionKey='([^']*)',RowKey='([^']*)'\)$/.exec(decodeURIComponent(u.pathname));
    if (init.method === 'POST') {
      const e = JSON.parse(init.body!);
      if (rows.has(k(e.PartitionKey, e.RowKey))) return res(409);
      const etag = `W/"${++n}"`; rows.set(k(e.PartitionKey, e.RowKey), { e, etag }); return res(204, undefined, { etag });
    }
    if (m) {
      const key = k(m[1]!, m[2]!);
      const cur = rows.get(key);
      if (init.method === 'GET') return cur ? res(200, cur.e, { etag: cur.etag }) : res(404);
      if (init.method === 'DELETE') { rows.delete(key); return res(cur ? 204 : 404); }
      if (init.method === 'PUT') {
        const im = init.headers['if-match'];
        if (im && (!cur || cur.etag !== im)) return res(cur ? 412 : 404);
        const etag = `W/"${++n}"`; rows.set(key, { e: JSON.parse(init.body!), etag }); return res(204, undefined, { etag });
      }
    }
    const f = /PartitionKey eq '([^']*)'(?: and RowKey ge '([^']*)' and RowKey lt '([^']*)')?/.exec(u.searchParams.get('$filter') ?? '');
    const all = [...rows.values()].map(r => r.e).filter(e => e.PartitionKey === f![1] && (!f![2] || (String(e.RowKey) >= f![2] && String(e.RowKey) < f![3]!)))
      .sort((a, b) => String(a.RowKey).localeCompare(String(b.RowKey)));
    const start = Number(u.searchParams.get('NextRowKey') ?? 0);
    const page = all.slice(start, start + 2);
    return res(200, { value: page }, start + 2 < all.length ? { 'x-ms-continuation-nextpartitionkey': 'x', 'x-ms-continuation-nextrowkey': String(start + 2) } : {});
  };
  return { fetch, rows };
}

describe('azure table store', () => {
  const make = () => {
    const t = fakeTable();
    const http = createHttpClient({ allowHosts: ['acct.table.core.windows.net'], fetch: t.fetch, tokens: { getToken: async () => 'storage-token', describe: () => ({ kind: 'managedIdentity', clientId: 'x' }) } });
    return { t, kv: azureTableStore<{ text: string }>({ endpoint: 'https://acct.table.core.windows.net', table: 'plans', http }) };
  };

  it('round-trips values (large ones split), insert-only and If-Match, delete', async () => {
    const { kv } = make();
    expect(await kv.get('p:a/b#c?d')).toBeNull();
    const big = { text: 'x'.repeat(70_000) };
    const a = await kv.put('p:a/b#c?d', big, { ifNoneMatch: '*' });
    expect(a.ok).toBe(true);
    expect((await kv.put('p:a/b#c?d', big, { ifNoneMatch: '*' })).ok).toBe(false);
    const got = await kv.get('p:a/b#c?d');
    expect(got?.value.text.length).toBe(70_000);
    expect((await kv.put('p:a/b#c?d', { text: 'y' }, { ifMatch: 'W/"stale"' })).ok).toBe(false);
    expect((await kv.put('p:a/b#c?d', { text: 'y' }, { ifMatch: got!.etag })).ok).toBe(true);
    await kv.delete('p:a/b#c?d');
    expect(await kv.get('p:a/b#c?d')).toBeNull();
  });

  it('lists by prefix across pages, and backs a claim store', async () => {
    const { kv } = make();
    for (const s of ['c:agent:conv-1:p1', 'c:agent:conv-1:p2', 'c:agent:conv-1:p3', 'c:agent:conv-2:p9', 'r:p1']) await kv.put(s, { text: s });
    const keys: string[] = [];
    for await (const r of kv.list('c:agent:conv-1:')) keys.push(r.key);
    expect(keys).toEqual(['c:agent:conv-1:p1', 'c:agent:conv-1:p2', 'c:agent:conv-1:p3']);
    const claims = claimStore(kv as never);
    expect(await claims.claim('lock:x', 60)).toBe(true);
    expect(await claims.claim('lock:x', 60)).toBe(false);
    expect(unescapeKey(escapeKey("a/b\\c#d?e%f'g"))).toBe("a/b\\c#d?e%f'g");
  });
});
