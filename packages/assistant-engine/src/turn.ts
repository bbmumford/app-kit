// One conversational turn (pure orchestration; the model, the tools and the side effects are injected).
//
//   the persona + memory + the tools this person may use → the in-tenant model with tool calling (parallel calls
//   allowed) → each call validated against its schema → run → the result back to the model, fenced as untrusted.
//   * `propose` is terminal: its card is posted at once and the turn ends (no claims of success). A refused propose
//     is not: the model reads the reason and answers the person (no card was shown).
//   * Cards produced by tools are posted the moment the tool produces them.
//   * At most `maxRounds` model rounds and `maxToolCallsPerRound` calls a round; every call is a metric with argument
//     NAMES only.
//   * When `signal` aborts (the turn's time is up), the model call in flight is abandoned, no further round or tool call
//     starts, and the turn ends with `timedOut` and the host's words for it. A tool already running is never cut off
//     (a write that was confirmed finishes); the turn stops after it.
// Seeded from the hub assistant's turn, on the kit's model port and schema validator.
import type { Citation, JsonSchema, TurnOutput, CardModel } from '@bbmumford/bot-contracts';
import { fenceToolResult, validate } from '@bbmumford/core';
import type { ChatMessage, ContentPart, ModelPort } from './model.js';

export interface AgentToolResult {
  data: unknown; card?: CardModel | null; memory?: string | null; reply?: string | null; citations?: Citation[];
  /** False: this run doesn't end the turn after all (a terminal tool that was refused). */
  terminal?: boolean;
}

export interface AgentTool {
  name: string;
  description: string;
  input: JsonSchema;
  /** Ends the turn after it runs (propose). */
  terminal?: boolean;
  /** The result is the engine's own words (propose, plan lists), not data from people or systems: not fenced. */
  trusted?: boolean;
  /** What a call counts as in the turn's calls (evaluation reads them): another tool's id (a tool run through this one),
   *  or null for no use at all (looking up or describing tools). Unset: this tool's own name. */
  uses?(args: Record<string, unknown>): string | null;
  run(args: Record<string, unknown>): Promise<AgentToolResult>;
}

export interface TurnDeps {
  model: ModelPort;
  tier?: 'chat' | 'reasoning';
  maxTokens: number;
  temperature?: number;
  effort?: 'none' | 'low' | 'medium' | 'high' | null;
  system: string;
  history: ChatMessage[];
  tools: AgentTool[];
  maxRounds?: number;
  maxToolCallsPerRound?: number;
  emit(o: TurnOutput): Promise<void>;
  memory(role: 'user' | 'assistant', line: string): Promise<void>;
  metric(name: string, data: Record<string, string | number | boolean | null>): void;
  signal?: AbortSignal;
  /** What the turn says when its time is up (default: TURN_TEXT.timedOut). */
  timedOutText?: string;
}

export interface TurnResult { reply: string | null; calls: { name: string; args: Record<string, unknown>; ok: boolean }[]; cards: number; rounds: number; citations: Citation[]; timedOut?: true }

export const TURN_LIMITS = { toolOutput: 12_000, rounds: 6, callsPerRound: 8, error: 500 } as const;
/** The turn's own words when its time is up: in a chat, and in Teams (where opening Teams is no help). */
export const TURN_TEXT = {
  timedOut: 'This is taking longer than usual. Ask me again in a moment, or open the chat in Teams.',
  timedOutInTeams: 'This is taking longer than usual. Ask me again in a moment.'
} as const;

const text = {
  unknownTool: (n: string) => `Unknown tool ${n}. Use only the tools you were given.`,
  cardShown: 'Here’s the card: nothing happens until you press its button.',
  tooLong: 'That took more steps than I can do in one go: tell me which part to do first.',
  tooMany: (n: number) => `Too many tool calls at once: at most ${n} a round. Call fewer.`,
  fakeEngineLine: 'Your last reply contained a record line such as [PROPOSED …] or [DONE …]. Only the system writes those, and nothing was proposed or done. Answer again: call propose to draft a change, or answer in plain words without those lines.'
};
/** The engine's own record lines, which only the system writes. */
const ENGINE_LINE = /\[(PROPOSED|DONE|UNVERIFIED|FAILED|UNKNOWN|SKIPPED|CANCELLED)\b[^\]\n]*\]/;

