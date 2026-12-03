# @bbmumford/assistant-engine

"The model may only read or propose; a person confirms; the engine executes, verifies and records."

- **`createAgent`:** one turn from any channel. The agent's audience, a per-person rate, and the refusal of a PIN, password or code typed into chat (not stored, not sent to the model) come before the model. The prompt is built from the definitions (persona, rules, skill instructions, what it may propose). The reasoning tier handles multi-step asks. Output is neutral (text, cards, citations, step-up) through `emit`.
- **The plan engine:** seeded from the hub assistant's engine, with the same rules: `propose` prepares every step through its owning app, only the proposer presses, steps run in order, once per attempt, running to unknown when cut off, expiry, supersede. Added: a read-back after every write (a failed one is `unverified`, with the evidence), and tools in trial (`shadow`) that are shown but never run.
- **The tool router:** offers only the tools a definition's allow-list turns on (`!pattern` turns one off). It raises risk, never lowers it, applies skills, audiences and kill switches, and presents MCP servers, tool packs and local actions as one capability port.
- **The model port:** in-tenant endpoint only, the chat or reasoning tier, fallback on 429, 5xx and timeouts, and a daily token budget in the agent's time zone.
- **Memory:** a conversation window and the person's own notes, stored redacted, with built-in tools for "what do you remember", "remember", "forget" and "forget everything".
- **Definitions:** a signed, versioned bundle (ES256 under a key epoch). Older, foreign or badly signed bundles are refused; the last good bundle is kept on disk, and the in-image defaults stay as the floor.
- **Policy and evaluation:** generic deny-by-default policy for the agent's own tools; an evaluation runner (tools, plan shape, reply, citations) and a release gate that refuses a score drop.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
