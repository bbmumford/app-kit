// Types the harness re-uses from the packages it tests.
export type { Caller, CardModel, ConversationId, EntraObjectId, TenantId, ToolSource, TurnContext, TurnOutput } from '@bbmumford/bot-contracts';
import type { ChatOut } from '@bbmumford/assistant-engine';
import type { EvalRun } from '@bbmumford/assistant-engine';
export type ChatOutLike = ChatOut;
export type EvalRunLike = EvalRun;
