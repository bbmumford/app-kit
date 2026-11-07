# @bbmumford/bot-core

`createBotHost`: inbound Bot Connector token verification (served by a Function App that is not behind a Static Web App proxy), normalising, a `bot.activity` event for every activity including refusals, dedupe, conversation refs, acknowledge + queue + worker, welcome once per conversation, the channel, proactive, install, SSO, notice and mail ports, and group-chat mention gating. A thin in-house Bot Connector client, no Bot Framework SDK.

Seeded from: Yard `bot.ts`; OpsDeck `platform/assist/teams.ts`, `botauth.ts`; the broadcast and shared-chat rules of the PowerShell service-desk assistant. Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
