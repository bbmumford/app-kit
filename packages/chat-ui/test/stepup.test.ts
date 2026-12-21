import { describe, expect, it } from 'vitest';
import { handOverStepUp } from '../src/element.js';

const challenge = { claims: '{"access_token":{"acrs":{"essential":true,"value":"c1"}}}', reason: 'Confirm it is you to carry on.' };

describe('a step-up handed to the host', () => {
  it('carries on (the last message or press again) once the host has signed the person in again', async () => {
    const seen: string[][] = []; let carried = 0;
    const ok = await handOverStepUp({ stepUp: async (c, r) => { seen.push([c, r]); return true; } }, challenge, async () => { carried++; });
    expect(ok).toBe(true);
    expect(seen).toEqual([[challenge.claims, challenge.reason]]);
    expect(carried).toBe(1);
  });
  it('waits when the host declines or fails, and when the host has no sign-in of its own', async () => {
    let carried = 0;
    const carry = async () => { carried++; };
    expect(await handOverStepUp({ stepUp: async () => false }, challenge, carry)).toBe(false);
    expect(await handOverStepUp({ stepUp: async () => { throw new Error('closed'); } }, challenge, carry)).toBe(false);
    expect(await handOverStepUp({}, challenge, carry)).toBe(false);
    expect(await handOverStepUp({ stepUp: async () => true }, null, carry)).toBe(false);
    expect(carried).toBe(0);
  });
});
