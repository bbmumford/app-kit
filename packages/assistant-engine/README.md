# @bbmumford/assistant-engine

"The model may only read or propose; a person confirms; the engine executes, verifies and records."

- **`createAgent`:** one turn from any channel. The agent's audience, a per-person rate, and the refusal of a PIN, password or code typed into chat (not stored, not sent to the model) come before the model. The prompt is built from the definitions (persona, rules, skill instructions, what it may propose). The reasoning tier handles multi-step asks. Output is neutral (text, cards, citations, step-up) through `emit`.
- **The plan engine:** seeded from the hub assistant's engine, with the same rules: `propose` prepares every step through its owning app, only the proposer presses, steps run in order, once per attempt, running to unknown when cut off, expiry, supersede. Added: a read-back after every write (a failed one is `unverified`, with the evidence), and tools in trial (`shadow`) that are shown but never run. A tool that starts work it can't finish in the press reads back "still running", and its result arrives later through `agent.settle` (done, unverified, or failed with Retry).
- **Card buttons that open a plan** (`agent.offer`, `agent.quick`): an app's own card (an alert) carries a button whose offer the agent keeps (the tool, its fixed input, a small form). The press drafts a one-step plan as whoever pressed it; a `confirm`-level step runs at once, since the press was the confirmation, and a typed or destructive one waits on its card.
- **Private tools** (`ToolSpec.private`): asked for in a shared chat, the plan card goes only to the person's own 1:1 chat with the agent (`reachPrivately` says whether they have one; without it nothing is drafted). The shared chat sees only the record the step changes.
- **What the model may not claim:** a reply that imitates the engine's record lines (`[PROPOSED …]`, `[DONE …]`) is not sent; the model is asked again once, then those lines are dropped. A pressed step shows as running at once, with no buttons, before it runs.
- **Screenshots** (`images`): the images that travel with a message reach the model with it and are never stored.
- **The tool router:** offers only the tools a definition's allow-list turns on (`!pattern` turns one off). It raises risk, never lowers it, applies skills, audiences and kill switches, and presents MCP servers, tool packs and local actions as one capability port.
- **The model port:** in-tenant endpoint only, the chat or reasoning tier, fallback on 429, 5xx and timeouts, and a daily token budget in the agent's time zone.
- **Memory:** a conversation window and the person's own notes, stored redacted, with built-in tools for "what do you remember", "remember", "forget" and "forget everything".
- **Definitions:** a signed, versioned bundle (ES256 under a key epoch). Older, foreign or badly signed bundles are refused; the last good bundle is kept on disk, and the in-image defaults stay as the floor.
- **Policy and evaluation:** generic deny-by-default policy for the agent's own tools; an evaluation runner (tools, plan shape, reply, citations) and a release gate that refuses a score drop.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
