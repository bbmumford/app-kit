/**
 * @bbmumford/bot-cards - one CardModel, drawn for each host: Adaptive Card 1.5 (Teams, Outlook), a web view model (the
 * chat component), and plain text (e-mail, MCP). Card data carries ids only (plan, step, alert key, offer), never inputs
 * or secrets (a button's form sends only what the person typed in it); every press goes back through the engine. No brand colours: the host's semantic colours only. The plan card
 * is the hub assistant's, with the read-back states added.
 */
import { nextIndex, type CardAction, type CardInput, type CardModel, type CardTheme, type Fact, type Plan, type PlanStep, type StepState } from '@bbmumford/bot-contracts';

export type AdaptiveCard = Record<string, unknown>;
export const CARD_VERSION = '1.5';
export const CARD_LIMITS = { userIds: 60, typed: 200, maxBytes: 28_000, factValue: 500, rows: 50, formText: 6000 } as const;

export interface RenderOptions {
  /** Action.Execute (Universal Actions) when true, else Action.Submit with the same { verb, data }. */
  universalActions: boolean;
  theme: CardTheme;
  /** Teams user ids that get the refreshed (personal) view of a plan card. */
  userIds?: string[];
}

const ICON: Record<StepState, string> = { proposed: '⏳', running: '🔄', done: '✅', unverified: '⚠️', failed: '❌', skipped: '⏭', superseded: '🔁', unknown: '❓' };

const tb = (text: string, o: Record<string, unknown> = {}) => ({ type: 'TextBlock', text, wrap: true, ...o });
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function input(i: CardInput): Record<string, unknown> {
  const base = { id: `q_${i.id}`, label: i.label, ...(i.required ? { isRequired: true, errorMessage: `${i.label} is needed.` } : {}), ...(i.value !== undefined ? { value: i.value } : {}) };
  return i.type === 'choice'
    ? { type: 'Input.ChoiceSet', ...base, style: 'compact', choices: (i.choices ?? []).slice(0, 50).map(c => ({ title: c.title, value: c.value })) }
    : { type: 'Input.Text', ...base, ...(i.multiline ? { isMultiline: true } : {}), maxLength: Math.min(i.maxLength ?? CARD_LIMITS.formText, CARD_LIMITS.formText) };
}

function action(a: CardAction, universal: boolean): Record<string, unknown> {
  if (a.url) return { type: 'Action.OpenUrl', title: a.title, url: a.url };
  if (a.form) {
    const submit = action({ title: a.form.submit, verb: a.verb, ...(a.data ? { data: a.data } : {}), ...(a.style ? { style: a.style } : { style: 'positive' }) }, universal);
    return { type: 'Action.ShowCard', title: a.title, card: { type: 'AdaptiveCard', version: '1.5', body: a.form.inputs.slice(0, 8).map(input), actions: [submit] } };
  }
  const data = { verb: a.verb, ...(a.data ?? {}) };
  return universal
    ? { type: 'Action.Execute', title: a.title, verb: a.verb, data, ...(a.style ? { style: a.style } : {}) }
    : { type: 'Action.Submit', title: a.title, data: { ...data, msteams: { type: 'messageBack', displayText: '' } }, ...(a.style ? { style: a.style } : {}) };
}

function shell(body: unknown[], actions: unknown[], o: RenderOptions, refresh?: { verb: string; data: Record<string, unknown> }): AdaptiveCard {
  return {
    type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: CARD_VERSION, body,
    ...(actions.length ? { actions } : {}),
    ...(refresh && o.universalActions ? { refresh: { action: { type: 'Action.Execute', verb: refresh.verb, data: { verb: refresh.verb, ...refresh.data } },
      ...(o.userIds?.length ? { userIds: o.userIds.slice(0, CARD_LIMITS.userIds) } : {}) } } : {}),
    msteams: { width: 'Full' }
  };
}

const factSet = (facts: Fact[]) => ({ type: 'FactSet', facts: facts.slice(0, 30).map(f => ({ title: clip(f.label, 80), value: clip(f.value, CARD_LIMITS.factValue) })) });

