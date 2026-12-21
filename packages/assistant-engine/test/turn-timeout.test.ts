// A turn's time (budgets.turnTimeoutMs, and a channel's own limit): at the deadline the model call in flight is
// abandoned and no further round or tool call starts; a tool already running finishes (a confirmed write is never cut
// off); the turn ends with its plain words for it.
import { describe, expect, it } from 'vitest';
import { runTurn, turnTimeoutFor, TURN_TEXT, type AgentTool, type ChatOut, type ModelPort } from '../src/index.js';

const usage = { prompt: 1, cached: 0, completion: 1 };
const said = (): { memory: string[]; deps: { emit: () => Promise<void>; memory: (r: string, l: string) => Promise<void>; metric: () => void } } => {
  const memory: string[] = [];
  return { memory, deps: { emit: async () => undefined, memory: async (_r, l) => { memory.push(l); }, metric: () => undefined } };
};
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('a turn runs out of time', () => {
  it('abandons the model call in flight and says so plainly', async () => {
    let calls = 0;
    const model: ModelPort = { json: async () => { throw new Error('unused'); }, chat: r => { calls++; return new Promise<ChatOut>((_ok, no) => r.signal?.addEventListener('abort', () => no(new Error('aborted')))); } };
    const clock = new AbortController(); setTimeout(() => clock.abort(), 20);
    const s = said();
    const r = await runTurn({ model, maxTokens: 100, system: 'sys', history: [], tools: [], ...s.deps, signal: clock.signal }, 'how are the loans?');
    expect(r).toMatchObject({ reply: TURN_TEXT.timedOut, timedOut: true, rounds: 1 });
    expect(calls).toBe(1);
    expect(s.memory.at(-1)).toBe(TURN_TEXT.timedOut);
  });

  it('lets a running tool finish, starts no other call or round, and ends', async () => {
    const ran: string[] = [];
    const slow: AgentTool = { name: 'loans_find', description: 'find', input: { type: 'object' }, run: async () => { ran.push('find'); await wait(40); ran.push('find done'); return { data: { loans: 2 } }; } };
    const other: AgentTool = { name: 'loans_close', description: 'close', input: { type: 'object' }, run: async () => { ran.push('close'); return { data: 'closed' }; } };
    let calls = 0;
    const model: ModelPort = { json: async () => { throw new Error('unused'); }, chat: async () => { calls++; return { content: null, toolCalls: [{ id: 'a', name: 'loans_find', arguments: '{}' }, { id: 'b', name: 'loans_close', arguments: '{}' }], usage, deployment: 'chat' }; } };
    const clock = new AbortController(); setTimeout(() => clock.abort(), 10);
    const s = said();
    const r = await runTurn({ model, maxTokens: 100, system: 'sys', history: [], tools: [slow, other], ...s.deps, signal: clock.signal, timedOutText: TURN_TEXT.timedOutInTeams }, 'close the old loan');
    expect(ran).toEqual(['find', 'find done']);                     // the running call finished; the next never started
    expect(calls).toBe(1);                                          // no second round
    expect(r).toMatchObject({ reply: TURN_TEXT.timedOutInTeams, timedOut: true, rounds: 1 });
    expect(r.calls.map(c => [c.name, c.ok])).toEqual([['loans_find', true]]);
  });

  it('takes a channel\'s own limit in place of the agent\'s', () => {
    const b = { turnTimeoutMs: 90_000, turnTimeoutMsByChannel: { web: 35_000 } };
    expect(turnTimeoutFor(b, 'web')).toBe(35_000);
    expect(turnTimeoutFor(b, 'teams')).toBe(90_000);
    expect(turnTimeoutFor({ turnTimeoutMs: 60_000 }, 'web')).toBe(60_000);
  });
});
