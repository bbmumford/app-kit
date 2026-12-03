/**
 * Branded ids: a channel user id ("29:..."), a chat member MRI ("8:orgid:...") and an Entra object id cannot be mixed
 * up at compile time. The Entra object id is the ONLY person id the kit accepts across channels and apps: "29:" ids are
 * valid only for the bot that received them, and a UPN or e-mail is not an identity.
 */
export type Brand<T, B extends string> = T & { readonly __brand: B };
export type EntraObjectId = Brand<string, 'EntraObjectId'>;
export type TenantId = Brand<string, 'TenantId'>;
/** "29:..." - valid only for the bot that received it. */
export type ChannelUserId = Brand<string, 'ChannelUserId'>;
/** A channel's own conversation id (Teams "a:..." / "19:...", a web chat id, a mail thread id). */
export type ConversationId = Brand<string, 'ConversationId'>;
export type ActivityId = Brand<string, 'ActivityId'>;

export interface PersonRef {
  tenantId: TenantId;
  oid: EntraObjectId;
  channelUserId?: ChannelUserId;
  name?: string;
  /** Display and mail only: never an identity decision. */
  email?: string;
}

export type ParsedPerson =
  | { ok: true; person: PersonRef }
  | { ok: false; reason: 'upn_needs_lookup' | 'channel_id_needs_ref' | 'unrecognised' };

const OID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Accepts an aadObjectId or an "8:orgid:<oid>" chat member MRI (stripped to the oid), refuses a "29:<id>" (it needs the
 * stored conversation ref to map) and a UPN / e-mail (resolve through the directory first). The Bot Connector answers
 * 400 BadArgument when a create-conversation call carries the "8:orgid:" MRI as the member id, so callers must pass
 * the plain object id this returns.
 */
export function parsePersonId(raw: string, tenantId: TenantId): ParsedPerson {
  const s = String(raw ?? '').trim();
  if (s.startsWith('29:')) return { ok: false, reason: 'channel_id_needs_ref' };
  if (s.includes('@')) return { ok: false, reason: 'upn_needs_lookup' };
  const oid = s.toLowerCase().startsWith('8:orgid:') ? s.slice('8:orgid:'.length) : s;
  if (!OID.test(oid)) return { ok: false, reason: 'unrecognised' };
  return { ok: true, person: { tenantId, oid: oid.toLowerCase() as EntraObjectId } };
}

/** The principal text for a person (`user:<oid>`), the form audits and audience expressions use. */
export const personPrincipal = (p: Pick<PersonRef, 'oid'>): string => `user:${String(p.oid).toLowerCase()}`;
/** The principal text for an agent (`agent:<key>`). */
export const agentPrincipal = (key: string): string => `agent:${key}`;
