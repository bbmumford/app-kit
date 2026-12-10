// The other channels: e-mail in and out, the agent served as an MCP server, and schedules. Each turns its event into
// the same neutral turn; the engine never knows which one it came from.
import type { Caller, CardModel, ConversationId, EntraObjectId, HostAbilities, MailPort, PersonRef, TenantId, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import { toText } from '@bbmumford/bot-cards';
import { newId, type AuditSink, type ClaimStore, type Telemetry } from '@bbmumford/core';
import {
  createMcpServer, createToolSource, serveToolSources, type ApprovalStore, type Authenticated, type McpClientPolicy, type McpServer, type ReceiptService
} from '@bbmumford/mcp';
import type { ChannelAgent, PlanVerb } from './teams.js';

// ---- e-mail ----

export interface InboundMail { from: string; subject: string; text: string; messageId: string; inReplyTo?: string }

export interface MailChannelOptions {
  connection: string;
  agent: ChannelAgent;
  mail: MailPort;
  /** The sender's address → a person, by the directory (an address is not proof of identity: no assertion, no confirm). */
  resolvePerson(address: string): Promise<PersonRef | null>;
  /** Where a proposed change is confirmed (Teams or web chat). */
  confirmUrl(planId: string): string;
  /** Mail from these domains only. */
  allowDomains: string[];
  telemetry: Telemetry;
  now?: () => number;
}

const MAIL_HOST: HostAbilities = { confirm: false, stepUp: false, cards: false, stream: false };

/** E-mail: answers by e-mail; a write proposed by mail is never confirmed there, only linked to an authenticated channel. */
export function createMailChannel(o: MailChannelOptions) {
  const now = o.now ?? Date.now;
  return {
    async handle(m: InboundMail): Promise<'answered' | 'refused' | 'ignored'> {
      const addr = m.from.trim().toLowerCase();
      const domain = addr.split('@')[1] ?? '';
      if (!o.allowDomains.map(d => d.toLowerCase()).includes(domain)) { o.telemetry.event('channel.activity', { channel: 'mail', outcome: 'refused', reason: 'domain' }); return 'refused'; }
      if (/^(no-?reply|mailer-daemon|postmaster)@/.test(addr) || /^(auto|out of office|automatic reply)/i.test(m.subject)) return 'ignored';
      const person = await o.resolvePerson(addr);
      if (!person) { o.telemetry.event('channel.activity', { channel: 'mail', outcome: 'refused', reason: 'unknown_sender' }); return 'refused'; }
      const thread = (m.inReplyTo ?? m.messageId).replace(/[^A-Za-z0-9@._-]/g, '').slice(0, 120);
      const turn: TurnContext = {
        correlationId: newId('cid', 9), turnId: newId('turn', 9), host: MAIL_HOST, from: person,
        channel: { kind: 'mail', connection: o.connection, conversationId: `mail:${String(person.oid)}:${thread}` as ConversationId, conversationKind: 'personal', shared: false },
        event: { type: 'message', text: m.text.slice(0, 8000), attachments: [], mentionedAgent: true, subject: m.subject.slice(0, 200) }, receivedAt: new Date(now()).toISOString()
      };
      const parts: string[] = [];
      const emit = async (e: TurnOutput) => {
        if (e.type === 'text' && e.final) parts.push(e.text);
        if (e.type === 'card') {
          parts.push(toText(e.card));
          if (e.card.kind === 'plan') parts.push(`Nothing has happened yet. To confirm it, open: ${o.confirmUrl(e.card.plan.id)}`);
        }
      };
      await o.agent.respond(turn, emit);
      const text = parts.join('\n\n') || 'I could not answer that by e-mail.';
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const sent = await o.mail.send({ to: [addr], subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, text, html: `<div style="white-space:pre-wrap">${esc(text)}</div>` });
      o.telemetry.event('channel.activity', { channel: 'mail', outcome: 'code' in sent ? 'failed' : 'answered' });
      return 'answered';
    }
  };
}

// ---- the agent as an MCP server ----

export interface McpServeOptions {
  agentKey: string;
  title: string;
  agent: ChannelAgent;
  receipts: ReceiptService;
  resource: string;
  authorizationServers: string[];
  /** The delegated-token check for the agent's MCP scope; returns the caller with the person's token as assertion. */
  authenticate(headers: Record<string, string | undefined>): Promise<Authenticated>;
  sessionKey?: () => Promise<Uint8Array>;
  telemetry: Telemetry;
  /** Which client apps may call and how they confirm a step (data). Absent: any client, confirming in the app. */
  clients?: McpClientPolicy;
  /** Steps handed to clients that confirm in the app, for the person to approve there; and that page's address. */
  approvals?: ApprovalStore;
  approveUrl?: (confirmationId: string) => string;
  audit?: AuditSink;
}

const MCP_HOST: HostAbilities = { confirm: true, stepUp: false, cards: false, stream: false };

/** The agent's skills as MCP tools: ask it anything; a plan's step runs only through the confirmation protocol. */
export function createMcpServeChannel(o: McpServeOptions): McpServer {
  const fn = o.agentKey.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  const turnFor = (c: Caller, event: TurnContext['event']): TurnContext => ({
    correlationId: c.correlationId || newId('cid', 9), turnId: newId('turn', 9), host: MCP_HOST, from: c.person,
    ...(c.assertion ? { assertion: c.assertion } : {}),
    channel: { kind: 'mcp', connection: 'mcp', conversationId: `mcp:${c.person ? String(c.person.oid) : 'none'}:${c.conversationId || 'default'}` as ConversationId, conversationKind: 'personal', shared: false },
    event, receivedAt: new Date().toISOString()
  });
  const collect = () => {
    const out: { text: string[]; cards: CardModel[] } = { text: [], cards: [] };
    const emit = async (e: TurnOutput) => { if (e.type === 'text' && e.final) out.text.push(e.text); if (e.type === 'card') out.cards.push(e.card); };
    return { out, emit };
  };
  const source = createToolSource({
    key: o.agentKey, receipts: o.receipts,
    tools: [
      { spec: { name: `ask_${fn}`, title: `Ask ${o.title}`, description: `Ask ${o.title} a question or ask it to do something. Changes come back as a plan; run a step with run_plan_step.`,
          risk: 'read', confirm: 'none', input: { type: 'object', required: ['question'], additionalProperties: false, properties: { question: { type: 'string', minLength: 1, maxLength: 4000 }, thread: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } } } },
        async run(i: { question: string; thread?: string }, x) {
          const c = collect();
          await o.agent.respond(turnFor({ ...x.caller, conversationId: i.thread ?? x.caller.conversationId }, { type: 'message', text: i.question, attachments: [], mentionedAgent: true }), c.emit);
          const plans = c.out.cards.filter((k): k is Extract<CardModel, { kind: 'plan' }> => k.kind === 'plan')
            .map(k => ({ plan: k.plan.id, steps: k.plan.steps.map((s, n) => ({ step: n, summary: s.card.summary, lines: s.card.lines ?? [], state: s.state, ...(s.phrase ? { phrase: s.phrase } : {}) })) }));
          return { answer: c.out.text.join('\n\n'), ...(plans.length ? { plans } : {}), other: c.out.cards.filter(k => k.kind !== 'plan').map(toText) };
        } },
      { spec: { name: 'run_plan_step', title: 'Run a plan step', description: 'Run the next step of a plan the person asked for, after they approve its confirmation card.',
          risk: 'external-write', confirm: 'confirm', input: { type: 'object', required: ['plan', 'step'], additionalProperties: false, properties: { plan: { type: 'string', maxLength: 64 }, step: { type: 'integer', minimum: 0, maximum: 20 }, typed: { type: 'string', maxLength: 200 } } } },
        async describe(i: { plan: string; step: number }) { return { summary: `Run step ${i.step + 1} of plan ${i.plan}`, lines: ['The step runs as you, in the app that owns it.'] }; },
        async run(i: { plan: string; step: number; typed?: string }, x) {
          const c = collect();
          await o.agent.press(turnFor(x.caller, { type: 'action', verb: 'plan.run', data: { plan: i.plan, step: i.step } }), { verb: 'plan.run' as PlanVerb, planId: i.plan, index: i.step, ...(i.typed ? { typed: i.typed } : {}) }, c.emit);
          return { notes: c.out.text, cards: c.out.cards.map(toText) };
        } }
    ]
  });
  return createMcpServer({
    name: o.agentKey, version: '1', resource: o.resource, authorizationServers: o.authorizationServers, allowedOrigins: [], authenticate: o.authenticate,
    ...(o.sessionKey ? { sessionKey: o.sessionKey } : {}), handlers: serveToolSources([source], { telemetry: o.telemetry, ...(o.approvals ? { approvals: o.approvals } : {}), ...(o.approveUrl ? { approveUrl: o.approveUrl } : {}), ...(o.audit ? { audit: o.audit } : {}) }),
    telemetry: o.telemetry, ...(o.clients ? { clients: o.clients } : {}),
    instructions: `${o.title} answers as the signed-in person and can only see what they may see.`
  });
}

