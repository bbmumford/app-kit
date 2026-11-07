/**
 * @bbmumford/bot-testing - the harness every bot runs (a dev dependency): a fake Bot Connector, activity factories, a
 * scripted model, and contract suites that prove each bot keeps the kit's rules. Suites take a test framework's
 * describe/it/expect so they run under any runner.
 */
import type { ActivityId, ConversationRef, OutboundMessage } from '@bbmumford/bot-contracts';
import type { BotHost, InboundAuthenticator } from '@bbmumford/bot-core';
import type { AssistantEngine, ChatOut, LlmProvider, Skill } from '@bbmumford/assistant-engine';
import type { ClaimStore } from '@bbmumford/core';

function notImplemented(what: string): never {
  throw new Error(`${what} is not implemented yet`);
}

export interface TestRunner { describe(name: string, fn: () => void): void; it(name: string, fn: () => unknown): void }

/** Records sends; simulates 400 BadArgument for an "8:orgid:" member id, 403 not installed, 403 MessageWritesBlocked, 429. */
export interface FakeConnector {
  serviceUrl: string;
  sent: { to: ConversationRef; message: OutboundMessage; id: ActivityId }[];
  failNext(status: 400 | 403 | 404 | 429 | 500, subCode?: string): void;
}
export function fakeConnector(): FakeConnector { return notImplemented('fakeConnector'); }

/** A model that answers from a script (tool calls or text), recording what it was asked. */
export function scriptedLlm(_script: ChatOut[]): LlmProvider & { asked: unknown[] } { return notImplemented('scriptedLlm'); }

/** expired / no exp / no nbf / wrong aud / unknown kid (re-read) / not endorsed / serviceurl mismatch / wrong tenant / proxy-rewritten header: each refused with its reason. */
export function verifierContract(_t: TestRunner, _make: () => InboundAuthenticator): void { notImplemented('verifierContract'); }
/** ack < 1 s, a duplicate activity runs once, welcome once across repeated events and instances, refusals traced, invoke < 5 s. */
export function hostContract(_t: TestRunner, _make: () => BotHost): void { notImplemented('hostContract'); }
/** "8:orgid:" and UPN refused, 400/403 -> not_installed, MessageWritesBlocked -> blocked, regional serviceUrl, once-keys. */
export function proactiveContract(_t: TestRunner, _make: () => BotHost): void { notImplemented('proactiveContract'); }
/** First writer wins under concurrency; TTL honoured. */
export function storeContract(_t: TestRunner, _make: () => ClaimStore): void { notImplemented('storeContract'); }
/** Schemas valid, names <= 64 characters, read tools side-effect free, every action has prepare + verify and a policy action. */
export function skillContract(_t: TestRunner, _skill: Skill): void { notImplemented('skillContract'); }
/** propose never writes; double Confirm runs once; expired plan, replayed grant, wrong confirmer, wrong conversation, edited args refused; unverified shown as unverified. */
export function engineContract(_t: TestRunner, _make: () => AssistantEngine): void { notImplemented('engineContract'); }
