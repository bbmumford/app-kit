# @bbmumford/mcp

## 0.12.0

- `_meta.trustedOutput` on a read, both ways (`toMcpTool`, `fromMcpTool`); a write never claims it.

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

- Released with the kit; no changes in this package.

## 0.9.1

- Released with the kit; no changes in this package.

## 0.9.0

- Released with the kit; no changes in this package.

## 0.8.1

- Released with the kit; no changes in this package.

## 0.8.0

- Released with the kit; no changes in this package.

## 0.7.0

- Released with the kit; no changes in this package.

## 0.6.0

- Released with the kit; no changes in this package.

## 0.5.1

- Changed: the client policy uses the hub's MCP settings shape exactly: `clientPolicy` (was `mode`; absent = open), names of at most 80 characters, at most 50 clients, and the hub's messages. An entry may carry `denyTools` (applied: those tools are hidden from that client and unknown if called), and the hub's `domains` and `rate` (checked for shape; the hub applies them).

## 0.5.0

- Added: only a person confirms. A client's receipt counts only once its person approved the confirmation in the app (`confirmMode: "web"`, the default) or when the client is listed as a trusted host that collects the person's own press (`confirmMode: "token"`, audited per run as `mcp.confirmed`). A call before the approval is refused with `confirm_by_person`; nothing runs and the receipt stays good.
- Added: the client policy (`McpServerOptions.clients`, the hub's shape): `mode` open or allowlist, and per client app id `enabled`, `maxTier` (0 reads, 1 changes without confirmation, 2 consequential) and `confirmMode`. `clientPolicyProblems`, `viaOf` and `tierOf` read it. An unlisted client on an allow-list, or a disabled one, gets 403 `client_not_allowed`; tools above a client's tier are hidden and refused.
- Added: `approvalStore` (pend, show, decide with the typed words, approved) for the app's approval page, and `ServeOptions.approveUrl`, which the first call hands to the client. A server with no approval store offers in-app clients no consequential tools.
- Added: `receiptIdOf` and `sameWords`, as in the hub.
- Changed: `Authenticated` carries the calling `client` (the token's azp / appid); `McpHandlers` receive the client's place in the policy (`via`).
- Changed: `mcpToolSource` sends the typed words only to a server whose tool takes them (the hub checks them on its own page).

## 0.4.0

- Released with the kit; no changes in this package.

## 0.3.0

- Added: `outcome(output, { card })`: a read can give the person a card (a status table, a trace) beside the data the model reads.

## 0.2.1

- Released with the kit; no changes in this package.

## 0.2.0

- Added: a tool's `effects`, run after a write that read back as done (or had no read-back). They never change the step's result; failures go to the source's `onEffectError`.

## 0.1.0

- Implemented: the server, serving tool sources with the confirmation protocol, the client with write support, app MCP servers as tool sources on behalf of the person, tool sources from functions, receipts, the risk ↔ annotation mapping.

## 0.0.0

- Skeleton: the package's contracts (types, ports and factory signatures).
