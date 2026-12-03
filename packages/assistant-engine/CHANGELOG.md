# @bbmumford/assistant-engine

## 0.3.0

- Added: card buttons that open a one-step plan. `agent.offer(spec)` keeps the tool, its fixed input and the form's inputs (option `offers`, a store) and returns the button; `agent.quick(turn, { offer, values })` drafts the step as whoever pressed it, from the offer and only the form's own values. The press is the confirmation, so a `confirm`-level step runs at once (its card shows it working, then the result); a typed or destructive step waits on its card for a normal press.
- Added: a read's card (`ToolResult.card`) is shown to the person; the model gets the data only.
- Added: `agent.settle` and `settleStep`: a background result for a step whose tool started work it could not finish in the press (it read back "still running"). Only that attempt of that step: done, unverified or failed (the plan opens again for Retry), with the memory line and the audit entry.

## 0.2.1

- Added: the who-resolver may return the person's e-mail, used when the channel didn't carry one (Teams). Display and mail only, never an identity decision.

## 0.2.0

- Fixed: a refused `propose` no longer ends the turn. No card was shown, so the model now reads the reason and answers the person (it used to end with the "card shown" reply).

## 0.1.0

- Implemented: `createAgent`, the plan engine (seeded from the hub assistant's, plus read-back and trial tools), the turn loop, the tool router, the prompt, the model port with fallback and a daily budget, memory with built-in memory tools, the signed definition loader, generic policy, the evaluation runner.

## 0.0.0

- Skeleton: the package's contracts (types, ports and factory signatures).
