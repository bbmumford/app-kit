import { describe, expect, it } from 'vitest';
import { initialState, ndjson, reduce, type ChatEvent } from '../src/reducer.js';

const card = (state: string) => ({ kind: 'plan', title: 'Check and confirm', blocks: [{ type: 'step', index: 0, state, summary: 'Close 1', actions: state === 'proposed' ? [{ title: 'Confirm', verb: 'plan.run', data: { plan: 'p1', step: 0 } }] : [] }], actions: [] });

describe('chat state', () => {
  it('a turn: the person\'s line, typing, text with sources, a plan card replaced in place, the conversation id', () => {
    const events: ChatEvent[] = [
      { type: 'send', text: 'close 1', id: 'x' }, { type: 'typing' }, { type: 'text', text: 'Here’s the card.', final: true },
      { type: 'citations', citations: [{ label: 'Ticket 1', ref: 'ticket:1' }] }, { type: 'card', key: 'plan:p1', card: card('proposed') }, { type: 'done', reply: null }, { type: 'end', conversationId: 'c1' },
      { type: 'press' }, { type: 'card', key: 'plan:p1', card: card('done') }, { type: 'end', conversationId: 'c1' }
    ];
    const s = events.reduce(reduce, initialState());
    expect(s.items.map(i => i.role)).toEqual(['person', 'agent', 'card']);
    expect(s.items[1]).toMatchObject({ citations: [{ ref: 'ticket:1' }] });
    expect(s.items[2]).toMatchObject({ key: 'plan:p1', card: { blocks: [{ state: 'done' }] } });
    expect(s).toMatchObject({ busy: false, typing: false, conversationId: 'c1' });
  });

  it('a step-up waits for the host, and a failure says so', () => {
    let s = reduce(initialState(), { type: 'stepUp', claims: '{"x":1}', reason: 'Confirm who you are.' });
    expect(s.stepUp).toEqual({ claims: '{"x":1}', reason: 'Confirm who you are.' });
    s = reduce(s, { type: 'stepUpDone' });
    expect(s.stepUp).toBeNull();
    expect(reduce(s, { type: 'failed', message: 'Try again.' }).error).toBe('Try again.');
  });

  it('parses a stream split anywhere', () => {
    const p = ndjson();
    expect(p.push('{"type":"typ')).toEqual([]);
    expect(p.push('ing"}\n{"type":"done","reply":null}\n{"type":"end",')).toEqual([{ type: 'typing' }, { type: 'done', reply: null }]);
    expect(p.push('"conversationId":"c"}')).toEqual([]);
    expect(p.flush()).toEqual([{ type: 'end', conversationId: 'c' }]);
  });
});
