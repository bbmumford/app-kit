// Tool sources made from functions: tool packs and an agent's own actions. Each tool declares its spec (name, schema,
// risk, confirmation); writes are prepared (a card from a read of the current record, and a receipt) before they run,
// and run only with that receipt, as that person, for exactly that input. Inputs are validated against the tool's
// schema before anything runs. The same source is served over MCP by `serveToolSources` and used by the engine.
import {
  confirmFor, riskOf, type Caller, type CallOptions, type CardModel, type Prepared, type StepCard, type ToolResult, type ToolSource, type ToolSpec, type VerifyResult
} from '@bbmumford/bot-contracts';
import { isHttpError, validate } from '@bbmumford/core';
import type { ReceiptService } from './receipts.js';

/** Refuse a call with a reason the person may read (and a stable code). */
export class ToolRefusal extends Error {
  readonly code: NonNullable<ToolResult['refused']>['code'];
  constructor(reason: string, code: ToolRefusal['code'] = 'denied') { super(reason); this.name = 'ToolRefusal'; this.code = code; }
}
/** A failure whose message is safe for the person (no ids, no upstream bodies). */
export class ToolFailure extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) { super(message); this.name = 'ToolFailure'; this.retryable = retryable; }
}

export interface RunContext { caller: Caller; idempotencyKey?: string; signal?: AbortSignal }
export type RunOutcome<O> = O | { output: O; acted?: boolean; handle?: string; card?: CardModel; __outcome: true };
/** Mark a run's result with whether anything changed (false: it was already so), or give a read a card for the person. */
export const outcome = <O>(output: O, o: { acted?: boolean; handle?: string; card?: CardModel } = {}): RunOutcome<O> => ({ output, ...o, __outcome: true });

export interface LocalTool<I extends Record<string, unknown> = Record<string, unknown>, O = unknown> {
  spec: ToolSpec;
  /** May this caller see and use it (the agent's own rule for its own tools). Default: yes. */
  allowed?(caller: Caller): boolean | Promise<boolean>;
  /** Writes: the confirmation card, from a read of the current record (names resolved, never raw ids). */
  describe?(input: I, caller: Caller): Promise<StepCard>;
  /** For typed confirmation: the words the person types (the target's name or number). */
  phrase?(input: I, caller: Caller): Promise<string>;
  /** Checked when drafting and again before running: a reason to refuse, or null. */
  precheck?(input: I, caller: Caller): Promise<string | null>;
  run(input: I, ctx: RunContext): Promise<RunOutcome<O>>;
  /** Read back after a write. */
  verify?(input: I, output: O, caller: Caller): Promise<VerifyResult>;
  /** After a write that read back as done (or had no read-back): what follows from it, such as a notice to a team.
   *  It never changes the step's result; a failure is reported to the source's `onEffectError` and the step stays done. */
  effects?(input: I, output: O, caller: Caller): Promise<void>;
  target?(input: I): string | null;
}

export const subjectOf = (c: Caller): string => (c.person ? `user:${String(c.person.oid).toLowerCase()}` : c.agent);

/** A tool with no card of its own: its title and the input's plain values. */
export function plainCard(title: string, input: Record<string, unknown>): StepCard {
  const lines = Object.entries(input).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object' && String(v).trim())
    .map(([k, v]) => `${k.replace(/[_-]/g, ' ')}: ${String(v).slice(0, 300)}`);
  return { summary: title, ...(lines.length ? { lines } : {}) };
}

function safeError(e: unknown): ToolResult {
  if (e instanceof ToolRefusal) return { ok: false, refused: { code: e.code, reason: e.message } };
  if (e instanceof ToolFailure) return { ok: false, error: e.message, retryable: e.retryable };
  if (isHttpError(e)) return { ok: false, error: e.message, retryable: e.retryable };
  return { ok: false, error: 'it failed on the service side', retryable: false };
}

export interface ToolSourceOptions {
  key: string;
  kind?: 'tool-pack' | 'local';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: LocalTool<any, any>[];
  receipts: ReceiptService;
  /** A tool's effects failed (the write itself stands). */
  onEffectError?(tool: string, error: unknown): void;
}