// ---- schedules ----

export interface ScheduledJob {
  name: string;
  /** Every n milliseconds, or at a local time on given weekdays (0 = Sunday). */
  every?: number;
  at?: { hour: number; minute?: number; weekdays?: number[]; timezone: string };
  run(nowMs: number): Promise<void>;
}

const localParts = (ms: number, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(p.weekday)) };
};

/** Timers that run once per slot across every instance (a durable claim per job and slot). Jobs are isolated. */
export function createScheduler(o: { jobs: ScheduledJob[]; claims: ClaimStore; telemetry: Telemetry; now?: () => number }) {
  const now = o.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  function slot(j: ScheduledJob, ms: number): string | null {
    if (j.every) return String(Math.floor(ms / j.every));
    if (j.at) {
      const l = localParts(ms, j.at.timezone);
      if (j.at.weekdays && !j.at.weekdays.includes(l.weekday)) return null;
      if (l.hour < j.at.hour || (l.hour === j.at.hour && l.minute < (j.at.minute ?? 0))) return null;
      return l.day;
    }
    return null;
  }
  async function tick(): Promise<string[]> {
    const ran: string[] = [];
    const ms = now();
    for (const j of o.jobs) {
      const s = slot(j, ms);
      if (s === null || !(await o.claims.claim(`job:${j.name}:${s}`, j.every ? Math.ceil(j.every / 1000) * 2 : 2 * 86_400))) continue;
      try { await j.run(ms); ran.push(j.name); o.telemetry.event('agent.turn', { channel: 'schedule', job: j.name, outcome: 'ran' }); }
      catch (e) { o.telemetry.exception(e, { where: 'schedule', job: j.name }); }
    }
    return ran;
  }
  return {
    tick,
    start(intervalMs = 60_000) { if (!timer) timer = setInterval(() => { void tick(); }, intervalMs); },
    stop() { if (timer) clearInterval(timer); timer = null; }
  };
}

/** A schedule's turn: no person (agent-initiated work may only read sources open to the whole audience). */
export function scheduleTurn(connection: string, job: string, data?: Record<string, unknown>): TurnContext {
  return { correlationId: newId('cid', 9), turnId: newId('turn', 9), from: null, host: { confirm: false, stepUp: false, cards: true, stream: false },
    channel: { kind: 'schedule', connection, conversationId: `schedule:${job}` as ConversationId, conversationKind: 'none', shared: false },
    event: { type: 'tick', job, ...(data ? { data } : {}) }, receivedAt: new Date().toISOString() };
}

export type { EntraObjectId, TenantId };
