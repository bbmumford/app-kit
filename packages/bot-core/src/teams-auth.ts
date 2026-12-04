// Inbound Bot Connector requests, checked one way for every agent. RS256 against the Bot Framework's published keys
// (re-read at once on an unknown kid, rate-limited, keeping the keys it has when a re-read fails); exp AND nbf required
// with a small skew; the issuer (Bot Framework, plus the tenant's Entra issuers only when enabled); the audience is one
// of the bot's app ids; the key endorsed for the activity's channel, which must be one the bot serves; the serviceurl
// claim equals the activity's serviceUrl, whose host is on the allow-list; the tenant pinned, failing closed. Every
// refusal has a reason (recorded as `channel.activity`), never a silent 401.
//
// HARD CONSTRAINT: the host must deliver the ORIGINAL Authorization header. A Static Web App linked-API proxy can
// replace it; `authorization_rewritten` names that case.
import { createKeySet, decodeJwt, hostAllowed, verifyJwt, type FetchLike, type KeySet } from '@bbmumford/core';

export type RefusalReason =
  | 'no_token' | 'malformed' | 'bad_alg' | 'unknown_kid' | 'keys_unavailable' | 'bad_signature' | 'issuer' | 'audience'
  | 'no_exp' | 'no_nbf' | 'expired' | 'not_yet_valid' | 'endorsement' | 'channel' | 'service_url' | 'tenant' | 'authorization_rewritten';

export interface InboundAuthenticator {
  verify(headers: Record<string, string | undefined>, activity: { serviceUrl?: string; channelId?: string; conversation?: { tenantId?: string }; channelData?: { tenant?: { id?: string } } }):
    Promise<{ ok: true; appId: string } | { ok: false; status: 401 | 403; reason: RefusalReason }>;
}

export const BOT_FRAMEWORK_ISSUER = 'https://api.botframework.com';
export const BOT_FRAMEWORK_METADATA = 'https://login.botframework.com/v1/.well-known/openidconfiguration';
export const DEFAULT_SERVICE_HOSTS = ['smba.trafficmanager.net', '*.botframework.com'];

export interface VerifierOptions {
  appIds: string[];
  /** Exactly the tenants served; required, no default. */
  tenants: string[];
  channels?: string[];
  keys?: KeySet;
  fetch?: FetchLike;
  serviceUrlHosts?: string[];
  /** Also accept the tenant's Entra issuers (single-tenant and managed-identity bots), off by default. */
  entraIssuers?: boolean;
  clockSkewSec?: number;
  now?: () => number;
}

const header = (h: Record<string, string | undefined>, name: string) => { const k = Object.keys(h).find(x => x.toLowerCase() === name); return k ? h[k] : undefined; };

export function createBotFrameworkVerifier(o: VerifierOptions): InboundAuthenticator {
  if (!o.tenants.length) throw new Error('The bot must name the tenants it serves');
  const keys = o.keys ?? createKeySet({ metadataUri: BOT_FRAMEWORK_METADATA, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.now ? { now: o.now } : {}) });
  const channels = o.channels ?? ['msteams'];
  const tenants = o.tenants.map(t => t.toLowerCase());
  const issuers = new Set([BOT_FRAMEWORK_ISSUER, ...(o.entraIssuers ? tenants.flatMap(t => [`https://sts.windows.net/${t}/`, `https://login.microsoftonline.com/${t}/v2.0`]) : [])]);
  return {
    async verify(headers, activity) {
      const auth = header(headers, 'authorization') ?? '';
      const token = /^Bearer\s+(.+)$/i.exec(auth)?.[1] ?? null;
      if (!token) return { ok: false, status: 401, reason: 'no_token' };
      const v = await verifyJwt(token, { keys, issuers: iss => issuers.has(iss), audiences: o.appIds, clockSkewSec: o.clockSkewSec ?? 300, requireNbf: true, ...(o.now ? { now: o.now } : {}) });
      if (!v.ok) {
        const p = decodeJwt(token)?.payload;
        const rewritten = p && !issuers.has(String(p.iss ?? '')) && !o.appIds.includes(String(p.aud ?? ''));
        return { ok: false, status: 401, reason: (v.reason === 'issuer' || v.reason === 'audience' || v.reason === 'unknown_kid') && rewritten ? 'authorization_rewritten' : v.reason };
      }
      // a token for several audiences is refused even when this bot is one of them
      if (Array.isArray(v.claims.aud) && (v.claims.aud.length !== 1 || !o.appIds.includes(String(v.claims.aud[0])))) return { ok: false, status: 401, reason: 'audience' };
      const channel = String(activity.channelId ?? '');
      if (!channels.includes(channel)) return { ok: false, status: 403, reason: 'channel' };
      if (v.claims.iss === BOT_FRAMEWORK_ISSUER && Array.isArray(v.jwk.endorsements) && !v.jwk.endorsements.includes(channel)) return { ok: false, status: 403, reason: 'endorsement' };
      const su = String(activity.serviceUrl ?? '');
      const bare = (u: string) => u.replace(/\/+$/, '');                    // a trailing slash is no difference
      if (v.claims.iss === BOT_FRAMEWORK_ISSUER && (!v.claims.serviceurl || bare(String(v.claims.serviceurl)) !== bare(su))) return { ok: false, status: 403, reason: 'service_url' };
      if (!hostAllowed(su, o.serviceUrlHosts ?? DEFAULT_SERVICE_HOSTS)) return { ok: false, status: 403, reason: 'service_url' };
      const tenant = String(activity.conversation?.tenantId ?? activity.channelData?.tenant?.id ?? '').toLowerCase();
      if (!tenants.includes(tenant)) return { ok: false, status: 403, reason: 'tenant' };
      const aud = Array.isArray(v.claims.aud) ? String(v.claims.aud[0]) : String(v.claims.aud);
      return { ok: true, appId: aud };
    }
  };
}
