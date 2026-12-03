import { describe, expect, it } from 'vitest';
import type { Caller, EntraObjectId, TenantId } from '@bbmumford/bot-contracts';
import { memoryClaimStore } from '@bbmumford/core';
import { createReceipts, createToolSource, outcome } from '../src/index.js';

const caller: Caller = { person: { tenantId: 't' as TenantId, oid: 'p1' as EntraObjectId, name: 'Pat' }, agent: 'agent:helper', roles: [], groups: [], channel: 'web', conversationId: 'c1', correlationId: 'x' };

describe('effects after a write', () => {
  it('run only after a read-back that holds (or when there is none), and never change the result', async () => {
    const record = { status: 'Open' };
    const seen: string[] = [];
    const failed: string[] = [];
    const source = createToolSource({
      key: 'desk', receipts: createReceipts({ key: async () => new Uint8Array(32).fill(1), claims: memoryClaimStore() }), onEffectError: t => failed.push(t),
      tools: [
        { spec: { name: 'close', title: 'Close', description: 'Close it.', risk: 'external-write', confirm: 'confirm', input: { type: 'object', properties: { keep: { type: 'boolean' } } } },
          async run(i: { keep?: boolean }) { if (!i.keep) record.status = 'Closed'; return outcome({ was: 'Open' }, { acted: true }); },
          async verify() { return { ok: record.status === 'Closed', evidence: `status ${record.status}` }; },
          async effects(_i, out: { was: string }, c) { seen.push(`notice: closed (was ${out.was}) by ${c.person?.name}`); } },
        { spec: { name: 'note', title: 'Note', description: 'Note.', risk: 'internal', confirm: 'none', input: { type: 'object' } },
          async run() { return outcome({}, { acted: true }); },
          async effects() { throw new Error('the chat is gone'); } }
      ]
    });
    expect(await source.verify!('close', { keep: true }, { was: 'Open' }, { caller })).toMatchObject({ ok: false });
    expect(seen).toEqual([]);
    expect(await source.verify!('close', {}, { was: 'Open' }, { caller })).toEqual({ ok: false, evidence: 'status Open' });
    record.status = 'Closed';
    expect(await source.verify!('close', {}, { was: 'Open' }, { caller })).toEqual({ ok: true, evidence: 'status Closed' });
    expect(seen).toEqual(['notice: closed (was Open) by Pat']);
    expect(await source.verify!('note', {}, {}, { caller })).toBeNull();          // no read-back: effects still run, failure reported
    expect(failed).toEqual(['note']);
  });
});
