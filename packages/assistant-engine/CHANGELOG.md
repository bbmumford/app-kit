# @bbmumford/assistant-engine

## 0.12.0

- `toolContext: 'routed'` (default `'full'`, unchanged): each turn carries only the tools of the skills the request needs (`routeSkills`: asks, title and purpose; the last two turns' skills; `alwaysSkills`; every skill when nothing fits), one line each, through the same five tools on every call: `find_tools`, `describe_tools`, `use_tool`, `propose` and `list_open_plans`. A tool run through `use_tool` counts as used under its own id.
- In every mode: once a conversation reads something that may carry someone else's words (a read without `trustedOutput`, a screenshot), a change that would run at once is proposed on a card instead, for the rest of the conversation (kept by `kvMemoryStore`; `MemoryStore.conversation` / `keepConversation`). A change that runs at once posts a done notice. In a shared chat a private change is always proposed, to the person's own chat.
- A hub skill's purpose is kept apart as `purpose`; `list_my_notes` is `trustedOutput`.

## 0.11.4

- A hub agent's skill references in the hub's own form, `agent-skill:<key>` with an optional `@<version>`, now find their skills (`hubSkillKey`). The overlay looked for a skill keyed with the prefix, found none and kept the image's skill, so the hub's skill words never applied. Bare keys read as before; another kind's reference (a hub code skill) names no skill the app runs.

## 0.11.3

- A skill's exclusion (`!pattern`) takes a tool out whether it names the tool's bare name or its whole id (`<connection>/<tool>`), whichever form the pattern that let the tool in used: `['desk/*', '!delete_ticket']` no longer offers `desk/delete_ticket`. The hub reads what a skill names the same way.

## 0.11.2

- `checkDefinitions` also refuses an agent whose rules are over 16000 characters together, so a signed bundle over it is refused (the last good stays) and an image's own definitions over it don't start.

## 0.11.1

- Released with the kit; no changes in this package.

## 0.11.0

- An app's agent words from its hub, moved here from the agent apps so they share one copy: `hubBundleProblems` (an app's hub-bundle settings), `overlay` (the hub's persona, rules, welcome and skills laid over the image's bundle; what the agent may reach stays the app's) and `hubDefinitions` (the loader around it). The hub's `welcome` replaces the image's ("" means none; absent, or longer than a definition holds, keeps the image's, said once as `bundle.welcome`). `welcomeOf(bundle)` gives the welcome a new conversation hears, with the agent's terms filled in.

## 0.10.0

- Released with the kit; no changes in this package.

## 0.9.1

- Released with the kit; no changes in this package.

## 0.9.0

- A turn ends when its time is up (`budgets.turnTimeoutMs`, declared before but not enforced; a channel's own limit from `budgets.turnTimeoutMsByChannel`): the model call in flight is abandoned with no fallback after it, no further round or tool call starts, a tool already running finishes (a confirmed write is never cut off), and the turn says "This is taking longer than usual. Ask me again in a moment, or open the chat in Teams." (in Teams, without the last part). `agent.turn` logs outcome `timeout`; `turnTimeoutFor` says a channel's limit.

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

- Added: `CapabilityPort.approve(receipt, person, typed)`, as in the hub: the press approves the receipt as the person before it counts; a refused approval runs nothing.
- Added: a step whose app answers `confirm_by_person` stays open with its receipt (no `[FAILED …]` line), and the card says where to approve it before pressing again.

## 0.4.0

- Added: private tools (`ToolSpec.private`). Asked for in a shared chat, the plan card goes only to the person's own 1:1 chat with the agent, and the shared chat sees only the record it changes. `AgentOptions.reachPrivately(turn)` says whether the person has a 1:1 chat; when they have none, nothing is drafted and the model is told why.
- Added: a reply that imitates the engine's own record lines (`[PROPOSED …]`, `[DONE …]` and the rest) is not sent. The model is told once and asked again; a second one loses those lines. Metric `engine.fake_record`.
- Added: screenshots. `AgentOptions.images(turn)` gives the images that travel with a message (data URLs); they reach the model with the message and are never stored. A message that is only a screenshot still gets a turn.
- Added: `PressInput.onRunning`. A pressed step is redrawn as running, with no buttons, once it is recorded and before it runs; the result replaces it in place.
- Added: both `agent.turn` events carry the turn's correlation id.
- Changed: a card button's form field that the person emptied is left out of the step (an optional field stays unset) instead of being sent empty.
- Fixed: the daily budget lost counts when many instances added at the same moment. A write that meets a changed ETag reads again and adds again, up to 20 times, after a short random wait.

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