export function createToolSource(o: ToolSourceOptions): ToolSource & { tools: ToolSpec[] } {
  const byName = new Map(o.tools.map(t => [t.spec.name, t]));
  const effective = (t: LocalTool): ToolSpec => {
    const risk = riskOf(t.spec.risk);
    return { ...t.spec, risk, confirm: risk === 'read' ? 'none' : confirmFor(risk, t.spec.confirm) };
  };
  async function resolve(name: string, input: Record<string, unknown>, caller: Caller):
    Promise<{ t: LocalTool; spec: ToolSpec; value: Record<string, unknown> } | ToolResult> {
    const t = byName.get(name);
    if (!t || (t.allowed && !(await t.allowed(caller)))) return { ok: false, refused: { code: 'unknown', reason: `Unknown tool ${name}.` } };
    const v = validate(t.spec.input, input ?? {}, { coerce: true, applyDefaults: true });
    if (!v.ok) return { ok: false, refused: { code: 'invalid', reason: `Invalid arguments: ${v.problems.map(p => `${p.path || '/'} ${p.message}`).join('; ')}` } };
    return { t, spec: effective(t), value: v.value as Record<string, unknown> };
  }
  const isResult = (r: unknown): r is ToolResult => !!r && typeof r === 'object' && 'ok' in (r as object);

  return {
    key: o.key,
    kind: o.kind ?? 'local',
    tools: o.tools.map(effective),
    async list(caller) {
      const out: ToolSpec[] = [];
      for (const t of o.tools) if (!t.allowed || (await t.allowed(caller))) out.push(effective(t));
      return out;
    },
    async prepare(name, input, c: CallOptions): Promise<Prepared | ToolResult> {
      const r = await resolve(name, input, c.caller);
      if (isResult(r)) return r;
      try {
        const why = r.t.precheck ? await r.t.precheck(r.value, c.caller) : null;
        if (why) return { ok: false, refused: { code: 'denied', reason: why } };
        if (r.spec.confirm === 'none') return { needs: 'none' };
        const card = r.t.describe ? await r.t.describe(r.value, c.caller) : plainCard(r.spec.title, r.value);
        const phrase = r.spec.confirm === 'typed' ? (r.t.phrase ? await r.t.phrase(r.value, c.caller) : 'CONFIRM') : undefined;
        const m = await o.receipts.mint({ subject: subjectOf(c.caller), tool: `${o.key}/${name}`, input: r.value, origin: c.caller.channel });
        return { needs: r.spec.confirm, receipt: m.receipt, card, expiresAt: m.expiresAt, ...(phrase ? { phrase } : {}) };
      } catch (e) { return safeError(e); }
    },
    async call(name, input, c: CallOptions): Promise<ToolResult> {
      const r = await resolve(name, input, c.caller);
      if (isResult(r)) return r;
      if (r.spec.confirm !== 'none') {
        if (!c.receipt) return { ok: false, refused: { code: 'confirm_required', reason: 'This needs the person to confirm it first.' } };
        const chk = await o.receipts.redeem(c.receipt, { subject: subjectOf(c.caller), tool: `${o.key}/${name}`, input: r.value, origin: c.caller.channel });
        if (!chk.ok) return { ok: false, refused: { code: 'receipt_invalid', reason: chk.reason } };
        if (r.spec.confirm === 'typed') {
          const want = r.t.phrase ? await r.t.phrase(r.value, c.caller) : 'CONFIRM';
          if (String(c.typed ?? '').trim().toLowerCase() !== want.trim().toLowerCase()) {
            return { ok: false, refused: { code: 'typed_mismatch', reason: `Type ${want} exactly to confirm.` } };
          }
        }
      }
      try {
        if (r.spec.risk !== 'read' && r.t.precheck) {
          const why = await r.t.precheck(r.value, c.caller);
          if (why) return { ok: false, refused: { code: 'denied', reason: why } };
        }
        const out = await r.t.run(r.value, { caller: c.caller, ...(c.idempotencyKey ? { idempotencyKey: c.idempotencyKey } : {}), ...(c.signal ? { signal: c.signal } : {}) });
        if (out && typeof out === 'object' && (out as { __outcome?: true }).__outcome) {
          const x = out as { output: unknown; acted?: boolean; handle?: string; card?: CardModel };
          return { ok: true, output: x.output, ...(x.acted !== undefined ? { acted: x.acted } : {}), ...(x.handle ? { handle: x.handle } : {}), ...(x.card ? { card: x.card } : {}) };
        }
        return { ok: true, output: out, ...(r.spec.risk !== 'read' ? { acted: true } : {}) };
      } catch (e) { return safeError(e); }
    },
    async verify(name, input, output, c) {
      const t = byName.get(name);
      if (!t) return null;
      const value = validate(t.spec.input, input ?? {}, { coerce: true, applyDefaults: true }).value as Record<string, unknown>;
      const effects = async () => {
        if (!t.effects) return;
        try { await t.effects(value, output, c.caller); } catch (e) { o.onEffectError?.(name, e); }
      };
      if (!t.verify) { await effects(); return null; }
      let r: VerifyResult;
      try { r = await t.verify(value, output, c.caller); }
      catch (e) { return { ok: false, evidence: `The read-back failed: ${safeError(e).error ?? 'unknown error'}` }; }
      if (r.ok) await effects();
      return r;
    },
    target(name, input) { return byName.get(name)?.target?.(input) ?? null; }
  };
}
