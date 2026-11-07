# @bbmumford/bot-testing

A fake Bot Connector that records sends and simulates the refusals bots meet (400 BadArgument for an "8:orgid:" member id, 403 not installed, 403 MessageWritesBlocked, 429), activity factories, a scripted model, an eval runner, and the contract suites (verifier, host, proactive, store, skill, engine) each bot runs in its own checks. A dev dependency.

Seeded from: OpsDeck `fake.ts`, `eval.ts`; Yard test helpers. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
