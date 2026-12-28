// Memory in two tiers kept by the agent (the third, organisation memory, is only published, cited sources, read
// through tools): the conversation window (short, per person in shared chats) and the person's own notes and
// preferences, which they can list and delete from any channel. Everything is stored redacted: card numbers, passwords,
// tokens and PINs never land in a row. Plans and their attempt locks live here too, on the same store ports.
import type { Plan } from '@bbmumford/bot-contracts';
import { maskText, newId, type ClaimStore, type KeyValueStore } from '@bbmumford/core';
import type { PlanStore } from './engine.js';
import type { ChatMessage } from './model.js';

/** A PIN, password or one-time code typed into chat: refused, never stored, never sent to the model. */
const SECRET_SAID = [
  /\b(pin|passcode|pass code)\b[^\d\n]{0,20}\d{4,8}\b/i,
  /\b(password|passwd|pwd)\b\s*(is|=|:)\s*\S{4,}/i,
  /\b(one[- ]time|otp|mfa|verification|security)\s*code\b[^\d\n]{0,20}\d{4,8}\b/i
];
export const looksLikeSecret = (text: string): boolean => SECRET_SAID.some(r => r.test(text));

/** What may be stored of a line: masked look-alikes, and a whole line withheld when it holds a secret. */
export function storable(text: string): string {
  if (looksLikeSecret(text)) return '[withheld: it looked like a PIN, password or code]';
  return maskText(text);
}

export interface PersonNote { id: string; text: string; at: string }

/**
 * What a conversation keeps besides its lines, read at the start of each turn:
 * - `untrusted`: it has read something someone else wrote (a tool's result, a screenshot), so from then on nothing that
 *   changes anything runs at once in it: it is proposed on a card;
 * - `recentSkills`: the skills whose tools the last turns used or described (newest last), so a follow-up keeps them.
 */
export interface ConversationState { untrusted?: boolean; recentSkills?: string[][] }

export interface MemoryStore {
  history(agent: string, conversationId: string, person: string, o: { maxRows: number; maxChars: number; maxAgeDays: number }): Promise<ChatMessage[]>;
  append(agent: string, conversationId: string, person: string, rows: ChatMessage[]): Promise<void>;
  notes(agent: string, person: string): Promise<PersonNote[]>;
  remember(agent: string, person: string, text: string): Promise<PersonNote>;
  forget(agent: string, person: string, noteId?: string): Promise<number>;
  /** The conversation's state (see ConversationState). A store without these two keeps it in the agent's own process. */
  conversation?(agent: string, conversationId: string, person: string): Promise<ConversationState>;
  keepConversation?(agent: string, conversationId: string, person: string, state: ConversationState): Promise<void>;
}

interface Row { m: ChatMessage; at: number }

/** Memory on a key-value store. Conversation rows expire after `conversationDays`, notes after `personDays` from last use;
 *  a conversation's state is kept with its rows. */
export function kvMemoryStore(o: { history: KeyValueStore<{ rows: Row[]; state?: ConversationState }>; notes: KeyValueStore<{ notes: PersonNote[]; used: number }>; personDays: number; now?: () => number; maxRowsKept?: number }): MemoryStore {
  const now = o.now ?? Date.now;
  const hkey = (a: string, c: string, p: string) => `h:${a}:${c}:${p}`;
  const nkey = (a: string, p: string) => `n:${a}:${p}`;
  const clean = (m: ChatMessage): ChatMessage => (typeof m.content === 'string' ? { ...m, content: storable(m.content) } : m);
  async function update<T>(kv: KeyValueStore<T>, key: string, f: (cur: T | null) => T): Promise<T> {
    for (let i = 0; i < 6; i++) {
      const cur = await kv.get(key);
      const next = f(cur?.value ?? null);
      const r = cur ? await kv.put(key, next, { ifMatch: cur.etag }) : await kv.put(key, next, { ifNoneMatch: '*' });
      if (r.ok) return next;
    }
    throw new Error('memory: too many concurrent writers');
  }
  const live = (v: { notes: PersonNote[]; used: number } | null) => (v && now() - v.used <= o.personDays * 86_400_000 ? v : null);
  return {
    async history(a, c, p, lim) {
      const v = (await o.history.get(hkey(a, c, p)))?.value;
      if (!v) return [];
      const since = now() - lim.maxAgeDays * 86_400_000;
      return v.rows.filter(r => r.at >= since).slice(-lim.maxRows).map(r => r.m);
    },
    async append(a, c, p, rows) {
      await update(o.history, hkey(a, c, p), cur => ({ ...(cur?.state ? { state: cur.state } : {}), rows: [...(cur?.rows ?? []), ...rows.map(m => ({ m: clean(m), at: now() }))].slice(-(o.maxRowsKept ?? 60)) }));
    },
    async conversation(a, c, p) {
      return (await o.history.get(hkey(a, c, p)))?.value.state ?? {};
    },
    async keepConversation(a, c, p, state) {
      await update(o.history, hkey(a, c, p), cur => ({ rows: cur?.rows ?? [], state }));
    },
    async notes(a, p) {
      const v = live((await o.notes.get(nkey(a, p)))?.value ?? null);
      return v?.notes ?? [];
    },
    async remember(a, p, text) {
      const note = { id: newId('note', 6), text: storable(text).slice(0, 500), at: new Date(now()).toISOString() };
      await update(o.notes, nkey(a, p), cur => ({ notes: [...(live(cur)?.notes ?? []), note].slice(-50), used: now() }));
      return note;
    },
    async forget(a, p, noteId) {
      let n = 0;
      await update(o.notes, nkey(a, p), cur => {
        const notes = live(cur)?.notes ?? [];
        const keep = noteId ? notes.filter(x => x.id !== noteId) : [];
        n = notes.length - keep.length;
        return { notes: keep, used: now() };
      });
      if (!noteId) {
        for await (const r of o.history.list(`h:${a}:`)) if (r.key.endsWith(`:${p}`)) { await o.history.delete(r.key); n++; }
      }
      return n;
    }
  };
}

/** Plans on a key-value store, with the attempt locks as durable claims. */
export function kvPlanStore(kv: KeyValueStore<Plan>, claims: ClaimStore, o: { lockTtlSeconds?: number } = {}): PlanStore {
  const open = (p: Plan) => p.state === 'open';
  return {
    async save(p) {
      await kv.put(`p:${p.id}`, p);
      const idx = `c:${p.agent}:${p.conversationId}:${p.id}`;
      if (open(p)) await kv.put(idx, { ...p, steps: [] }); else await kv.delete(idx);
      const run = `r:${p.id}`;
      if (p.steps.some(s => s.state === 'running')) await kv.put(run, { ...p, steps: [] }); else await kv.delete(run);
    },
    async get(id) { return (await kv.get(`p:${id}`))?.value ?? null; },
    async openPlans(agent, conversationId) {
      const out: Plan[] = [];
      for await (const r of kv.list(`c:${agent}:${conversationId}:`)) { const p = (await kv.get(`p:${r.value.id}`))?.value; if (p && open(p)) out.push(p); }
      return out;
    },
    async lock(planId, index, attempt) { return (await claims.claim(`lock:${planId}:s${index}:a${attempt}`, o.lockTtlSeconds ?? 7 * 86_400)) ? 'ok' : 'held'; },
    async running() {
      const out: Plan[] = [];
      for await (const r of kv.list('r:')) { const p = (await kv.get(`p:${r.value.id}`))?.value; if (p) out.push(p); }
      return out;
    }
  };
}
