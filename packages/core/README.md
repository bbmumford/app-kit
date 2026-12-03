# @bbmumford/core

Shared by web apps, agents and MCP servers; depends on nothing else here.

- **Tokens without secrets:** a managed identity (the host's identity endpoint or the instance metadata service), a federated credential (an app registration that trusts the managed identity), a single-flight cache per scope.
- **On-behalf-of:** the person's token for this app, exchanged for another app's narrow scope; a claims challenge (step-up, consent) comes back as `TokenError` with its claims.
- **The delegated-token check:** `verifyDelegatedToken` checks the tenant, a delegated token, the scope and the calling app's allow-list; the raw token stays on the result, not enumerable.
- **HTTP:** a host allow-list (https only), a timeout, Retry-After backoff, failures as a status and a stable code. The upstream body is never in the message.
- **JWT:** decode, verify against a key set that re-reads once on an unknown kid (rate-limited), and ES256 detached signatures.
- **Data:** canonical JSON and hashes, the JSON Schema validator, safe regular expressions, redaction, and the untrusted-content fence.
- **Stores, telemetry and audit:** key-value stores with ETags and the "first writer wins" claim store built on them; telemetry and audit ports.

Reads no environment variables: every option comes from the app. The validator, canonical form, safe-regex check and
redaction are copies of the hub kernel's, so both accept and hash the same values.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
