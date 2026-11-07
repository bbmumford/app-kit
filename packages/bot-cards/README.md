# @bbmumford/bot-cards

Renders `CardModel` values as Adaptive Card 1.5 JSON: plan cards with per-step Confirm, approval, notice, alert, sign-in and error cards. Switches between `Action.Execute` and `Action.Submit`, keeps only ids in card data, guards the size at runtime and takes a theme (product name, icon, semantic accent) instead of brand colours.

Seeded from: OpsDeck `cards.ts` (plan, approval, post); Yard `cards.ts` (confirm, outcome, sign-in). Status: contracts only (types, ports and factory signatures); the implementation is extracted with its tests.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
