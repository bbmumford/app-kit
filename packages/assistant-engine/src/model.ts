// The language model: one port for the engine, in-tenant only. A transport (Azure OpenAI by managed identity, no key)
// and a model port over it that picks the deployment for the turn (chat, or the reasoning tier for planning), falls
// back in order on 429 / 5xx / timeout / missing deployment, and keeps a daily token budget per agent. One copy of the
// reasoning-model vs older-model parameter mapping, chosen per deployment.
import type { JsonSchema, ModelArea } from '@bbmumford/bot-contracts';
import { isHttpError, type HttpClient, type KeyValueStore, type Telemetry } from '@bbmumford/core';

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[] | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
export interface ChatTool { name: string; description: string; parameters: JsonSchema }
export interface Usage { prompt: number; cached: number; completion: number }
export interface ChatOut { content: string | null; toolCalls: { id: string; name: string; arguments: string }[]; usage: Usage; deployment: string; finish?: string }
export const NO_USAGE: Usage = { prompt: 0, cached: 0, completion: 0 };

export interface ChatRequest { messages: ChatMessage[]; tools?: ChatTool[]; maxTokens: number; temperature?: number; effort?: 'none' | 'low' | 'medium' | 'high' | null; signal?: AbortSignal }
export interface JsonRequest { system: string; user: string; schema: JsonSchema; name: string; maxTokens: number; effort?: 'none' | 'low' | 'medium' | 'high' | null }

/** A transport to one model service: a call to a named deployment. */
export interface LlmClient {
  chat(deployment: string, r: ChatRequest): Promise<ChatOut>;
  json(deployment: string, r: JsonRequest): Promise<{ value: unknown; usage: Usage }>;
}

/** What the engine calls. `tier` picks the reasoning deployment for planning when the agent has one. */
export interface ModelPort {
  chat(r: ChatRequest & { tier?: 'chat' | 'reasoning' }): Promise<ChatOut>;
  json(r: JsonRequest & { tier?: 'chat' | 'reasoning' }): Promise<{ value: unknown; usage: Usage }>;
}

export type ModelErrorCode = 'model_unavailable' | 'budget_exceeded' | 'content_filtered' | 'model_refused';
export class ModelError extends Error {
  readonly code: ModelErrorCode;
  constructor(code: ModelErrorCode, message: string) { super(message); this.name = 'ModelError'; this.code = code; }
}

/** The organisation's own Azure OpenAI / AI Services resource, over https, and nothing else. */
export function inTenantEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && /\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/i.test(u.hostname);
  } catch { return false; }
}

/** Reasoning-family deployments (gpt-5.x, o-series) take max_completion_tokens and reasoning_effort, not temperature. */
export const isReasoningFamily = (deployment: string): boolean => /^(gpt-5|o\d)/i.test(deployment);

export const COGNITIVE_SCOPE = 'https://cognitiveservices.azure.com/.default';

/** Azure OpenAI chat completions with the caller's managed identity (the HttpClient's TokenProvider). */
export function azureOpenAi(o: { endpoint: string; apiVersion: string; http: HttpClient; family?: (deployment: string) => 'reasoning' | 'classic'; timeoutMs?: number }): LlmClient {
  if (!inTenantEndpoint(o.endpoint)) throw new Error('The model endpoint must be the organisation\'s own Azure OpenAI resource');
  const base = o.endpoint.replace(/\/$/, '');
  const reasoning = (d: string) => (o.family ? o.family(d) === 'reasoning' : isReasoningFamily(d));
  const params = (d: string, maxTokens: number, temperature?: number, effort?: string | null) => reasoning(d)
    ? { max_completion_tokens: maxTokens, ...(effort ? { reasoning_effort: effort } : {}) }
    : { max_tokens: maxTokens, ...(temperature !== undefined ? { temperature } : {}) };
  const usage = (u: Record<string, unknown> | undefined): Usage => ({
    prompt: Number(u?.prompt_tokens ?? 0), completion: Number(u?.completion_tokens ?? 0),
    cached: Number((u?.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens ?? 0)
  });
  async function call(d: string, body: Record<string, unknown>, signal?: AbortSignal) {
    return o.http.request<Record<string, unknown>>({ method: 'POST', url: `${base}/openai/deployments/${encodeURIComponent(d)}/chat/completions?api-version=${encodeURIComponent(o.apiVersion)}`,
      body, scope: COGNITIVE_SCOPE, retry: { max: 0 }, timeoutMs: o.timeoutMs ?? 60_000, ...(signal ? { signal } : {}) });
  }
  return {
    async chat(d, r) {
      const res = await call(d, {
        messages: r.messages, ...(r.tools?.length ? { tools: r.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto' } : {}),
        ...params(d, r.maxTokens, r.temperature, r.effort)
      }, r.signal);
      const choice = ((res.choices as unknown[]) ?? [])[0] as Record<string, unknown> | undefined;
      const msg = (choice?.message ?? {}) as Record<string, unknown>;
      if (choice?.finish_reason === 'content_filter') throw new ModelError('content_filtered', 'The request was filtered');
      const calls = ((msg.tool_calls as unknown[]) ?? []).map(c => c as { id: string; function: { name: string; arguments: string } });
      return { content: typeof msg.content === 'string' ? msg.content : null, toolCalls: calls.map(c => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })),
        usage: usage(res.usage as Record<string, unknown>), deployment: d, finish: String(choice?.finish_reason ?? '') };
    },
    async json(d, r) {
      const res = await call(d, { messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.user }],
        response_format: { type: 'json_schema', json_schema: { name: r.name, schema: r.schema, strict: false } }, ...params(d, r.maxTokens, 0, r.effort) });
      const choice = ((res.choices as unknown[]) ?? [])[0] as Record<string, unknown> | undefined;
      const text = String(((choice?.message ?? {}) as Record<string, unknown>).content ?? '');
      let value: unknown = null;
      try { value = JSON.parse(text); } catch { throw new ModelError('model_refused', 'The model did not answer with JSON'); }
      return { value, usage: usage(res.usage as Record<string, unknown>) };
    }
  };
}

