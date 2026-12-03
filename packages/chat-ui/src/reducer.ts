// The chat's state, as a pure reducer over the agent's streamed events (one NDJSON line each). The element draws
// this state; tests drive it without a browser. Cards with a key are replaced in place (a plan card's next state).

export interface ChatAction { title: string; verb: string; data?: Record<string, unknown>; style?: string; url?: string }
export interface WebBlock { type: string; text?: string; tone?: string; strong?: boolean; subtle?: boolean; facts?: { label: string; value: string }[];
  columns?: string[]; rows?: string[][]; index?: number; state?: string; summary?: string; lines?: string[]; note?: string | null; phrase?: string | null; actions?: ChatAction[]; url?: string }
export interface WebCard { kind: string; title: string; tone?: string; blocks: WebBlock[]; actions: ChatAction[] }

export type ChatItem =
  | { id: string; role: 'person'; text: string }
  | { id: string; role: 'agent'; text: string; citations?: { label: string; ref: string; url?: string | null }[] }
  | { id: string; role: 'card'; key: string | null; card: WebCard }
  | { id: string; role: 'notice'; text: string; tone: 'attention' | 'info' };

export interface ChatState {
  conversationId: string | null;
  items: ChatItem[];
  busy: boolean;
  typing: boolean;
  /** A claims challenge the host must satisfy (sign in again with these claims), then repeat the last action. */
  stepUp: { claims: string; reason: string } | null;
  error: string | null;
}

export type ChatEvent =
  | { type: 'send'; text: string; id: string }
  | { type: 'press' }
  | { type: 'typing' }
  | { type: 'text'; text: string; final: boolean }
  | { type: 'card'; key: string | null; card: WebCard }
  | { type: 'citations'; citations: { label: string; ref: string; url?: string | null }[] }
  | { type: 'stepUp'; claims: string; reason: string }
  | { type: 'done'; reply: string | null }
  | { type: 'end'; conversationId: string }
  | { type: 'failed'; message: string }
  | { type: 'stepUpDone' };

export const initialState = (conversationId: string | null = null): ChatState => ({ conversationId, items: [], busy: false, typing: false, stepUp: null, error: null });

let seq = 0;
const nid = () => `i${++seq}`;

export function reduce(s: ChatState, e: ChatEvent): ChatState {
  switch (e.type) {
    case 'send': return { ...s, busy: true, error: null, items: [...s.items, { id: e.id, role: 'person', text: e.text }] };
    case 'press': return { ...s, busy: true, error: null };
    case 'typing': return { ...s, typing: true };
    case 'text': return e.final ? { ...s, typing: false, items: [...s.items, { id: nid(), role: 'agent', text: e.text }] } : s;
    case 'citations': {
      const items = [...s.items];
      for (let i = items.length - 1; i >= 0; i--) { const it = items[i]!; if (it.role === 'agent') { items[i] = { ...it, citations: e.citations }; break; } }
      return { ...s, items };
    }
    case 'card': {
      const at = e.key ? s.items.findIndex(i => i.role === 'card' && i.key === e.key) : -1;
      if (at >= 0) { const items = [...s.items]; items[at] = { id: items[at]!.id, role: 'card', key: e.key, card: e.card }; return { ...s, typing: false, items }; }
      return { ...s, typing: false, items: [...s.items, { id: nid(), role: 'card', key: e.key, card: e.card }] };
    }
    case 'stepUp': return { ...s, stepUp: { claims: e.claims, reason: e.reason }, items: [...s.items, { id: nid(), role: 'notice', text: e.reason, tone: 'attention' }] };
    case 'stepUpDone': return { ...s, stepUp: null };
    case 'done': return { ...s, typing: false };
    case 'end': return { ...s, busy: false, typing: false, conversationId: e.conversationId };
    case 'failed': return { ...s, busy: false, typing: false, error: e.message, items: [...s.items, { id: nid(), role: 'notice', text: e.message, tone: 'attention' }] };
  }
}

/** Split a streamed body into JSON events; a partial last line is kept for the next chunk. */
export function ndjson(): { push(chunk: string): ChatEvent[]; flush(): ChatEvent[] } {
  let buf = '';
  const parse = (line: string): ChatEvent[] => { const t = line.trim(); if (!t) return []; try { return [JSON.parse(t) as ChatEvent]; } catch { return []; } };
  return {
    push(chunk) { buf += chunk; const lines = buf.split('\n'); buf = lines.pop() ?? ''; return lines.flatMap(parse); },
    flush() { const out = parse(buf); buf = ''; return out; }
  };
}
