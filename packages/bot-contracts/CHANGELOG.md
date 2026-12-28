# @bbmumford/bot-contracts

## 0.12.0

- `SkillDefinition.purpose` (at most 300 characters), for routing; `ToolSpec.trustedOutput`: a read whose result carries no one else's words.

## 0.11.4

- Released with the kit; no changes in this package.

## 0.11.3

- Released with the kit; no changes in this package.

## 0.11.2

- An agent's rule may be up to 2000 characters (was 1000), and its rules together up to 16000: `AGENT_RULE_MAX`, `AGENT_RULES_MAX_CHARS`, and `agentRulesProblems` for what the schema can't say (the rules together, at `/rules`). The hub's agent kind has the same limits.

## 0.11.1

- Released with the kit; no changes in this package.

## 0.11.0

- Released with the kit; no changes in this package.

## 0.10.0

- Released with the kit; no changes in this package.

## 0.9.1

- Released with the kit; no changes in this package.

## 0.9.0

- `Budgets.turnTimeoutMsByChannel`: a channel's own turn limit (5 s to 10 min), in place of `turnTimeoutMs`.

## 0.8.1

- Released with the kit; no changes in this package.

## 0.8.0

- Released with the kit; no changes in this package.

## 0.7.0

- Released with the kit; no changes in this package.

## 0.6.0

- Released with the kit; no changes in this package.

## 0.5.1

- Released with the kit; no changes in this package.

## 0.5.0

- Added: the refusal code `confirm_by_person`.

## 0.4.0

- Added: `ToolSpec.private` (see assistant-engine).

## 0.3.0

- Added: `Notice.to.exclude`, conversations of the route a notice leaves out (the chat a thing was asked in already has its own card).
- Added: `ToolResult.card`, a read's card for the person (a status table); the model still reads only the output.
- Added: `CardInput` and `CardAction.form` (a button's fold-out form), `PlanOffer` (a button that opens a one-step plan), `StepSettlement` and `parseLockKey` (a tool that finishes in the background reports to its plan step).

## 0.2.1

- Released with the kit; no changes in this package.

## 0.2.0

- Added: `MailMessage` and `InlineImage` (an image the HTML shows by `cid:`), used by `MailPort`.

## 0.1.0

- Channel-neutral turns, the five risk classes with confirmation floors, tool sources, plans with read-back states, cards for every host, agent / skill / connection / host definitions with JSON Schemas, the signed bundle, `parsePersonId`, friendly error messages.

## 0.0.0

- Skeleton: the package's contracts (types, ports and factory signatures).