/** Today's token count, shared by every instance (ETag store); the day is the agent's time zone. */
export interface TokenBudgetStore { used(day: string): Promise<number | null>; add(day: string, tokens: number): Promise<void> }

export function kvBudgetStore(kv: KeyValueStore<{ tokens: number }>, key: string): TokenBudgetStore {
  return {
    async used(day) { try { return (await kv.get(`${key}:${day}`))?.value.tokens ?? 0; } catch { return null; } },
    async add(day, tokens) {
      // another instance counted at the same moment (its write changed the ETag): read again and add again, after a
      // short random wait so writers that collided don't collide again
      for (let i = 0; i < 20; i++) {
        const cur = await kv.get(`${key}:${day}`);
        const r = cur ? await kv.put(`${key}:${day}`, { tokens: cur.value.tokens + tokens }, { ifMatch: cur.etag }) : await kv.put(`${key}:${day}`, { tokens }, { ifNoneMatch: '*' });
        if (r.ok) return;
        await new Promise(res => setTimeout(res, Math.floor(Math.random() * 15)));
      }
    }
  };
}

/** The local date (YYYY-MM-DD) in a time zone. */
export const dayIn = (timezone: string, ms: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

export interface ModelOptions {
  client: LlmClient;
  area: ModelArea;
  budget?: { store: TokenBudgetStore; timezone: string };
  /** A 429 / 5xx is retried after Retry-After up to this wait (default 5 s), this many times (default 1), then the next deployment. */
  retry?: { maxWaitMs?: number; max?: number };
  /** Nothing new starts after this long (default 90 s). */
  totalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  telemetry?: Telemetry;
}

/**
 * The model port: the reasoning deployment for planning (when the agent has one), else chat, then the fallbacks in
 * order. A 429 or 5xx is retried after Retry-After (capped), then the next deployment; a timeout or a missing
 * deployment moves on at once; other 4xx are not retried. Past the daily budget: budget_exceeded until midnight in the
 * agent's time zone. An unreadable count never blocks (a cost guard, not a security control).
 */
export function createModel(o: ModelOptions): ModelPort {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const chain = (tier?: 'chat' | 'reasoning') => [...(tier === 'reasoning' && o.area.reasoning ? [o.area.reasoning] : []), o.area.chat, ...(o.area.fallback ?? [])]
    .filter((d, i, a) => d && a.indexOf(d) === i);
  async function guard(): Promise<string | null> {
    if (!o.budget) return null;
    const day = dayIn(o.budget.timezone, now());
    const used = await o.budget.store.used(day).catch(() => null);
    if (used !== null && used >= o.area.dailyTokens) throw new ModelError('budget_exceeded', 'The daily token budget is used up');
    return day;
  }
  async function count(day: string | null, u: Usage) { if (day && o.budget) await o.budget.store.add(day, u.prompt + u.completion).catch(() => undefined); }
  async function run<T extends { usage: Usage }>(tier: 'chat' | 'reasoning' | undefined, f: (d: string) => Promise<T>, signal?: AbortSignal): Promise<T & { deployment: string }> {
    const day = await guard();
    const started = now();
    const maxWait = o.retry?.maxWaitMs ?? 5000;
    let lastErr: unknown = null;
    for (const d of chain(tier)) {
      for (let attempt = 0; attempt <= (o.retry?.max ?? 1); attempt++) {
        if (now() - started > (o.totalMs ?? 90_000)) throw new ModelError('model_unavailable', 'The model took too long');
        // the turn's time is up: no next attempt and no fallback deployment
        if (signal?.aborted) throw new ModelError('model_unavailable', 'The turn ran out of time');
        try {
          const out = await f(d);
          await count(day, out.usage);
          o.telemetry?.event('engine.model', { deployment: d, fallback: d !== chain(tier)[0], prompt: out.usage.prompt, cached: out.usage.cached, completion: out.usage.completion });
          return { ...out, deployment: d };
        } catch (e) {
          if (e instanceof ModelError) throw e;
          if (signal?.aborted) throw new ModelError('model_unavailable', 'The turn ran out of time');
          lastErr = e;
          if (!isHttpError(e)) break;
          if (e.code === 'timeout' || e.code === 'not_found' || e.code === 'network') break;                // next deployment at once
          if (e.status === 429 || e.status >= 500) {
            const wait = Math.min(e.retryAfterMs ?? 1000, maxWait);
            if (attempt < (o.retry?.max ?? 1) && (e.retryAfterMs ?? 0) <= maxWait) { await sleep(wait); continue; }
            break;
          }
          if (e.status === 400 && /content/i.test(JSON.stringify(e.upstream ?? ''))) throw new ModelError('content_filtered', 'The request was filtered');
          throw new ModelError('model_refused', `The model refused the request (${e.message})`);
        }
      }
    }
    o.telemetry?.event('engine.model', { outcome: 'unavailable', reason: isHttpError(lastErr) ? lastErr.code : 'error' });
    throw new ModelError('model_unavailable', 'No model deployment answered');
  }
  return {
    chat: r => run(r.tier, d => o.client.chat(d, r), r.signal),
    json: r => run(r.tier, d => o.client.json(d, r))
  };
}
