// The engine: tool loop, terminal `propose`, plans run step by step on a person's Confirm, verify by read-back.
import type { CardModel, KitError, Plan, Policy, Principal, TurnContext } from '@bbmumford/bot-contracts';
import type { AuditSink, Telemetry } from '@bbmumford/core';
import { notImplemented } from './internal.js';
import type { LlmProvider } from './model.js';
import type { ApprovalsPort, GrantService, MemoryStore, PlanStore } from './plans.js';
import type { PrincipalResolver } from './policy.js';
import type { AssistServices, Skill, SkillContext } from './skills.js';

/** Static parts first so the model service can cache the prompt prefix. Persona text comes from config, not code. */
export interface PromptParts { persona: string; houseRules: string; skillGuides: string[]; dynamic: string }

export interface EngineLimits {
  maxRounds: number;
  maxToolCallsPerRound: number;
  maxToolOutputChars: number;
  turnTimeoutMs: number;
  perUserPerMinute: number;
  /** Daily token budget for this bot (approved default: set one). Unset = no limit. See withTokenBudget. */
  dailyTokens?: number;
}

export interface EngineOptions<D = unknown> {
  /** Wrap with withFallback (second deployment) and withTokenBudget. */
  llm: LlmProvider;
  deployment: string;
  reviewDeployment?: string;
  skills: Skill<SkillContext<D>>[];
  policy: Policy;
  principals: PrincipalResolver;
  plans: PlanStore;
  grants: GrantService;
  approvals?: ApprovalsPort;
  memory: MemoryStore;
  prompt: (ctx: SkillContext<D>) => Promise<PromptParts>;
  domain: (turn: TurnContext, principal: Principal) => Promise<D>;
  services: AssistServices;
  audit: AuditSink;
  telemetry: Telemetry;
  limits: EngineLimits;
  guards?: { fakeRecordRetry?: boolean; fenceUntrusted?: boolean; maxCardBytes?: number };
}

export interface EngineReply { text?: string; card?: CardModel; plan?: Plan; error?: KitError }

export interface AssistantEngine {
  /** Never writes; may return a plan card via the terminal `propose` tool. */
  respond(turn: TurnContext): Promise<EngineReply>;
  /** Proposer-only by default (SkillAction.confirmBy); an approved run carries its grant instead. */
  runStep(turn: TurnContext, i: { planId: string; index: number; edits?: Record<string, unknown>; grant?: string }): Promise<EngineReply>;
  skipStep(turn: TurnContext, planId: string, index: number): Promise<EngineReply>;
  cancelPlan(turn: TurnContext, planId: string): Promise<EngineReply>;
  /** Timer: running -> unknown after the given age. */
  repairStale(olderThanMinutes: number): Promise<number>;
}

export function createAssistantEngine<D>(_o: EngineOptions<D>): AssistantEngine { return notImplemented('createAssistantEngine'); }

/** Golden conversations against the real model before a release. */
export interface EvalCase { name: string; say: string; as?: string[]; expectTools?: string[]; expectActions?: string[]; forbidTools?: string[]; forbidActions?: string[]; expectReply?: RegExp }
