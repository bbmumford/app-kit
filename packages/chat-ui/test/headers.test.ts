import { describe, expect, it } from 'vitest';
import { chatRequestHeaders } from '../src/element.js';

describe('chat request headers', () => {
  it('sends the token as a bearer Authorization by default, always as JSON', () => {
    expect(chatRequestHeaders({}, 't1')).toEqual({ authorization: 'Bearer t1', 'content-type': 'application/json' });
  });
  it('lets a host behind a gateway that rewrites Authorization send the token in a header of its own', () => {
    const h = chatRequestHeaders({ headers: t => ({ 'x-host-delegated': t }) }, 't2');
    expect(h).toEqual({ 'x-host-delegated': 't2', 'content-type': 'application/json' });
    expect(h).not.toHaveProperty('authorization');
  });
  it('never lets the host change the content type', () => {
    expect(chatRequestHeaders({ headers: t => ({ 'Content-Type': 'text/plain', authorization: `Bearer ${t}` }) }, 't3'))
      .toEqual({ authorization: 'Bearer t3', 'content-type': 'application/json' });
  });
});
