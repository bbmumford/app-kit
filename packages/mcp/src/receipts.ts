// Confirmation receipts: one mechanism for every interactive caller (an MCP client, a plan card press, a web chat
// Confirm, an e-mailed link). The same protocol as the hub's capability receipts.
//
// A consequential call never runs on the first request. `prepare` gives a card (exactly what will happen) and a
// receipt bound to: the tool, a SHA-256 of the canonical input, the person, the origin kind and an expiry. Only a call
// that presents the receipt with the SAME input, as the same person, from the same kind of origin, before it expires,
// runs, and only once (a durable claim marks it spent). Anything else needs a new card.
//
// Token shape: <id>.<exp>.<sig>, sig = HMAC-SHA256(key, id|subject|tool|hash|origin|exp), base64url. Rotating the key
// revokes every outstanding receipt.
//
// ONLY A PERSON CONFIRMS (the hub's rule): a receipt handed to a client (an AI assistant, a chat client) counts only
// once its person approved it in the app that owns the tool, or when the organisation marked that client a trusted
// host that collects the person's own press. The approval store below is the app's side of the first case.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { canonicalJson, type ClaimStore, type KeyValueStore } from '@bbmumford/core';

/** How long a receipt stays good: the person reads the card and presses Confirm. */
export const RECEIPT_TTL_SEC = 600;

/** The hash of exactly what would run: the tool and its canonical input. */
export const inputHash = (tool: string, input: unknown): string => createHash('sha256').update(`${tool}|${canonicalJson(input ?? {})}`).digest('hex');

export const newReceiptId = (): string => `rc_${randomBytes(12).toString('base64url').replace(/[-_]/g, 'x')}`;

export interface ReceiptClaim { id: string; subject: string; tool: string; hash: string; origin: string; exp: number }

function sign(key: Uint8Array, c: ReceiptClaim): string {
  return createHmac('sha256', key).update(`${c.id}|${c.subject.toLowerCase()}|${c.tool}|${c.hash}|${c.origin}|${c.exp}`).digest('base64url');
}

export function mintReceipt(key: Uint8Array, c: ReceiptClaim): string { return `${c.id}.${c.exp}.${sign(key, c)}`; }

/** A receipt's id, from the id itself or a whole token (an approval page and the person's press name it so). */
export function receiptIdOf(idOrToken: string): string | null {
  return /^(rc_[A-Za-z0-9]{8,40})(?:\.\d{9,11}\.[A-Za-z0-9_-]{20,64})?$/.exec(idOrToken || '')?.[1] ?? null;
}

export type ReceiptCheck = { ok: true; id: string } | { ok: false; code: 'receipt_invalid' | 'receipt_expired' | 'receipt_spent'; reason: string };

/** Check a presented receipt against this call. Single use is the claim store's job (see createReceipts). */
export function checkReceipt(key: Uint8Array, token: string, expect: Omit<ReceiptClaim, 'id' | 'exp'>, nowMs: number): ReceiptCheck {
  const m = /^(rc_[A-Za-z0-9]{8,40})\.(\d{9,11})\.([A-Za-z0-9_-]{20,64})$/.exec(token || '');
  if (!m) return { ok: false, code: 'receipt_invalid', reason: 'That is not a confirmation receipt' };
  const c: ReceiptClaim = { id: m[1]!, exp: Number(m[2]), ...expect };
  if (c.exp * 1000 < nowMs) return { ok: false, code: 'receipt_expired', reason: 'The confirmation expired: ask again' };
  const want = Buffer.from(sign(key, c)), got = Buffer.from(m[3]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) {
    return { ok: false, code: 'receipt_invalid', reason: 'The confirmation does not match this request (a different input, action, person or place)' };
  }
  return { ok: true, id: c.id };
}

export interface ReceiptService {
  mint(c: { subject: string; tool: string; input: unknown; origin: string }): Promise<{ receipt: string; expiresAt: string }>;
  /** Check and spend: a second redeem of the same receipt is refused. */
  redeem(token: string, expect: { subject: string; tool: string; input: unknown; origin: string }): Promise<ReceiptCheck>;
}

export function createReceipts(o: { key: () => Promise<Uint8Array>; claims: ClaimStore; now?: () => number; ttlSec?: number }): ReceiptService {
  const now = o.now ?? Date.now;
  const ttl = o.ttlSec ?? RECEIPT_TTL_SEC;
  return {
    async mint(c) {
      const exp = Math.floor(now() / 1000) + ttl;
      const receipt = mintReceipt(await o.key(), { id: newReceiptId(), subject: c.subject, tool: c.tool, hash: inputHash(c.tool, c.input), origin: c.origin, exp });
      return { receipt, expiresAt: new Date(exp * 1000).toISOString() };
    },
    async redeem(token, e) {
      const chk = checkReceipt(await o.key(), token, { subject: e.subject, tool: e.tool, hash: inputHash(e.tool, e.input), origin: e.origin }, now());
      if (!chk.ok) return chk;
      if (!(await o.claims.claim(`receipt:${chk.id}`, ttl + 60))) return { ok: false, code: 'receipt_spent', reason: 'That confirmation was already used' };
      return chk;
    }
  };
}

