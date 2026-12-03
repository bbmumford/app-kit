# @bbmumford/tool-packs

Neutral tools for platforms that have no MCP server of their own:

- **Azure Monitor alert state:** read an alert; change its state, with a card, read-back, and a scope allow-list.
- **Automation:** one tool per listed runbook (start it, with who asked; it returns a job handle), and a job reader. Only listed runbooks exist.
- **Log Analytics and Resource Graph:** NAMED query templates only. The model picks a template and typed parameters, which are escaped into literals; it never writes a query.
- **Microsoft Graph reads:** find people, a person and their manager, a person's groups, managed devices.

Each tool declares its risk, schema and the rights it needs; `missingRights` checks them against an agent's fixed grant
set. Every pack takes `tokenFor(caller, scope)`, so the app decides whose rights a call uses: the person's, on
behalf of them, or the agent's own fixed grants. Packs return tools; `createToolSource` from `@bbmumford/mcp` makes
them a source, and an agent turns them on as data.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
