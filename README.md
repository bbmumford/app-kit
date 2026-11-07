# app-kit

Small, tenant-neutral TypeScript packages for Microsoft 365 web apps and Teams bots: the Teams channel plumbing
(inbound authentication, acknowledge and queue, de-duplication, welcome once, conversation store, proactive messages,
single sign-on, notices), one assistant engine ("the model may only read or propose; a person confirms; the engine
executes, verifies and records"), Adaptive Card rendering, Teams app packaging and publishing, and the shared HTTP,
token, JWT, claim-store and telemetry pieces underneath them. Each app keeps its own repository, release pipeline,
Teams app, persona and skills; this repository holds only what they would otherwise build three times.

Status: skeleton. The packages export their contracts (types, ports and factory signatures); implementations are
extracted from the apps that already run them, one package at a time, with their tests.

## Packages

| Package | Responsibility | Seeded from |
|---|---|---|
| `@bbmumford/bot-contracts` | Branded ids, `PersonRef`, `ConversationRef`, `InboundEvent`, `TurnContext`, `KitError`, `CardModel`, plan / grant / policy types, the cross-package ports; JSON Schemas for non-TypeScript skill hosts | all three assistants |
| `@bbmumford/core` | HTTP with retry / timeout / allow-list, `TokenProvider` (managed identity, federated credential), JWT verify / decode, Graph helpers, cache, `ClaimStore`, `Telemetry` / `AuditSink` (REST, no SDK) | Yard `lib/identity.ts`, `lib/http.ts`, `lib/graph.ts`, `lib/ratelimit.ts`, `track()`; OpsDeck SSRF helper |
| `@bbmumford/teams-app` | Teams app definition to manifest, icons, lint for known traps, zip, catalog publish decided by read-back, install upgrades with pacing, availability / pin plan; dry-run by default | Yard `publish-teams-app.mjs`, `teams-manifest.mjs`, `build-teams-app.mjs`; OpsDeck `manifest.ts`, `pack.ts` |
| `@bbmumford/mcp` | MCP Streamable HTTP protocol, signed sessions, protected-resource metadata, origin guard, untrusted-content fencing, skills served as MCP | Yard `mcp/protocol.ts`, `session.ts`, `oauth.ts`, `safety.ts` |
| `@bbmumford/bot-core` | `createBotHost`: inbound verify, normalise, `bot.activity` event, dedupe, conversation refs, ack, queue, worker; channel, proactive, install, SSO, notices, mail ports; group-chat mention gating | Yard `bot.ts`; OpsDeck `platform/assist/teams.ts`, `botauth.ts`; the PowerShell service-desk assistant's broadcast and shared-chat rules |
| `@bbmumford/assistant-engine` | `createAssistantEngine`: tool loop, terminal `propose`, plans with per-attempt locks, verify by read-back, supersede, expiry, stale repair; grants; approvals; generic policy; memory port; prompt assembly; guards; model adapters with fallback and a daily token budget; eval runner | OpsDeck `core/assist` (`agent.ts`, `engine.ts`, `approvals.ts`, `policy.ts`, `llm.ts`, `eval.ts`); the service-desk assistant's guard rules |
| `@bbmumford/bot-cards` | Plan, approval, notice, alert, sign-in and error cards; Execute / Submit switch; runtime size guard; theme hook (no brand colours in code) | OpsDeck `cards.ts`; Yard `cards.ts` |
| `@bbmumford/bot-testing` | Fake Bot Connector, activity factories, scripted model, contract suites every bot runs, eval runner | OpsDeck `fake.ts`, `eval.ts`; Yard test helpers |

Dependency direction: `bot-contracts` depends on nothing; `core` depends on nothing in this repository (web apps use it
too); `bot-cards` on contracts; `bot-core` and `assistant-engine` on contracts, core and cards; `teams-app` and `mcp`
on core; `bot-testing` on everything (a dev dependency for apps).

## Rules

- **Ports and adapters.** Every side effect (HTTP, tokens, storage, queue, model, mail, Graph) is an interface; the
  packages ship default adapters and apps may bring their own.
- **Opaque.** The public surface is types, ports and `create*` factories. Each package's `exports` map exposes only
  `.`; no deep imports, so internals can change in a patch release.
- **No environment variables, no organisation values.** The packages read no environment variables and contain no
  organisation names, ids, domains or resource names. Each app maps its own settings into the option objects.
  `npm run check-neutral` enforces it with a deny list kept outside the repository.
- **No secrets.** Identities are managed identities or federated credentials; signing keys come from the app's key
  store per purpose. A client secret is a legacy adapter only.
- **Nothing that matters lives in instance memory.** Dedupe, welcome markers, conversation refs, spent grants, rate
  limits, memory and tokens go through store ports with durable adapters.
- **Independent semver** per package with changesets and a CHANGELOG each; 0.x while extracting, 1.0 once two apps run
  a package in production. Apps pin exact versions and release a kit change through their own pipelines.
- **Consumption.** Until the owner says push, apps take vendored copies (`scripts/sync-vendor.mjs`, with a hash
  manifest and a drift check). Packages are public-ready (MIT, `publishConfig.access = public`), but **nothing is
  published or pushed from this repository unless its owner says so**.

## Working on it

```bash
npm install          # in a folder outside any synced drive
npm run check        # typecheck (tsc -b), neutrality check, tests
npm run changeset    # with every package change
```

The working copy may live in a synced folder; install and build in a copy outside it.
