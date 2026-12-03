# @bbmumford/bot-contracts

The types every agent package shares, with no runtime dependencies:

- **Ids and people:** branded ids (`EntraObjectId`, `ConversationId`, ...), `PersonRef`, `parsePersonId` (an object id or an `8:orgid:` MRI; never a `29:` id or a UPN).
- **The turn:** a channel-neutral `TurnContext` (`ChannelRef`, `HostAbilities`, the person's assertion as a function), `InboundEvent`, `OutboundMessage`, `TurnOutput`.
- **Risk:** five classes (`read`, `internal`, `external-notify`, `external-write`, `destructive`), raise-only, unknown counts as destructive, a confirmation floor per class, default autonomy.
- **Tools:** the `ToolSource` shape every MCP server, tool pack and local action has (list, call, prepare, verify), `ToolSpec`, `Prepared`, `ToolResult`, `Caller`.
- **Plans and cards:** `Plan`, `PlanStep` (with `unverified` and its evidence), `CardModel`.
- **Definitions:** `AgentDefinition`, `SkillDefinition`, `ConnectionDefinition`, `HostProfile`, the signed `AgentBundle`, and their JSON Schemas.
- **Errors and ports:** `KitError` with one friendly-message table; proactive delivery, mail and notices.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
