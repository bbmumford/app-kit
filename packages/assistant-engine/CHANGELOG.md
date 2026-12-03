# @bbmumford/assistant-engine

## 0.2.1

- Added: the who-resolver may return the person's e-mail, used when the channel didn't carry one (Teams). Display and mail only, never an identity decision.

## 0.2.0

- Fixed: a refused `propose` no longer ends the turn. No card was shown, so the model now reads the reason and answers the person (it used to end with the "card shown" reply).

## 0.1.0

- Implemented: `createAgent`, the plan engine (seeded from the hub assistant's, plus read-back and trial tools), the turn loop, the tool router, the prompt, the model port with fallback and a daily budget, memory with built-in memory tools, the signed definition loader, generic policy, the evaluation runner.

## 0.0.0

- Skeleton: the package's contracts (types, ports and factory signatures).