// ---- the plan card ----

export function stepNote(s: PlanStep, state: StepState): { text: string; color?: string } | null {
  switch (state) {
    case 'running': return { text: 'Working on it: this usually takes a few seconds…', color: 'Accent' };
    case 'done': return { text: `${s.outcome || 'Done.'}${s.evidence ? ` Checked: ${s.evidence}` : ''} (${s.by || ''}, ${s.at || ''})`, color: 'Good' };
    case 'unverified': return { text: `It ran, but reading it back didn't confirm it: ${s.evidence || 'no evidence'}. Check the record.`, color: 'Warning' };
    case 'skipped': return { text: `Skipped by ${s.by || 'someone'}.` };
    case 'superseded': return { text: 'Replaced by a newer draft.' };
    case 'failed': return { text: `Didn’t go through: ${s.error || 'unknown error'}`, color: 'Attention' };
    case 'unknown': return { text: s.error || 'May or may not have happened: check, then Retry.', color: 'Warning' };
    default: return s.shadow ? { text: 'In trial: shown so you can see what it would do. It can’t be run yet.' } : null;
  }
}

export function planHeading(plan: Plan): string {
  const n = plan.steps.length;
  return ({ done: `All done (${n} step${n === 1 ? '' : 's'})`, cancelled: 'Cancelled: nothing more will run', superseded: 'Replaced by a newer draft',
    expired: 'Expired: ask again so it’s drafted from the current record', open: n === 1 ? 'Check and confirm' : `Plan: ${n} steps, confirmed one at a time` } as const)[plan.state];
}

/** The buttons a step offers its person right now. */
export function stepActions(plan: Plan, i: number, controls: boolean, busy?: number): CardAction[] {
  const s = plan.steps[i]!;
  const running = (busy !== undefined && busy >= 0) || plan.steps.some(x => x.state === 'running');
  if (plan.state !== 'open' || running || !controls || s.shadow || i !== nextIndex(plan) || !['proposed', 'failed', 'unknown'].includes(s.state)) return [];
  const out: CardAction[] = [{ title: ['failed', 'unknown'].includes(s.state) ? 'Retry' : 'Confirm', verb: 'plan.run', data: { plan: plan.id, step: i }, style: s.confirm === 'typed' ? 'destructive' : 'positive' }];
  if (plan.steps.length > 1) out.push({ title: 'Skip', verb: 'plan.skip', data: { plan: plan.id, step: i } });
  return out;
}

function planCard(m: Extract<CardModel, { kind: 'plan' }>, o: RenderOptions): AdaptiveCard {
  const { plan } = m;
  const n = plan.steps.length;
  const controls = m.controls !== false;
  const next = nextIndex(plan);
  const body: unknown[] = [tb(planHeading(plan), { weight: 'Bolder', size: 'Medium' })];
  if (m.note) body.push(tb(m.note, { color: 'Attention' }));
  plan.steps.forEach((s, i) => {
    const state: StepState = i === m.busy ? 'running' : s.state;
    const items: unknown[] = [tb(`${ICON[state]} ${n > 1 ? `${i + 1}. ` : ''}${s.card.summary}`, { weight: 'Bolder' })];
    for (const l of s.card.lines ?? []) items.push(tb(l, { isSubtle: true, size: 'Small', spacing: 'None' }));
    const note = stepNote(s, state);
    if (note) items.push(tb(note.text, { size: 'Small', ...(note.color ? { color: note.color } : { isSubtle: true }) }));
    const acts = stepActions(plan, i, controls, m.busy);
    if (acts.length) {
      if (s.confirm === 'typed' && s.phrase) items.push({ type: 'Input.Text', id: `s${i}_typed`, label: `Type ${s.phrase} to confirm`, maxLength: CARD_LIMITS.typed, isRequired: true });
      items.push({ type: 'ActionSet', actions: acts.map(a => action(a, o.universalActions)) });
    } else if (plan.state === 'open' && controls && ['proposed', 'failed', 'unknown'].includes(s.state) && i !== next && !s.shadow) {
      items.push(tb('Waiting for the step before.', { isSubtle: true, size: 'Small' }));
    }
    body.push({ type: 'Container', separator: i > 0, spacing: 'Medium', items });
  });
  const acts = plan.state === 'open' && controls && !plan.steps.some(s => s.state === 'running') && m.busy === undefined
    ? [action({ title: 'Cancel plan', verb: 'plan.cancel', data: { plan: plan.id } }, o.universalActions)] : [];
  return shell(body, acts, o, { verb: 'plan.refresh', data: { plan: plan.id } });
}

