# @bbmumford/core

Outbound tokens (`TokenProvider`: user-assigned managed identity or a federated credential, single-flight cache), an `HttpClient` with timeout, Retry-After backoff and a host allow-list, JWT decode / verify helpers, Graph helpers, a cache, the `ClaimStore` ("first writer wins" with TTL) and `Telemetry` / `AuditSink` over REST. Used by web apps too, so it depends on nothing else here.

Seeded from: Yard `lib/identity.ts`, `lib/http.ts`, `lib/graph.ts`, `lib/ratelimit.ts` and its `track()`; the OpsDeck SSRF helper. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
