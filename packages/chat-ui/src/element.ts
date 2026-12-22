// <kit-chat>: one chat component for every host (a web component; no framework). It posts to the agent's chat API with
// the host's token, streams the reply, draws cards from the web view model, and sends presses back. Everything the
// agent says is set as text, never as markup. Colours, spacing and fonts come only from the host's theme tokens
// (CSS custom properties), so it takes each host's look without branches.
import { initialState, ndjson, reduce, type ChatAction, type ChatEvent, type ChatState, type WebBlock, type WebCard } from './reducer.js';

export interface ChatHost {
  /** The agent's chat API (the host app's own server route, which swaps the person's token on-behalf-of). */
  endpoint: string;
  /** The bearer token for the endpoint; with claims after a step-up challenge. */
  token(claims?: string): Promise<string>;
  /**
   * The headers that carry the token (default: `authorization: Bearer <token>`). A host behind a gateway that rewrites
   * Authorization (Azure Static Web Apps does) sends it in a header of its own instead. The content type is always JSON.
   */
  headers?(token: string): Record<string, string>;
  /**
   * A step-up challenge (sign in again with these claims). The host runs its own sign-in and resolves true when it is
   * done: the chat then sends the last message or press again. Without it, the chat shows the reason and the host calls
   * stepUpDone() itself.
   */
  stepUp?(claims: string, reason: string): Promise<boolean>;
  /** Where links open (default: a new tab). */
  open?(url: string): void;
  placeholder?: string;
}

const CSS = `
:host{display:flex;flex-direction:column;height:100%;font:var(--kit-font,inherit);color:var(--kit-text,inherit);background:var(--kit-surface,transparent)}
.log{flex:1;overflow:auto;padding:var(--kit-space,12px);display:flex;flex-direction:column;gap:var(--kit-space,12px)}
.msg{max-width:85%;padding:8px 12px;border-radius:var(--kit-radius,8px);white-space:pre-wrap;overflow-wrap:anywhere}
.person{align-self:flex-end;background:var(--kit-accent-surface,#eef)}.agent{align-self:flex-start;background:var(--kit-muted-surface,#f4f4f4)}
.notice{align-self:stretch;border-left:3px solid var(--kit-attention,#b00);padding:6px 10px}
.card{align-self:stretch;border:1px solid var(--kit-border,#ddd);border-radius:var(--kit-radius,8px);padding:12px}
.card h3{margin:0 0 8px;font-size:1em}.subtle{opacity:.75;font-size:.9em}.facts{display:grid;grid-template-columns:auto 1fr;gap:2px 12px}
.step{border-top:1px solid var(--kit-border,#ddd);padding-top:8px;margin-top:8px}.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
button{font:inherit;padding:6px 12px;border-radius:var(--kit-radius,6px);border:1px solid var(--kit-border,#ccc);background:var(--kit-button,#fff);color:inherit;cursor:pointer}
button.positive{background:var(--kit-positive,#1a7f37);color:var(--kit-on-positive,#fff)}button.destructive{background:var(--kit-destructive,#b42318);color:var(--kit-on-destructive,#fff)}
form{display:flex;gap:8px;align-items:flex-end;padding:var(--kit-space,12px);border-top:1px solid var(--kit-border,#ddd)}
textarea,input{font:inherit;font-size:max(16px,1em);color:inherit;background:var(--kit-field,var(--kit-surface,#fff));border:1px solid var(--kit-border,#ccc);border-radius:var(--kit-radius,6px);padding:8px 10px;box-sizing:border-box}
textarea{flex:1;resize:none;min-height:2.5em;line-height:1.4;max-height:calc(6 * 1.4em + 18px);overflow-y:auto}
.typed{display:block;width:100%;margin-top:8px}
button,input,textarea{min-height:var(--kit-target,auto)}button{min-width:var(--kit-target,auto)}
button:focus-visible,textarea:focus-visible,input:focus-visible{outline:2px solid var(--kit-focus,currentColor);outline-offset:1px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:2px 6px;border-bottom:1px solid var(--kit-border,#eee)}
`;

/** The request headers for one call: the host's token headers (or a bearer Authorization), then the JSON content type. */
export function chatRequestHeaders(host: Pick<ChatHost, 'headers'>, token: string): Record<string, string> {
  const own = host.headers ? host.headers(token) : { authorization: `Bearer ${token}` };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(own)) if (k.toLowerCase() !== 'content-type' && typeof v === 'string') out[k] = v;
  return { ...out, 'content-type': 'application/json' };
}

/**
 * After a call that ended with a step-up challenge: hand it to the host, and when the host says it is done, carry on
 * (send the last message or press again). True when it carried on.
 */
export async function handOverStepUp(host: Pick<ChatHost, 'stepUp'>, stepUp: { claims: string; reason: string } | null, carryOn: () => Promise<void>): Promise<boolean> {
  if (!stepUp || !host.stepUp) return false;
  const done = await host.stepUp(stepUp.claims, stepUp.reason).catch(() => false);
  if (done) await carryOn();
  return done === true;
}

type El = HTMLElement;
const h = (tag: string, cls?: string, text?: string): El => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