/** A button form's values (`q_<id>` in the press's data), by input id. */
export const formValues = (data: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(data).filter(([k, v]) => k.startsWith('q_') && k.length > 2 && typeof v === 'string').map(([k, v]) => [k.slice(2), String(v).slice(0, CARD_LIMITS.formText)]));

/** The press's typed words for one step (inputs are never edited on a plan card). */
export const typedOf = (data: Record<string, unknown>, index: number): string | null =>
  typeof data[`s${index}_typed`] === 'string' ? String(data[`s${index}_typed`]).slice(0, CARD_LIMITS.typed) : null;

// ---- every other card ----

const TONE_COLOR: Record<string, string> = { info: 'Accent', change: 'Accent', outage: 'Attention', done: 'Good', warning: 'Warning', celebration: 'Good', good: 'Good', attention: 'Attention' };
const ALERT_COLOR = (sev: string, state: string) => state === 'resolved' ? 'Good' : state === 'acknowledged' ? 'Accent' : sev === 'critical' || sev === 'major' ? 'Attention' : sev === 'minor' ? 'Warning' : 'Accent';

export function renderAdaptive(card: CardModel, o: RenderOptions): AdaptiveCard {
  const acts = (list?: CardAction[]) => (list ?? []).slice(0, 6).map(a => action(a, o.universalActions));
  switch (card.kind) {
    case 'plan': return planCard(card, o);
    case 'receipt':
      return shell([
        tb('Check and confirm', { weight: 'Bolder', size: 'Medium' }), tb(card.card.summary, { weight: 'Bolder' }),
        ...(card.card.lines ?? []).map(l => tb(l, { isSubtle: true, size: 'Small', spacing: 'None' })),
        tb(`Nothing has happened yet. This expires at ${card.expiresAt}.`, { isSubtle: true, size: 'Small' }),
        ...(card.phrase ? [{ type: 'Input.Text', id: 'typed', label: `Type ${card.phrase} to confirm`, maxLength: CARD_LIMITS.typed, isRequired: true }] : [])
      ], [], o);
    case 'stepUp':
      return shell([tb(card.title, { weight: 'Bolder', size: 'Medium' }), tb(card.reason, { wrap: true })],
        [action({ title: 'Open to confirm', verb: 'open', url: card.openUrl }, o.universalActions)], o);
    case 'pagePreview':
      return shell([tb(card.title, { weight: 'Bolder', size: 'Medium' }), ...(card.figures.length ? [factSet(card.figures)] : []), ...(card.note ? [tb(card.note, { isSubtle: true, size: 'Small' })] : [])],
        [action({ title: 'Open', verb: 'open', url: card.openUrl }, o.universalActions)], o);
    case 'notice':
      return shell([
        { type: 'Container', style: card.tone === 'outage' ? 'attention' : card.tone === 'warning' ? 'warning' : card.tone === 'done' || card.tone === 'celebration' ? 'good' : 'accent', bleed: true,
          items: [tb(o.theme.productName, { size: 'Small', isSubtle: true }), tb(card.title, { weight: 'Bolder', size: 'Medium', color: TONE_COLOR[card.tone] })] },
        ...(card.facts.length ? [factSet(card.facts)] : []), ...(card.body ? [tb(card.body)] : []),
        ...(card.image ? [{ type: 'Image', url: card.image, size: 'Stretch' }] : [])
      ], acts(card.actions), o);
    case 'alert':
      return shell([
        { type: 'Container', style: card.state === 'resolved' ? 'good' : card.state === 'acknowledged' ? 'accent' : card.severity === 'minor' ? 'warning' : 'attention', bleed: true,
          items: [tb(`${card.state.toUpperCase()} · ${card.severity}`, { size: 'Small', weight: 'Bolder', color: ALERT_COLOR(card.severity, card.state) }), tb(card.title, { weight: 'Bolder', size: 'Medium' })] },
        ...(card.facts.length ? [factSet(card.facts)] : []), ...(card.body ? [tb(card.body, { size: 'Small' })] : [])
      ], acts(card.actions), o);
    case 'facts': {
      const body: unknown[] = [tb(card.title, { weight: 'Bolder', size: 'Medium', ...(card.tone ? { color: TONE_COLOR[card.tone] } : {}) })];
      if (card.subtitle) body.push(tb(card.subtitle, { isSubtle: true, size: 'Small', spacing: 'None' }));
      if (card.facts.length) body.push(factSet(card.facts));
      if (card.rows?.length && card.columns?.length) {
        body.push({ type: 'Table', firstRowAsHeader: true, showGridLines: false, columns: card.columns.map(() => ({ width: 1 })),
          rows: [card.columns, ...card.rows.slice(0, CARD_LIMITS.rows).map(r => r.cells)].map((cells, ri) => ({ type: 'TableRow',
            cells: cells.map(c => ({ type: 'TableCell', items: [tb(clip(String(c ?? ''), 200), ri === 0 ? { weight: 'Bolder', size: 'Small' } : { size: 'Small' })] })) })) });
      }
      return shell(body, acts(card.actions), o);
    }
    case 'signin':
      return shell([tb(card.text)], [], o);
    case 'error':
      return shell([tb(card.error.message, { color: 'Attention' }), ...(card.reference ? [tb(`Reference: ${card.reference}`, { isSubtle: true, size: 'Small' })] : [])], [], o);
    case 'raw':
      return card.adaptiveCard;
  }
}

