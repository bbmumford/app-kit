# @bbmumford/bot-contracts

Branded ids (`EntraObjectId`, `ConversationId`, ...), `PersonRef`, `ConversationRef`, the normalised `InboundEvent`, `TurnContext`, `KitError`, `CardModel`, plan / grant / policy types and the ports shared by `bot-core` and `assistant-engine` (proactive delivery, notices, mail). No runtime dependencies; JSON Schemas for non-TypeScript skill hosts are emitted from these types.

Seeded from: all three assistants that run on the same pattern today. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
