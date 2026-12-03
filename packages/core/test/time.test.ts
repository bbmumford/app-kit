import { describe, expect, it } from 'vitest';
import { createHttpClient, formatLocalWindow, fromLocalStamp, keyVaultSecrets, staticTokens, toLocalStamp, type FetchLike } from '../src/index.js';

const ZONE = 'Europe/Berlin';

describe('wall-clock times', () => {
  it('round-trips local stamps on both sides of a daylight-saving change', () => {
    expect(new Date(fromLocalStamp('2026-01-15T09:00', ZONE)).toISOString()).toBe('2026-01-15T08:00:00.000Z');      // +1
    expect(new Date(fromLocalStamp('2026-07-01 17:30', ZONE)).toISOString()).toBe('2026-07-01T15:30:00.000Z');      // +2
    expect(toLocalStamp(Date.parse('2026-07-01T15:30:00Z'), ZONE)).toBe('2026-07-01T17:30');
    expect(toLocalStamp(null, ZONE)).toBeNull();
    // 2:30 am on 29 Mar 2026 doesn't exist in Berlin (clocks go 2 → 3): it moves forward by the gap
    expect(toLocalStamp(fromLocalStamp('2026-03-29T02:30', ZONE), ZONE)).toBe('2026-03-29T03:30');
    expect(() => fromLocalStamp('tomorrow 9pm', ZONE)).toThrow(/yyyy-MM-ddTHH:mm/);
    expect(() => fromLocalStamp('2026-13-01T09:00', ZONE)).toThrow(/not a real/);
  });

  it('formats a window with the end date only when it differs', () => {
    expect(formatLocalWindow('2026-10-21T19:00', '2026-10-21T19:30')).toBe('Wed 21 Oct 2026, 7:00 pm - 7:30 pm');
    expect(formatLocalWindow('2026-10-21T23:00', '2026-10-22T00:15')).toBe('Wed 21 Oct 2026, 11:00 pm - Thu 22 Oct 2026, 12:15 am');
    expect(formatLocalWindow('2026-10-21T12:05')).toBe('Wed 21 Oct 2026, 12:05 pm');
  });
});

describe('key vault secrets', () => {
  it('reads by name as the app, keeps expiry and tags, and answers null for missing or refused', async () => {
    const calls: { url: string; auth: string }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, auth: init.headers.authorization ?? '' });
      const ok = url.includes('/secrets/there');
      const body = ok ? { value: 'v', attributes: { exp: 1_900_000_000 }, tags: { mintedAt: 'x' } } : { error: { code: 'SecretNotFound' } };
      return { status: ok ? 200 : url.includes('/secrets/refused') ? 403 : 404, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(body) };
    };
    const kv = keyVaultSecrets(createHttpClient({ allowHosts: ['*.vault.azure.net'], tokens: staticTokens('mi'), fetch }), 'kv-test');
    expect(await kv.get('there')).toEqual({ value: 'v', expiresOnMs: 1_900_000_000_000, tags: { mintedAt: 'x' } });
    expect(await kv.get('missing')).toBeNull();
    expect(await kv.get('refused')).toBeNull();
    expect(calls[0]).toMatchObject({ url: 'https://kv-test.vault.azure.net/secrets/there?api-version=7.4', auth: 'Bearer mi' });
  });
});
