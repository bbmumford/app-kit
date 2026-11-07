import type { KitError } from './errors.js';
import type { Plan } from './plans.js';

export interface CardField { id: string; label: string; type: 'text' | 'multiline' | 'choice' | 'multichoice' | 'toggle' | 'date' | 'time'; required?: boolean; max?: number; choices?: (string | { title: string; value: string })[] }
export interface CardAction { title: string; verb: string; data?: Record<string, unknown>; style?: 'positive' | 'destructive'; url?: string }
/** No brand colours in code: the theme names a product, an icon and one of the host's semantic accents. */
export interface CardTheme { productName: string; iconUrl?: string; accent?: 'accent' | 'good' | 'attention' | 'warning' }

/** What a bot wants shown; @bbmumford/bot-cards renders it as an Adaptive Card 1.5. */
export type CardModel =
  | { kind: 'plan'; plan: Plan; fields: Record<string, CardField[]>; grants: Record<number, string | undefined> }
  | { kind: 'approval'; plan: Plan; index: number; requestId: string; approvers: string }
  | { kind: 'notice'; tone: 'info' | 'change' | 'outage' | 'done' | 'warning' | 'celebration'; title: string; facts: { label: string; value: string }[]; body?: string; image?: string; actions?: CardAction[] }
  | { kind: 'alert'; severity: 'critical' | 'major' | 'minor' | 'info'; state: 'firing' | 'acknowledged' | 'resolved'; key: string; title: string; facts: { label: string; value: string }[]; actions?: CardAction[] }
  | { kind: 'signin'; text: string; connection?: string; tokenExchangeResource: { id: string; uri: string } }
  | { kind: 'error'; error: KitError }
  /** Validated against the 1.5 schema and the size guard. */
  | { kind: 'raw'; adaptiveCard: Record<string, unknown> };
