/**
 * Branded ids: a channel user id ("29:..."), a chat member MRI ("8:orgid:...") and an Entra object id cannot be mixed
 * up at compile time. The Entra object id is the ONLY person id the kit accepts across bots: "29:" ids are valid only
 * for the bot that received them, and Teams cannot address a person by UPN or e-mail.
 */
export type Brand<T, B extends string> = T & { readonly __brand: B };
export type EntraObjectId = Brand<string, 'EntraObjectId'>;
export type TenantId = Brand<string, 'TenantId'>;
/** "29:..." - valid only for the bot that received it. */
export type ChannelUserId = Brand<string, 'ChannelUserId'>;
/** "a:..." personal, "19:...@thread.v2" group chat, "19:...@thread.tacv2" channel. */
export type ConversationId = Brand<string, 'ConversationId'>;
export type ActivityId = Brand<string, 'ActivityId'>;

export interface PersonRef {
  tenantId: TenantId;
  oid: EntraObjectId;
  channelUserId?: ChannelUserId;
  name?: string;
  email?: string;
}

export type ParsedPerson =
  | { ok: true; person: PersonRef }
  | { ok: false; reason: 'upn_needs_lookup' | 'channel_id_needs_ref' | 'unrecognised' };

/**
 * Accepts an aadObjectId or an "8:orgid:<oid>" chat member MRI (stripped to the oid), refuses a "29:<id>" (it needs the
 * stored conversation ref to map) and a UPN / e-mail (resolve through Graph first). The Bot Connector answers
 * 400 BadArgument when a create-conversation call carries the "8:orgid:" MRI as the member id, so callers must pass
 * the plain object id this returns.
 */
export function parsePersonId(_raw: string, _tenantId: TenantId): ParsedPerson {
  throw new Error('parsePersonId is not implemented yet');
}
