import type { KitError } from './errors.js';
import type { Plan, StepCard } from './plans.js';

/** One input on a button's fold-out form. Its value comes back in the press's data as `q_<id>`. */
export interface CardInput { id: string; label: string; type: 'text' | 'choice'; value?: string; required?: boolean; maxLength?: number; multiline?: boolean; choices?: { title: string; value: string }[] }
/** A button. With `form`, the button folds out the inputs and a submit button that sends the verb and data. */
export interface CardAction { title: string; verb: string; data?: Record<string, unknown>; style?: 'positive' | 'destructive'; url?: string; form?: { inputs: CardInput[]; submit: string } }
export interface Fact { label: string; value: string }
/** No brand colours in code: the theme names a product, an icon and one of the host's semantic accents. */
export interface CardTheme { productName: string; iconUrl?: string; accent?: 'accent' | 'good' | 'attention' | 'warning' }

/** What an agent wants shown; @bbmumford/bot-cards renders it for each host (Adaptive Card 1.5, the web chat, text). */
export type CardModel =
  /** A plan: its steps, each with its state and (for the person it acts for) its button. */
  | { kind: 'plan'; plan: Plan; note?: string | null; busy?: number; controls?: boolean }
  /** A single confirmation outside a plan (an MCP client or a link): what will happen and until when. */
  | { kind: 'receipt'; title: string; card: StepCard; expiresAt: string; phrase?: string }
  /** The host can't step up (Teams, e-mail): open the web chat to continue. */
  | { kind: 'stepUp'; title: string; reason: string; openUrl: string }
  /** A page drafted for the person: its title, a few figures, and where it opens. */
  | { kind: 'pagePreview'; title: string; figures: Fact[]; openUrl: string; note?: string }
  | { kind: 'notice'; tone: 'info' | 'change' | 'outage' | 'done' | 'warning' | 'celebration'; title: string; facts: Fact[]; body?: string; image?: string; actions?: CardAction[] }
  | { kind: 'alert'; severity: 'critical' | 'major' | 'minor' | 'info'; state: 'firing' | 'acknowledged' | 'resolved'; key: string; title: string; facts: Fact[]; body?: string; actions?: CardAction[] }
  /** Read results shown as facts and a list (a ticket, a status table). */
  | { kind: 'facts'; title: string; subtitle?: string; facts: Fact[]; rows?: { cells: string[] }[]; columns?: string[]; actions?: CardAction[]; tone?: 'info' | 'good' | 'warning' | 'attention' }
  | { kind: 'signin'; text: string; connection?: string; tokenExchangeResource: { id: string; uri: string } }
  | { kind: 'error'; error: KitError; reference?: string }
  /** Checked against the 1.5 schema basics and the size guard. */
  | { kind: 'raw'; adaptiveCard: Record<string, unknown> };
