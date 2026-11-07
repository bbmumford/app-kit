# @bbmumford/mcp

The parts of a Model Context Protocol server more than one app needs: the Streamable HTTP protocol, signed sessions bound to a person, RFC 9728 protected-resource metadata, an origin guard, fencing of untrusted tool output, and serving skills as MCP tools (a write stays a confirmed action; an MCP client confirming redeems a grant).

Seeded from: Yard `mcp/protocol.ts`, `session.ts`, `oauth.ts`, `safety.ts`. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
