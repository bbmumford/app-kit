// Generic policy for an agent's OWN tools (its local actions and packs that run as the agent): roles from directory
// groups, actions × roles → rule, deny by default. Tools served by other apps are decided by those apps, as the person.
import type { Decision, Policy, PolicyRule, Principal } from '@bbmumford/bot-contracts';

export interface RecordFacts { participants?: string[]; requester?: string; subject?: string }

const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function ruleHolds(rule: PolicyRule, p: Principal, r: RecordFacts): boolean {
  switch (rule) {
    case 'any': case 'public': return true;
    case 'participant': return [...(r.participants ?? []), r.requester].some(x => same(x, p.oid) || same(x, p.email));
    case 'requester': return same(r.requester, p.oid) || same(r.requester, p.email);
    case 'self': return same(r.subject, p.oid) || same(r.subject, p.email);
  }
}

/** Deny by default: an action with no rule for any of the person's roles is refused. The first role whose rule holds wins. */
export function decide(p: Principal, policy: Policy, action: string, record: RecordFacts = {}): Decision {
  const rules = policy.actions[action];
  if (!rules) return { allowed: false, role: null, rule: 'not-in-policy' };
  for (const role of p.roles) {
    const rule = rules[role];
    if (rule && ruleHolds(rule, p, record)) return { allowed: true, role, rule };
  }
  return { allowed: false, role: null, rule: 'no-matching-rule' };
}

/** Problems in a policy: unknown roles, unknown rules, approvals that name nobody. Empty = good. */
export function validatePolicy(p: Policy): string[] {
  const out: string[] = [];
  const roles = new Set(p.roles.map(r => r.name));
  const rules: PolicyRule[] = ['any', 'participant', 'requester', 'self', 'public'];
  for (const r of p.roles) if (!r.everyone && !r.groups.length && !r.permission) out.push(`role ${r.name}: no groups, no permission and not everyone`);
  for (const [action, byRole] of Object.entries(p.actions)) {
    for (const [role, rule] of Object.entries(byRole)) {
      if (!roles.has(role)) out.push(`action ${action}: unknown role ${role}`);
      if (!rules.includes(rule)) out.push(`action ${action}: unknown rule ${rule}`);
    }
  }
  for (const [k, a] of Object.entries(p.approvals)) if (!a.approvers.length || a.count < 1) out.push(`approval ${k}: no approvers`);
  return out;
}

/** The roles a person holds: every role whose groups they're in (or that is everyone's). */
export function rolesFor(groups: readonly string[], policy: Policy): string[] {
  const g = new Set(groups.map(x => x.toLowerCase()));
  return policy.roles.filter(r => r.everyone || r.groups.some(x => g.has(x.toLowerCase()))).map(r => r.name);
}
