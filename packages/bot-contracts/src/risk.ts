/**
 * What running a tool can do: one vocabulary for every MCP server, tool pack and local action the agents use (the
 * hub's own set). Read; change only the owning app (internal); tell people (external-notify: notices, e-mail, posts);
 * change a system outside the owning app (external-write); or remove something for good (destructive).
 *
 * - Tenant data may RAISE a tool's class, never lower it.
 * - A tool with no declared class, or one this vocabulary doesn't know, counts as destructive.
 * - Each class has a confirmation floor: a tool may ask for more, never less.
 */
export type Risk = 'read' | 'internal' | 'external-notify' | 'external-write' | 'destructive';
export const RISKS: readonly Risk[] = ['read', 'internal', 'external-notify', 'external-write', 'destructive'];
/** Risks that need a second publisher when a definition turns such a tool on. */
export const SECOND_PUBLISHER_RISKS: readonly Risk[] = ['external-write', 'destructive'];
export const isExternalRisk = (r: Risk): boolean => r === 'external-notify' || r === 'external-write';

export type ConfirmLevel = 'none' | 'confirm' | 'typed';
export const CONFIRM_ORDER: readonly ConfirmLevel[] = ['none', 'confirm', 'typed'];

/** The class as declared, or destructive when it is missing or unknown. */
export const riskOf = (declared: unknown): Risk => (RISKS as readonly unknown[]).includes(declared) ? declared as Risk : 'destructive';

/** The higher of two classes (raise only). */
export const maxRisk = (a: Risk, b: Risk): Risk => (RISKS.indexOf(a) >= RISKS.indexOf(b) ? a : b);
export const maxConfirm = (a: ConfirmLevel, b: ConfirmLevel): ConfirmLevel => (CONFIRM_ORDER.indexOf(a) >= CONFIRM_ORDER.indexOf(b) ? a : b);

/** The least confirmation each class takes. */
export const CONFIRM_FLOOR: Readonly<Record<Risk, ConfirmLevel>> = {
  read: 'none', internal: 'none', 'external-notify': 'confirm', 'external-write': 'confirm', destructive: 'typed'
};

/** A tool's confirmation: what it declares, never below its class's floor. */
export const confirmFor = (risk: Risk, declared: ConfirmLevel = 'none'): ConfirmLevel => maxConfirm(CONFIRM_FLOOR[risk], declared);

/** How far an agent may go with a tool on its own (per agent × tool × scope, as data). */
export type Autonomy = 'shadow' | 'propose' | 'act';
/** Defaults: reads act; internal tell-or-record acts when the tool needs no confirmation; everything else proposes. */
export function defaultAutonomy(risk: Risk, confirm: ConfirmLevel): Autonomy {
  if (risk === 'read') return 'act';
  if (risk === 'internal' && confirm === 'none') return 'act';
  return 'propose';
}