/** Typed confirmation words compare without regard to capitals or surrounding spaces. */
export const sameWords = (typed: string | null | undefined, phrase: string): boolean => String(typed ?? '').trim().toLowerCase() === phrase.trim().toLowerCase();

/** A confirmation handed to a client, waiting for its person's press in the app. */
export interface PendingConfirmation {
  id: string;
  /** The person it acts for (`user:<object id>`): only they see or decide it. */
  person: string;
  tool: string;
  title: string;
  summary: string;
  lines?: string[];
  /** The words the person types to approve a typed confirmation. */
  phrase?: string | null;
  expiresAt: string;
  /** The client that asked (its app id), for the page and the audit. */
  client: string | null;
  state: 'pending' | 'approved' | 'declined';
}

/** The app's side of "only a person confirms": confirmations handed to clients, decided by their person in the app. */
export interface ApprovalStore {
  /** Record a confirmation a client was handed (its first call). */
  pend(c: Omit<PendingConfirmation, 'state'>): Promise<void>;
  /** For the person's approval page: null when it isn't theirs, doesn't exist or has expired. */
  show(idOrToken: string, person: string): Promise<PendingConfirmation | null>;
  /**
   * The person's press in the app: approve (a typed confirmation's words checked here) or decline. False when it isn't
   * theirs, has expired or was already declined, or the words differ. Approving twice (a retried press) is true.
   */
  decide(idOrToken: string, person: string, o: { approve: boolean; typed?: string }): Promise<boolean>;
  /** Whether the person approved it: a client's receipt counts only then. */
  approved(idOrToken: string, person: string): Promise<boolean>;
}

/** Approvals on any key-value store (rows keyed by receipt id; the receipt's own single use still guards the run). */
export function approvalStore(kv: KeyValueStore<PendingConfirmation>, now: () => number = Date.now): ApprovalStore {
  const keyOf = (idOrToken: string) => { const id = receiptIdOf(idOrToken); return id ? `confirmation:${id}` : null; };
  async function mine(idOrToken: string, person: string) {
    const k = keyOf(idOrToken);
    const r = k ? await kv.get(k) : null;
    if (!k || !r || r.value.person.toLowerCase() !== person.toLowerCase() || Date.parse(r.value.expiresAt) <= now()) return null;
    return { k, r };
  }
  return {
    async pend(c) {
      const k = keyOf(c.id);
      if (!k) throw new Error('not a receipt id');
      await kv.put(k, { ...c, person: c.person.toLowerCase(), state: 'pending' });
    },
    async show(idOrToken, person) { return (await mine(idOrToken, person))?.r.value ?? null; },
    async decide(idOrToken, person, o) {
      const m = await mine(idOrToken, person);
      if (!m) return false;
      const cur = m.r.value;
      if (cur.state === 'approved') return o.approve;
      if (cur.state === 'declined') return false;
      if (o.approve && cur.phrase && !sameWords(o.typed, cur.phrase)) return false;
      return (await kv.put(m.k, { ...cur, state: o.approve ? 'approved' : 'declined' }, { ifMatch: m.r.etag })).ok;
    },
    async approved(idOrToken, person) { return (await mine(idOrToken, person))?.r.value.state === 'approved'; }
  };
}

/** The card as text, for callers that show text (MCP, chat). Plain statements, never the model's own words alone. */
export function cardText(o: { title: string; summary: string; lines?: string[]; expiresAt: string; toolName: string; phrase?: string; openUrl?: string }): string {
  return [
    `CONFIRMATION REQUIRED: ${o.title}`,
    o.summary,
    ...(o.lines || []).map(l => `• ${l}`),
    ...(o.phrase ? [`To confirm, the person types: ${o.phrase}`] : []),
    `Nothing has happened yet. This confirmation expires at ${o.expiresAt}.`,
    o.openUrl
      ? `The person approves it here: ${o.openUrl}. Then call ${o.toolName} again with the same arguments plus confirmationToken set to the confirmation id.`
      : `Show this to the person. Only if they explicitly approve, call ${o.toolName} again with the same arguments plus confirmationToken.`
  ].join('\n');
}
