# @bbmumford/mcp

Model Context Protocol for apps and agents.

- **Server.** `createMcpServer` speaks Streamable HTTP (JSON-RPC answers). It serves protected-resource metadata (RFC 9728) and a `WWW-Authenticate` pointer to it, guards browser origins, binds sessions to the person, and fences tool output as untrusted.
- **Serving tools.** `serveToolSources` exposes tool sources with the one confirmation protocol: a consequential tool's first call returns the card and a receipt, and only a second call with that receipt, the same input and the same person runs it.
- **Only a person confirms.** A client holding a receipt is software, so its second call counts only when the person approved that confirmation in the app (`confirmMode: "web"`, the default: the first call carries an `approveUrl`, `approvalStore` keeps the confirmations and the person's decision, and a call before the press is refused with `confirm_by_person`), or when the organisation listed the client as a trusted host that collects the person's own press (`confirmMode: "token"`, audited per run). The client policy is data in exactly the hub's MCP settings shape (`clientPolicy` open or allowlist; per client app id `name`, `enabled`, `maxTier`, `confirmMode`, `denyTools`, and the hub's own `domains` and `rate`, which a kit server checks for shape only; `clientPolicyProblems` checks it). A server with no approval store offers in-app clients no consequential tools.
- **Receipts.** `createReceipts` gives HMAC receipts bound to the tool, the canonical input hash, the person and the origin kind, single use through a durable claim. They are the same as the hub's capability receipts.
- **Tool sources from functions.** `createToolSource` covers packs and an agent's own actions: schema-validated input, cards drawn from a read of the record, typed confirmation, prechecks, and read-back.
- **Client.** `createMcpClient` sessions, pages through `tools/list`, and reads SSE or JSON.
- **App servers as tool sources.** `mcpToolSource` makes an app's MCP server a tool source, called on behalf of each person (the on-behalf-of exchange per call). Preparing a write never calls a tool that takes no confirmation. A server's approval link becomes the card's "approve it in the app first" line; typed words are sent only to a server whose tool takes them.
- **Risk mapping.** A kit server states risk in `_meta.risk`. Without it, a read-only hint means `read`, and anything else counts as `destructive`.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
