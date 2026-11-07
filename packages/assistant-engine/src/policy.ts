// Generic policy: the same model in every assistant (roles from groups, actions x roles -> rule, deny by default).
import type { Decision, PersonRef, Policy, Principal } from '@bbmumford/bot-contracts';
import { notImplemented } from './internal.js';

export function decide(_p: Principal, _policy: Policy, _action: string, _record: { participants?: string[]; requester?: string; subject?: string }): Decision {
  return notImplemented('decide');
}
export function validatePolicy(_p: Policy): string[] { return notImplemented('validatePolicy'); }

/** Resolves who someone is. Adapters: Graph checkMemberGroups (chunked), app roles, a host's permission system. Fails closed. */
export interface PrincipalResolver { resolve(person: PersonRef): Promise<Principal> }
