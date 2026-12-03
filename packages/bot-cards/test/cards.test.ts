import { describe, expect, it } from 'vitest';
import type { Plan } from '@bbmumford/bot-contracts';
import { assertSize, attachment, renderAdaptive, toText, toWebView, typedOf } from '../src/index.js';

const o = { universalActions: true, theme: { productName: 'Helper' } };
const plan = (over: Partial<Plan> = {}): Plan => ({
  id: 'p1', agent: 'helper', conversationId: 'c1', principal: 'user:a', principalName: 'Alex', state: 'open', createdAt: '2026-01-01T00:00:00Z',
  steps: [
    { capability: 'desk/close_ticket', input: { id: '1' }, card: { summary: 'Close ticket 1', lines: ['Status: Open → Closed'] }, confirm: 'confirm', target: 'ticket:1', state: 'done', attempt: 1, outcome: 'Close ticket 1: done.', evidence: 'status is Closed' },
    { capability: 'desk/delete_ticket', input: { id: '2' }, card: { summary: 'Delete ticket 2' }, confirm: 'typed', phrase: 'delete 2', target: 'ticket:2', state: 'proposed', attempt: 0 },
    { capability: 'desk/notify', input: {}, card: { summary: 'Tell the requester' }, confirm: 'confirm', target: null, state: 'proposed', attempt: 0 }
  ], ...over
});

describe('plan card', () => {
  it('shows each step, buttons only on the next step for its person, and ids only in data', () => {
    const c = renderAdaptive({ kind: 'plan', plan: plan() }, o);
    const json = JSON.stringify(c);
    expect(json).toContain('Close ticket 1');
    expect(json).toContain('Checked: status is Closed');
    expect(json).toContain('"id":"s1_typed"');
    expect(json).toContain('Waiting for the step before.');
    expect(json).toContain('"verb":"plan.run"');
    expect(json).not.toContain('"id":"2"');                      // inputs never travel on the card
    const viewer = JSON.stringify(renderAdaptive({ kind: 'plan', plan: plan(), controls: false }, o));
    expect(viewer).not.toContain('plan.run');
    expect(typedOf({ s1_typed: 'delete 2' }, 1)).toBe('delete 2');
  });

  it('an unverified step says so and shows the evidence; Submit when Universal Actions are off', () => {
    const p = plan();
    p.steps[0] = { ...p.steps[0]!, state: 'unverified', evidence: 'status is still Open' };
    const json = JSON.stringify(renderAdaptive({ kind: 'plan', plan: p }, { ...o, universalActions: false }));
    expect(json).toContain("reading it back didn't confirm it: status is still Open");
    expect(json).toContain('Action.Submit');
    expect(json).not.toContain('Action.Execute');
  });
});

describe('other cards and hosts', () => {
  it('renders notices, alerts, facts tables, step-up and errors; the size guard holds', () => {
    expect(JSON.stringify(renderAdaptive({ kind: 'alert', severity: 'major', state: 'firing', key: 'a1', title: 'Disk full', facts: [{ label: 'Host', value: 'web-1' }],
      actions: [{ title: 'Acknowledge', verb: 'alert.ack', data: { key: 'a1' } }] }, o))).toContain('FIRING');
    expect(JSON.stringify(renderAdaptive({ kind: 'facts', title: 'Tickets', facts: [], columns: ['#', 'Subject'], rows: [{ cells: ['1', 'Printer'] }] }, o))).toContain('"type":"Table"');
    expect(JSON.stringify(renderAdaptive({ kind: 'stepUp', title: 'Confirm who you are', reason: 'This needs MFA.', openUrl: 'https://app.example.test/chat?plan=p1' }, o))).toContain('Action.OpenUrl');
    expect(attachment({ kind: 'signin', text: 'Sign in', tokenExchangeResource: { id: 'x', uri: 'api://x' } }, o).contentType).toBe('application/vnd.microsoft.card.oauth');
    expect(() => assertSize({ body: 'x'.repeat(30_000) })).toThrow(/over the/);
  });

  it('the web view and text say the same thing', () => {
    const v = toWebView({ kind: 'plan', plan: plan() });
    expect(v.blocks.filter(b => b.type === 'step')).toHaveLength(3);
    const step1 = v.blocks.find(b => b.type === 'step' && b.index === 1);
    expect(step1).toMatchObject({ phrase: 'delete 2', actions: [{ verb: 'plan.run' }, { verb: 'plan.skip' }] });
    expect(toText({ kind: 'plan', plan: plan() })).toContain('2. [proposed] Delete ticket 2');
  });
});