/** A Teams attachment: an OAuth card for sign-in, an Adaptive Card for everything else. */
export function attachment(card: CardModel, o: RenderOptions): { contentType: string; content: Record<string, unknown> } {
  if (card.kind === 'signin') {
    return { contentType: 'application/vnd.microsoft.card.oauth', content: { text: card.text, ...(card.connection ? { connectionName: card.connection } : {}),
      tokenExchangeResource: card.tokenExchangeResource, buttons: [{ type: 'signin', title: 'Sign in', value: '' }] } };
  }
  const content = renderAdaptive(card, o);
  assertSize(content);
  return { contentType: 'application/vnd.microsoft.card.adaptive', content };
}

/** Teams refuses cards over about 28 KB: checked at runtime, not only in tests. */
export function assertSize(card: Record<string, unknown>, maxBytes: number = CARD_LIMITS.maxBytes): void {
  const n = Buffer.byteLength(JSON.stringify(card), 'utf8');
  if (n > maxBytes) throw Object.assign(new Error(`The card is ${n} bytes, over the ${maxBytes}-byte limit`), { code: 'invalid_input' });
}

// ---- the web view model (the chat component draws this) ----

export type WebBlock =
  | { type: 'text'; text: string; tone?: string; strong?: boolean; subtle?: boolean }
  | { type: 'facts'; facts: Fact[] }
  | { type: 'table'; columns: string[]; rows: string[][] }
  | { type: 'step'; index: number; state: StepState; summary: string; lines: string[]; note: string | null; phrase: string | null; actions: CardAction[] }
  | { type: 'image'; url: string };
export interface WebCard { kind: CardModel['kind']; title: string; tone?: string; blocks: WebBlock[]; actions: CardAction[] }

