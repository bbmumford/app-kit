# app-kit

Small, tenant-neutral TypeScript packages for agents and Microsoft 365 web apps. One agent engine ("the model may only
read or propose; a person confirms; the engine executes, verifies and records") fed by channels (Teams, web chat,
e-mail, MCP clients, schedules), tools that belong to the apps that own the data (each app's MCP server, called on
behalf of the person, with one confirmation-receipt protocol), neutral tool packs for platforms with no MCP server,
definitions loaded as a signed bundle, cards for every host, one chat component, Teams app packaging, and the token,
HTTP, JWT, schema and store pieces underneath. Each agent or app keeps its own repository, release, identity, Teams
app, persona and skills; this repository holds only what they would otherwise each build.

Status: 0.x, implemented with tests; not yet run in production by any app.

## Packages

| Package | Responsibility |
|---|---|
| `@bbmumford/bot-contracts` | Branded ids, the channel-neutral turn, risk classes and confirmation, tool sources, plans, `CardModel`, agent / skill / connection / host definitions with JSON Schemas, the signed bundle, `KitError`, delivery ports |
| `@bbmumford/core` | Managed identity and federated-credential tokens, on-behalf-of, the delegated-token check, HTTP with an allow-list, JWT and ES256, canonical JSON, the JSON Schema validator, safe regex, redaction, the untrusted-content fence, key-value and claim stores, telemetry and audit |
| `@bbmumford/mcp` | MCP server (Streamable HTTP, resource metadata, origin guard, person-bound sessions), client with write support, app MCP servers as tool sources on behalf of the person, tool sources from functions, confirmation receipts, risk ↔ annotations |
| `@bbmumford/bot-cards` | `CardModel` as Adaptive Card 1.5, a web view model and text; plan cards with read-back states |
| `@bbmumford/assistant-engine` | `createAgent`, the plan engine, turn loop, tool router, prompt, model port (fallback, daily budget), memory, built-in memory tools, signed definition loader, generic policy, evaluation runner |
| `@bbmumford/bot-core` | Channels: Teams (Bot Connector), web chat (streamed), e-mail, the agent as an MCP server, schedules; notices edited in place |
| `@bbmumford/tool-packs` | Azure Monitor alert state, Automation runbooks, named Log Analytics and Resource Graph queries, Microsoft Graph reads |
| `@bbmumford/chat-ui` | `<kit-chat>`, one chat web component for every host |
| `@bbmumford/teams-app` | Teams app manifest, lint for known traps, icons, version, zip, publish decided by read-back |
| `@bbmumford/bot-testing` | Fake issuer and Bot Connector, scripted model, MCP wiring, factories, contract and safety suites |

Dependency direction: `bot-contracts` depends on nothing; `core` depends on nothing here (web apps use it too);
`bot-cards` on contracts; `mcp` on contracts and core; `assistant-engine` on contracts, core and mcp; `bot-core` on
contracts, core, cards and mcp; `tool-packs` on contracts, core and mcp; `chat-ui` and `teams-app` on nothing;
`bot-testing` on everything (a dev dependency for apps).

## Rules

- **Ports and adapters.** Every side effect (HTTP, tokens, storage, queue, model, mail, Graph) is an interface; the
  packages ship default adapters and apps may bring their own.
- **Opaque.** The public surface is types, ports and `create*` factories. Each package's `exports` map exposes only
  `.`; no deep imports, so internals can change in a patch release.
- **No environment variables, no organisation values.** The packages read no environment variables and contain no
  organisation names, ids, domains or resource names. Each app maps its own settings into the option objects.
  `npm run check-neutral` enforces it with a deny list kept outside the repository.
- **No secrets.** Identities are managed identities or federated credentials; signing keys come from the app's key
  store per purpose. A client secret is never used.
- **Nothing that matters lives in instance memory.** Dedupe, welcome markers, conversation records, spent receipts,
  plan locks, rate limits, memory and tokens go through store ports with durable adapters.
- **Data, not code.** Personas, rules, skills, tool allow-lists, risk raises, routes, autonomy, model choice and budgets
  are definitions. An agent's code is its composition root, its fixed grant set and any pack only it uses.
- **Independent semver** per package with changesets and a CHANGELOG each; 0.x while extracting, 1.0 once two apps run
  a package in production. Apps pin exact versions and release a kit change through their own pipelines.
- **Consumption.** Until the owner says push, apps take vendored copies (`scripts/sync-vendor.mjs --apply`, with a hash
  manifest; `--check` fails on drift). Packages are public-ready (MIT, `publishConfig.access = public`), but **nothing
  is published or pushed from this repository unless its owner says so**.

## Working on it

```bash
npm install          # in a folder outside any synced drive
npm run check        # typecheck (tsc -b), neutrality check, tests
npm run changeset    # with every package change
node scripts/sync-vendor.mjs --consumer ../some-app --packages core,mcp --apply
```

The working copy may live in a synced folder; install, build and test in a copy outside it.
