import type { EntraObjectId } from './ids.js';

/** Deny by default: an action with no rule for any of the person's roles is refused. */
export type PolicyRule = 'any' | 'participant' | 'requester' | 'self' | 'public';
export interface RoleDef { name: string; groups: string[]; everyone?: boolean; permission?: string | null; seeInternal: boolean }
export interface ApprovalPolicy { approvers: string[]; count: number; expireMinutes: number; grantMinutes: number; label: string }
export interface Policy {
  roles: RoleDef[];
  /** action -> role -> rule; absent = deny. */
  actions: Record<string, Record<string, PolicyRule>>;
  approvals: Record<string, ApprovalPolicy>;
}
export interface Principal { oid: EntraObjectId; name: string; email?: string; groups: string[]; roles: string[]; seeInternal: boolean }
export interface Decision { allowed: boolean; role: string | null; rule: PolicyRule | 'not-in-policy' | 'no-matching-rule' }