export function toWebView(card: CardModel): WebCard {
  switch (card.kind) {
    case 'plan': {
      const { plan } = card;
      const blocks: WebBlock[] = [];
      if (card.note) blocks.push({ type: 'text', text: card.note, tone: 'attention' });
      plan.steps.forEach((s, i) => {
        const state: StepState = i === card.busy ? 'running' : s.state;
        const acts = stepActions(plan, i, card.controls !== false, card.busy);
        blocks.push({ type: 'step', index: i, state, summary: s.card.summary, lines: s.card.lines ?? [], note: stepNote(s, state)?.text ?? null,
          phrase: acts.length && s.confirm === 'typed' ? s.phrase ?? null : null, actions: acts });
      });
      const open = plan.state === 'open' && card.controls !== false && !plan.steps.some(s => s.state === 'running');
      return { kind: 'plan', title: planHeading(plan), blocks, actions: open ? [{ title: 'Cancel plan', verb: 'plan.cancel', data: { plan: plan.id } }] : [] };
    }
    case 'receipt':
      return { kind: 'receipt', title: 'Check and confirm', blocks: [{ type: 'text', text: card.card.summary, strong: true }, ...(card.card.lines ?? []).map(l => ({ type: 'text' as const, text: l, subtle: true })),
        { type: 'text', text: `Nothing has happened yet. This expires at ${card.expiresAt}.`, subtle: true }], actions: [] };
    case 'stepUp': return { kind: 'stepUp', title: card.title, blocks: [{ type: 'text', text: card.reason }], actions: [{ title: 'Open to confirm', verb: 'open', url: card.openUrl }] };
    case 'pagePreview': return { kind: 'pagePreview', title: card.title, blocks: [{ type: 'facts', facts: card.figures }, ...(card.note ? [{ type: 'text' as const, text: card.note, subtle: true }] : [])], actions: [{ title: 'Open', verb: 'open', url: card.openUrl }] };
    case 'notice': return { kind: 'notice', title: card.title, tone: card.tone, blocks: [{ type: 'facts', facts: card.facts }, ...(card.body ? [{ type: 'text' as const, text: card.body }] : []), ...(card.image ? [{ type: 'image' as const, url: card.image }] : [])], actions: card.actions ?? [] };
    case 'alert': return { kind: 'alert', title: card.title, tone: card.state === 'resolved' ? 'good' : card.severity === 'minor' ? 'warning' : 'attention',
      blocks: [{ type: 'text', text: `${card.state} · ${card.severity}`, strong: true }, { type: 'facts', facts: card.facts }, ...(card.body ? [{ type: 'text' as const, text: card.body }] : [])], actions: card.actions ?? [] };
    case 'facts': return { kind: 'facts', title: card.title, ...(card.tone ? { tone: card.tone } : {}), blocks: [...(card.subtitle ? [{ type: 'text' as const, text: card.subtitle, subtle: true }] : []), { type: 'facts', facts: card.facts },
      ...(card.rows?.length && card.columns?.length ? [{ type: 'table' as const, columns: card.columns, rows: card.rows.slice(0, CARD_LIMITS.rows).map(r => r.cells) }] : [])], actions: card.actions ?? [] };
    case 'signin': return { kind: 'signin', title: 'Sign in', blocks: [{ type: 'text', text: card.text }], actions: [] };
    case 'error': return { kind: 'error', title: 'Something went wrong', tone: 'attention', blocks: [{ type: 'text', text: card.error.message }, ...(card.reference ? [{ type: 'text' as const, text: `Reference: ${card.reference}`, subtle: true }] : [])], actions: [] };
    case 'raw': return { kind: 'raw', title: 'Card', blocks: [{ type: 'text', text: 'Open this in Teams to see the card.', subtle: true }], actions: [] };
  }
}

/** Plain text (e-mail, MCP, logs): what the card says, without buttons. */
export function toText(card: CardModel): string {
  const v = toWebView(card);
  const lines = [v.title];
  for (const b of v.blocks) {
    if (b.type === 'text') lines.push(b.text);
    else if (b.type === 'facts') for (const f of b.facts) lines.push(`${f.label}: ${f.value}`);
    else if (b.type === 'table') { lines.push(b.columns.join(' | ')); for (const r of b.rows) lines.push(r.join(' | ')); }
    else if (b.type === 'step') { lines.push(`${b.index + 1}. [${b.state}] ${b.summary}`); lines.push(...b.lines.map(l => `   ${l}`)); if (b.note) lines.push(`   ${b.note}`); }
  }
  return lines.filter(Boolean).join('\n');
}
