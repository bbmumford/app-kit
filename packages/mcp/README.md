# @bbmumford/mcp

Model Context Protocol for apps and agents.

- **Server.** `createMcpServer` speaks Streamable HTTP (JSON-RPC answers). It serves protected-resource metadata (RFC 9728) and a `WWW-Authenticate` pointer to it, guards browser origins, binds sessions to the person, and fences tool output as untrusted.
- **Serving tools.** `serveToolSources` exposes tool sources with the one confirmation protocol: a consequential tool's first call returns the card and a receipt, and only a second call with that receipt, the same input and the same person runs it.
- **Receipts.** `createReceipts` gives HMAC receipts bound to the tool, the canonical input hash, the person and the origin kind, single use through a durable claim. They are the same as the hub's capability receipts.
- **Tool sources from functions.** `createToolSource` covers packs and an agent's own actions: schema-validated input, cards drawn from a read of the record, typed confirmation, prechecks, and read-back.
- **Client.** `createMcpClient` sessions, pages through `tools/list`, and reads SSE or JSON.
- **App servers as tool sources.** `mcpToolSource` makes an app's MCP server a tool source, called on behalf of each person (the on-behalf-of exchange per call). Preparing a write never calls a tool that takes no confirmation.
- **Risk mapping.** A kit server states risk in `_meta.risk`. Without it, a read-only hint means `read`, and anything else counts as `destructive`.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