export async function runTurn(d: TurnDeps, userText: string, images: { dataUrl: string }[] = []): Promise<TurnResult> {
  const content: string | ContentPart[] = images.length
    ? [{ type: 'text', text: userText || '(see the image)' }, ...images.map(i => ({ type: 'image_url' as const, image_url: { url: i.dataUrl, detail: 'auto' as const } }))]
    : userText;
  const messages: ChatMessage[] = [{ role: 'system', content: d.system }, ...d.history, { role: 'user', content }];
  await d.memory('user', userText + (images.length ? ` [${images.length} image(s)]` : ''));
  const byName = new Map(d.tools.map(t => [t.name, t]));
  const calls: TurnResult['calls'] = [];
  const citations: Citation[] = [];
  let cards = 0, faked = false;
  const rounds = d.maxRounds ?? TURN_LIMITS.rounds;
  const perRound = d.maxToolCallsPerRound ?? TURN_LIMITS.callsPerRound;
  const timedOut = async (round: number): Promise<TurnResult> => {
    const reply = d.timedOutText ?? TURN_TEXT.timedOut;
    d.metric('engine.timeout', { round });
    await d.memory('assistant', reply);
    return { reply, calls, cards, rounds: round, citations, timedOut: true };
  };
  for (let round = 1; round <= rounds; round++) {
    if (d.signal?.aborted) return timedOut(round - 1);
    await d.emit({ type: 'typing' });
    let out: Awaited<ReturnType<ModelPort['chat']>>;
    try {
      out = await d.model.chat({ messages, tools: d.tools.map(t => ({ name: t.name, description: t.description, parameters: t.input })),
      maxTokens: d.maxTokens, ...(d.temperature !== undefined ? { temperature: d.temperature } : {}), ...(d.effort !== undefined ? { effort: d.effort } : {}),
      ...(d.tier ? { tier: d.tier } : {}), ...(d.signal ? { signal: d.signal } : {}) });
    } catch (e) { if (d.signal?.aborted) return timedOut(round); throw e; }
    d.metric('engine.model', { round, prompt: out.usage.prompt, cached: out.usage.cached, completion: out.usage.completion, deployment: out.deployment });
    if (!out.toolCalls.length) {
      let reply = (out.content || '').trim() || null;
      // A reply that imitates the engine's own record lines ("[PROPOSED …]", "[DONE …]") claims what never happened:
      // it is not sent; the model is told once and asked again, and a second one loses those lines.
      if (reply && ENGINE_LINE.test(reply)) {
        if (!faked && round < rounds) { faked = true; messages.push({ role: 'assistant', content: reply }, { role: 'system', content: text.fakeEngineLine }); d.metric('engine.fake_record', { round }); continue; }
        reply = reply.replace(new RegExp(ENGINE_LINE.source, 'g'), '').trim() || null;
      }
      if (reply) await d.memory('assistant', reply);
      return { reply, calls, cards, rounds: round, citations };
    }
    messages.push({ role: 'assistant', content: out.content, tool_calls: out.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) });
    let terminalReply: string | null = null, terminal = false;
    for (const [n, c] of out.toolCalls.entries()) {
      // Time is up: the calls not yet started are answered as not run, so the conversation stays well formed.
      if (d.signal?.aborted) { messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify({ error: 'Not run: the turn ran out of time.' }) }); continue; }
      const t = byName.get(c.name);
      let result: unknown;
      let ok = false;
      let args: Record<string, unknown> = {};
      let trusted = true;
      if (n >= perRound) result = { error: text.tooMany(perRound) };
      else if (!t) result = { error: text.unknownTool(c.name) };
      else {
        trusted = !!t.trusted;
        let parsed: unknown;
        try { parsed = JSON.parse(c.arguments || '{}'); } catch { parsed = undefined; }
        const v = parsed === undefined ? null : validate(t.input, parsed, { coerce: true });
        args = (v?.value ?? {}) as Record<string, unknown>;
        if (!v) result = { error: 'Invalid arguments: they were not valid JSON' };
        else if (!v.ok) result = { error: `Invalid arguments: ${v.problems.map(p => `${p.path || '/'} ${p.message}`).join('; ')}` };
        else {
          try {
            const r = await t.run(args);
            ok = true;
            result = r.data;
            if (r.card) { await d.emit({ type: 'card', card: r.card }); cards++; }
            if (r.memory) await d.memory('assistant', r.memory);
            if (r.citations?.length) citations.push(...r.citations);
            if (t.terminal && r.terminal !== false) { terminal = true; terminalReply = r.reply ?? terminalReply; }
          } catch (e) { result = { error: (e as Error).message.slice(0, TURN_LIMITS.error) }; trusted = true; }
        }
      }
      const counted = t?.uses ? t.uses(args) : c.name;
      if (counted !== null) calls.push({ name: counted, args, ok });
      d.metric('engine.tool', { name: c.name, ok, args: Object.keys(args).join(',') });
      const s = typeof result === 'string' ? result : JSON.stringify(result ?? null);
      const cut = s.length > TURN_LIMITS.toolOutput ? `${s.slice(0, TURN_LIMITS.toolOutput)}…(cut)` : s;
      messages.push({ role: 'tool', tool_call_id: c.id, content: trusted || !ok ? cut : fenceToolResult(c.name, result, TURN_LIMITS.toolOutput) });
    }
    if (terminal) {
      const reply = terminalReply || text.cardShown;
      await d.memory('assistant', reply);
      return { reply, calls, cards, rounds: round, citations };
    }
    if (d.signal?.aborted) return timedOut(round);
  }
  await d.memory('assistant', text.tooLong);
  return { reply: text.tooLong, calls, cards, rounds, citations };
}
