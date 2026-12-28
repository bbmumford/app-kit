# @bbmumford/core

## 0.12.0

- Released with the kit; no changes in this package.

## 0.11.4

- Released with the kit; no changes in this package.

## 0.11.3

- Released with the kit; no changes in this package.

## 0.11.2

- Released with the kit; no changes in this package.

## 0.11.1

- Released with the kit; no changes in this package.

## 0.11.0

- Released with the kit; no changes in this package.

## 0.10.0

- `HttpRequest.binary: { maxBytes }`: the answer as bytes (a Uint8Array), refused past the cap.

## 0.9.1

- Released with the kit; no changes in this package.

## 0.9.0

- Released with the kit; no changes in this package.

## 0.8.1

- Released with the kit; no changes in this package.

## 0.8.0

- Released with the kit; no changes in this package.

## 0.7.0

- The hub's signed bundle: `hubBundleLoader` loads an AI agent's definitions from its hub (`GET /api/agent-bundles/<agent>`), checks the hub signed them for this agent and this app, keeps the last good one across restarts and runs on it when a load fails, for at most 24 hours since the hub last vouched for it (`HUB_BUNDLE_MAX_AGE_MS`; a 401 included); a 410 marks it ended. `hubAgentRuns` says whether the app may answer, and `hubAgentStopped` why not.

## 0.6.0

- Released with the kit; no changes in this package.

## 0.5.1

- Released with the kit; no changes in this package.

## 0.5.0

- Changed: the `principal` format names a published definition acting on its own grants as `def:<kind>/<key>@<version>` (was `flow:<key>@<version>`), as in the hub.

## 0.4.0

- Released with the kit; no changes in this package.

## 0.3.0

- Released with the kit; no changes in this package.

## 0.2.1

- Released with the kit; no changes in this package.

## 0.2.0

- Added: `keyVaultSecrets` (secrets by name as the app's own identity), and wall-clock times in a named time zone (`toLocalStamp`, `fromLocalStamp`, `formatLocalWindow`), daylight saving included.

## 0.1.0

- Implemented: managed identity and federated-credential tokens, on-behalf-of, the delegated-token check, HTTP with an allow-list, JWT and ES256, canonical JSON, the JSON Schema validator, safe regex, redaction, the untrusted-content fence, key-value and claim stores (memory, Azure Table storage), telemetry and audit.

## 0.0.0

- Skeleton: the package's contracts (types, ports and factory signatures).
