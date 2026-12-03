// Teams single sign-on through the Bot Framework token service. Teams gets the person's token for the agent's own
// registration silently (the OAuth card's token exchange resource) and sends it in a `signin/tokenExchange` invoke;
// the token service swaps it for the connection's token and keeps it, refreshed, for that person. The agent asks the
// token service for it when a tool needs the person's token (on-behalf-of). No token ever reaches the model or a log.
import type { HttpClient } from '@bbmumford/core';
import { BOT_CONNECTOR_SCOPE } from './teams-connector.js';

export const TOKEN_SERVICE = 'https://token.botframework.com';

export interface UserToken { token: string; expiresOnMs: number }

export interface BotTokenService {
  /** The person's token for the connection, if the token service holds one (`code`: a magic code from a sign-in card). */
  getToken(userId: string, channelId: string, code?: string): Promise<UserToken | null>;
  /** Teams' SSO token → the connection's token, kept by the token service. Null when it can't be exchanged. */
  exchange(userId: string, channelId: string, token: string): Promise<UserToken | null>;
  signOut(userId: string, channelId: string): Promise<void>;
}

export interface TokenServiceOptions {
  http: HttpClient;
  /** The OAuth connection's name on the bot resource. */
  connectionName: string;
  /** The token service (a regional one where the bot's data must stay in a region). */
  endpoint?: string;
  /** The bot's own token scope (the Bot Connector's). */
  scope?: string;
  now?: () => number;
}

type TokenResponse = { token?: string; expiration?: string };

export function botTokenService(o: TokenServiceOptions): BotTokenService {
  const base = (o.endpoint ?? TOKEN_SERVICE).replace(/\/$/, '');
  const scope = o.scope ?? BOT_CONNECTOR_SCOPE;
  const now = o.now ?? Date.now;
  const cache = new Map<string, UserToken>();
  const q = (userId: string, channelId: string, extra: Record<string, string> = {}) =>
    new URLSearchParams({ userId, connectionName: o.connectionName, channelId, ...extra }).toString();
  const asToken = (b: TokenResponse | undefined): UserToken | null => {
    if (!b?.token) return null;
    const exp = b.expiration ? Date.parse(b.expiration) : NaN;
    return { token: b.token, expiresOnMs: Number.isFinite(exp) ? exp : now() + 30 * 60_000 };
  };
  return {
    async getToken(userId, channelId, code) {
      const k = `${channelId}|${userId}`;
      const hit = cache.get(k);
      if (!code && hit && hit.expiresOnMs - 5 * 60_000 > now()) return hit;
      const r = await o.http.send<TokenResponse>({ method: 'GET', url: `${base}/api/usertoken/GetToken?${q(userId, channelId, code ? { code } : {})}`, scope });
      const t = r.status === 200 ? asToken(r.body) : null;
      if (t) cache.set(k, t); else cache.delete(k);
      return t;
    },
    async exchange(userId, channelId, token) {
      const r = await o.http.send<TokenResponse>({ method: 'POST', url: `${base}/api/usertoken/exchange?${q(userId, channelId)}`, scope, body: { token } });
      const t = r.status === 200 ? asToken(r.body) : null;
      if (t) cache.set(`${channelId}|${userId}`, t);
      return t;
    },
    async signOut(userId, channelId) {
      cache.delete(`${channelId}|${userId}`);
      await o.http.send({ method: 'DELETE', url: `${base}/api/usertoken/SignOut?${q(userId, channelId)}`, scope });
    }
  };
}

export interface TeamsSso {
  tokens: BotTokenService;
  connectionName: string;
  /** The OAuth card's token exchange resource: the agent registration's id and its Application ID URI. */
  resource: { id: string; uri: string };
  /** Send the sign-in card in a 1:1 chat when the token service holds no token for the person (at most hourly). */
  prompt?: 'personal' | 'never';
  /** The card's text. */
  text?: string;
}