export function defineChatElement(tag = 'kit-chat'): void {
  if (customElements.get(tag)) return;
  class KitChat extends HTMLElement {
    host: ChatHost | null = null;
    private state: ChatState = initialState();
    /** What the last message or press sent, to send again (with the new claims) once a step-up is satisfied. */
    private last: Record<string, unknown> | null = null;
    private root = this.attachShadow({ mode: 'open' });
    private log = h('div', 'log');

    connectedCallback() {
      const style = h('style'); style.textContent = CSS;
      const form = h('form') as HTMLFormElement;
      const box = h('textarea') as HTMLTextAreaElement;
      box.placeholder = this.host?.placeholder ?? 'Ask a question';
      box.setAttribute('aria-label', 'Message');
      box.rows = 1;
      // the box grows with its text, to about six lines, then scrolls (the cap is in the CSS)
      const grow = () => { box.style.height = 'auto'; box.style.height = `${box.scrollHeight + 2}px`; };
      box.addEventListener('input', grow);
      const send = h('button', 'positive', 'Send') as HTMLButtonElement; send.type = 'submit';
      form.append(box, send);
      form.addEventListener('submit', ev => { ev.preventDefault(); const t = box.value.trim(); if (t && !this.state.busy) { box.value = ''; grow(); void this.say(t); } });
      box.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); form.requestSubmit(); } });
      this.log.setAttribute('role', 'log'); this.log.setAttribute('aria-live', 'polite');
      this.root.replaceChildren(style, this.log, form);
    }

    private apply(e: ChatEvent) { this.state = reduce(this.state, e); this.draw(); }

    private async call(body: Record<string, unknown>, claims?: string) {
      if (!this.host) throw new Error('kit-chat has no host');
      const res = await fetch(this.host.endpoint, { method: 'POST', headers: chatRequestHeaders(this.host, await this.host.token(claims)),
        body: JSON.stringify({ ...body, ...(this.state.conversationId ? { conversationId: this.state.conversationId } : {}) }) });
      if (!res.ok || !res.body) { this.apply({ type: 'failed', message: res.status === 401 ? 'Sign in again to carry on.' : 'I could not reach the assistant. Try again.' }); return; }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      const lines = ndjson();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const e of lines.push(dec.decode(value, { stream: true }))) this.apply(e);
      }
      for (const e of lines.flush()) this.apply(e);
      await handOverStepUp(this.host, this.state.stepUp, () => this.stepUpDone());
    }

    async say(text: string) {
      this.apply({ type: 'send', text, id: `p${Date.now()}` });
      this.last = { text };
      await this.call({ text }).catch(() => this.apply({ type: 'failed', message: 'I could not reach the assistant. Try again.' }));
    }

    async press(a: ChatAction, typed?: string) {
      if (a.url) { (this.host?.open ?? (u => window.open(u, '_blank', 'noopener')))(a.url); return; }
      const action = { verb: a.verb, plan: a.data?.plan, step: a.data?.step, ...(typed ? { typed } : {}) };
      this.apply({ type: 'press' });
      this.last = { action };
      await this.call({ action }).catch(() => this.apply({ type: 'failed', message: 'That press did not reach the assistant. Try again.' }));
    }

    /** After the host satisfied the step-up (signed in with the claims), repeat the last action. */
    async stepUpDone() {
      const s = this.state.stepUp;
      this.apply({ type: 'stepUpDone' });
      if (s && this.last) await this.call(this.last, s.claims).catch(() => this.apply({ type: 'failed', message: 'I could not reach the assistant. Try again.' }));
    }

    private draw() {
      const nodes: El[] = [];
      for (const it of this.state.items) {
        if (it.role === 'person') nodes.push(h('div', 'msg person', it.text));
        else if (it.role === 'agent') {
          const m = h('div', 'msg agent', it.text);
          if (it.citations?.length) m.append(h('div', 'subtle', `Sources: ${it.citations.map(c => c.label).join(' · ')}`));
          nodes.push(m);
        } else if (it.role === 'notice') nodes.push(h('div', 'notice', it.text));
        else nodes.push(this.card(it.card));
      }
      if (this.state.typing) nodes.push(h('div', 'subtle', 'Working on it…'));
      this.log.replaceChildren(...nodes);
      this.log.scrollTop = this.log.scrollHeight;
    }

    private buttons(actions: ChatAction[], typedInput?: HTMLInputElement): El {
      const row = h('div', 'actions');
      for (const a of actions) {
        const b = h('button', a.style ?? '', a.title) as HTMLButtonElement;
        b.disabled = this.state.busy && !a.url;
        b.addEventListener('click', () => { void this.press(a, typedInput?.value); });
        row.append(b);
      }
      return row;
    }

    private block(b: WebBlock): El {
      if (b.type === 'facts') { const d = h('div', 'facts'); for (const f of b.facts ?? []) d.append(h('div', 'subtle', f.label), h('div', '', f.value)); return d; }
      if (b.type === 'table') {
        const t = h('table'); const head = h('tr'); for (const c of b.columns ?? []) head.append(h('th', '', c)); t.append(head);
        for (const r of b.rows ?? []) { const tr = h('tr'); for (const c of r) tr.append(h('td', '', c)); t.append(tr); }
        return t;
      }
      if (b.type === 'step') {
        const d = h('div', 'step');
        d.append(h('div', '', `${(b.index ?? 0) + 1}. ${b.summary ?? ''}`));
        for (const l of b.lines ?? []) d.append(h('div', 'subtle', l));
        if (b.note) d.append(h('div', 'subtle', b.note));
        let typed: HTMLInputElement | undefined;
        if (b.phrase) { typed = h('input', 'typed') as HTMLInputElement; typed.setAttribute('aria-label', `Type ${b.phrase} to confirm`); typed.placeholder = `Type ${b.phrase} to confirm`; d.append(typed); }
        if (b.actions?.length) d.append(this.buttons(b.actions, typed));
        return d;
      }
      return h('div', b.subtle ? 'subtle' : '', b.text ?? '');
    }

    private card(c: WebCard): El {
      const d = h('div', 'card');
      d.append(h('h3', '', c.title));
      for (const b of c.blocks) d.append(this.block(b));
      if (c.actions.length) d.append(this.buttons(c.actions));
      return d;
    }
  }
  customElements.define(tag, KitChat);
}
