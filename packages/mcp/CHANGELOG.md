# @bbmumford/mcp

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
