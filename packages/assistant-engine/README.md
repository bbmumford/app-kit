# @bbmumford/assistant-engine

`createAssistantEngine`: the tool loop with a terminal `propose`, plans run step by step on the proposer's Confirm with per-attempt locks, verification by read-back, supersede, expiry and stale repair; single-use grants spent in a durable ledger; second-person approvals; a generic deny-by-default policy; durable memory; prompt assembly with static parts first; guards; model adapters with an ordered fallback and a daily token budget; an eval runner.

Seeded from: OpsDeck `core/assist` (`agent.ts`, `engine.ts`, `approvals.ts`, the generic half of `policy.ts`, `llm.ts`, `eval.ts`); the guard rules of the PowerShell service-desk assistant. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
