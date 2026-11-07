// The language model: one parameter mapping for every bot, retry on 429 / 5xx with Retry-After, an ordered fallback,
// and a daily token budget.
import type { JsonSchema } from '@bbmumford/bot-contracts';
import type { HttpClient, TokenProvider } from '@bbmumford/core';
import { notImplemented } from './internal.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
export interface ChatTool { name: string; description: string; parameters: JsonSchema }
export interface ChatOut { content: string | null; toolCalls: { id: string; name: string; arguments: string }[]; usage?: { prompt: number; cached: number; completion: number }; finish?: 'stop' | 'tool_calls' | 'length' | 'content_filter' }

export interface LlmProvider {
  readonly name: string;
  chat(i: { deployment: string; messages: ChatMessage[]; tools?: ChatTool[]; maxTokens: number; temperature?: number; effort?: 'none' | 'low' | 'medium' | 'high' | null; signal?: AbortSignal }): Promise<ChatOut>;
  json(i: { deployment: string; system: string; user: string; schema: JsonSchema; name: string; maxTokens: number; effort?: string | null }): Promise<unknown>;
}

/** One copy of the reasoning-model (max_completion_tokens + reasoning_effort) vs older-model (max_tokens + temperature) mapping, chosen per deployment. */
export function azureOpenAi(_o: { endpoint: string; apiVersion: string; tokens: TokenProvider; http?: HttpClient }): LlmProvider {
  return notImplemented('azureOpenAi');
}

/**
 * Model fallback (approved default for every bot): a 429 or 5xx is retried after Retry-After (capped), then the next
 * deployment in order, with the request rebuilt for that model's family; a timeout or a missing deployment moves on at
 * once; other 4xx are not retried. When nothing answers: KitError model_unavailable with a plain "busy" message.
 */
export function withFallback(_primary: { provider: LlmProvider; deployment: string }, ..._fallbacks: { provider: LlmProvider; deployment: string }[]): LlmProvider {
  return notImplemented('withFallback');
}

/** Today's token count, shared by every instance (ETag / insert-only store); the day is the bot's time zone. */
export interface TokenBudgetStore { used(day: string): Promise<number | null>; add(day: string, tokens: number): Promise<void> }

/**
 * Daily token budget per bot (approved default: every bot sets one). Checked before each call, counted after;
 * past the budget: KitError budget_exceeded with a plain message until midnight. An unreadable count never blocks
 * (it is a cost guard, not a security control).
 */
export function withTokenBudget(_inner: LlmProvider, _o: { dailyTokens: number; store: TokenBudgetStore; timezone: string }): LlmProvider {
  return notImplemented('withTokenBudget');
}
