// A durable key-value store on Azure Table storage, over REST with the app's managed identity (no account key, no
// SDK). Keys map to PartitionKey = the text before the first ':' and RowKey = the rest, escaped so that characters
// Table storage refuses can't appear and prefixes still sort together. Values are JSON, split across properties when
// they pass Table storage's 64 KB per property. ETags give insert-only and replace-this-version writes.
import type { HttpClient } from './http.js';
import type { KeyValueStore, PutResult, Stored } from './stores.js';

export const STORAGE_SCOPE = 'https://storage.azure.com/.default';
const CHUNK = 30_000;
const MAX_CHUNKS = 30;

/** Escape what RowKey and PartitionKey refuse (/ \ # ? and control characters), keeping order for prefixes. */
export const escapeKey = (s: string): string => s.replace(/[%/\\#?\u0000-\u001f\u007f-\u009f']/g, c => `%${c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`);
export const unescapeKey = (s: string): string => s.replace(/%([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));

function split(key: string): { pk: string; rk: string } {
  const i = key.indexOf(':');
  return i > 0 ? { pk: escapeKey(key.slice(0, i)), rk: escapeKey(key.slice(i + 1)) || '-' } : { pk: '_', rk: escapeKey(key) };
}
const join = (pk: string, rk: string) => (pk === '_' ? unescapeKey(rk) : `${unescapeKey(pk)}:${rk === '-' ? '' : unescapeKey(rk)}`);

function toEntity(pk: string, rk: string, value: unknown): Record<string, unknown> {
  const text = JSON.stringify(value);
  const parts = Math.max(1, Math.ceil(text.length / CHUNK));
  if (parts > MAX_CHUNKS) throw new Error('value too large for one table row');
  const e: Record<string, unknown> = { PartitionKey: pk, RowKey: rk, n: parts };
  for (let i = 0; i < parts; i++) e[`v${i}`] = text.slice(i * CHUNK, (i + 1) * CHUNK);
  return e;
}
function fromEntity<T>(e: Record<string, unknown>): T {
  const n = Number(e.n ?? 1);
  let text = '';
  for (let i = 0; i < n; i++) text += String(e[`v${i}`] ?? '');
  return JSON.parse(text) as T;
}

export interface AzureTableOptions {
  /** https://<account>.table.core.windows.net */
  endpoint: string;
  table: string;
  /** An HttpClient whose TokenProvider is the app's managed identity and whose allow-list holds the endpoint's host. */
  http: HttpClient;
}

export function azureTableStore<T>(o: AzureTableOptions): KeyValueStore<T> {
  const base = `${o.endpoint.replace(/\/$/, '')}/${o.table}`;
  const H = { accept: 'application/json;odata=nometadata', 'x-ms-version': '2021-12-02', dataserviceversion: '3.0' };
  const url = (pk: string, rk: string) => `${base}(PartitionKey='${encodeURIComponent(pk)}',RowKey='${encodeURIComponent(rk)}')`;
  const etagOf = (h: Record<string, string>, b: unknown) => h.etag ?? String((b as Record<string, unknown> | null)?.['odata.etag'] ?? '');
  return {
    async get(key): Promise<Stored<T> | null> {
      const { pk, rk } = split(key);
      const r = await o.http.send<Record<string, unknown>>({ method: 'GET', url: url(pk, rk), headers: H, scope: STORAGE_SCOPE });
      if (r.status === 404) return null;
      if (r.status !== 200) throw new Error(`table get: HTTP ${r.status}`);
      return { value: fromEntity<T>(r.body), etag: etagOf(r.headers, r.body) };
    },
    async put(key, value, opt = {}): Promise<PutResult> {
      const { pk, rk } = split(key);
      const body = toEntity(pk, rk, value);
      if (opt.ifNoneMatch === '*') {
        const r = await o.http.send({ method: 'POST', url: base, headers: { ...H, prefer: 'return-no-content' }, body, scope: STORAGE_SCOPE });
        if (r.status === 409) return { ok: false, reason: 'conflict' };
        if (r.status !== 204 && r.status !== 201) throw new Error(`table insert: HTTP ${r.status}`);
        return { ok: true, etag: r.headers.etag ?? '' };
      }
      const r = await o.http.send({ method: 'PUT', url: url(pk, rk), headers: { ...H, ...(opt.ifMatch ? { 'if-match': opt.ifMatch } : {}) }, body, scope: STORAGE_SCOPE });
      if (r.status === 412 || r.status === 404 && opt.ifMatch) return { ok: false, reason: 'conflict' };
      if (r.status !== 204) throw new Error(`table put: HTTP ${r.status}`);
      return { ok: true, etag: r.headers.etag ?? '' };
    },
    async delete(key) {
      const { pk, rk } = split(key);
      const r = await o.http.send({ method: 'DELETE', url: url(pk, rk), headers: { ...H, 'if-match': '*' }, scope: STORAGE_SCOPE });
      if (r.status !== 204 && r.status !== 404) throw new Error(`table delete: HTTP ${r.status}`);
    },
    async *list(prefix, opt = {}) {
      const { pk, rk } = split(prefix.includes(':') ? prefix : `${prefix}:`);
      const rkFrom = rk === '-' ? '' : rk;
      const q = (s: string) => s.replace(/'/g, "''");
      const filter = `PartitionKey eq '${q(pk)}'${rkFrom ? ` and RowKey ge '${q(rkFrom)}' and RowKey lt '${q(rkFrom)}~'` : ''}`;
      let next: { pk?: string; rk?: string } = {};
      let n = 0;
      for (let page = 0; page < 1000; page++) {
        const cont = `${next.pk ? `&NextPartitionKey=${encodeURIComponent(next.pk)}` : ''}${next.rk ? `&NextRowKey=${encodeURIComponent(next.rk)}` : ''}`;
        const r = await o.http.send<{ value?: Record<string, unknown>[] }>({ method: 'GET', url: `${base}()?$filter=${encodeURIComponent(filter)}${cont}`, headers: H, scope: STORAGE_SCOPE });
        if (r.status !== 200) throw new Error(`table query: HTTP ${r.status}`);
        for (const e of r.body?.value ?? []) {
          if (opt.limit !== undefined && n++ >= opt.limit) return;
          yield { key: join(String(e.PartitionKey), String(e.RowKey)), value: fromEntity<T>(e) };
        }
        const np = r.headers['x-ms-continuation-nextpartitionkey'], nr = r.headers['x-ms-continuation-nextrowkey'];
        if (!np && !nr) return;
        next = { ...(np ? { pk: np } : {}), ...(nr ? { rk: nr } : {}) };
      }
    }
  };
}
