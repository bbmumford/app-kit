# @bbmumford/bot-cards

One `CardModel`, drawn for each host:

- **Adaptive Card 1.5** (`renderAdaptive`, `attachment`) for Teams and Outlook: plan cards with per-step Confirm, Retry and Skip, typed confirmation, read-back evidence and unverified steps; receipts; "Open to confirm" step-up; page previews; notices; alerts; fact tables; errors; and an OAuth card for sign-in. `Action.Execute` or `Action.Submit` with the same data, ids only in card data, and a runtime size guard.
- **A web view model** (`toWebView`) for the chat component.
- **Plain text** (`toText`) for e-mail and MCP.

No brand colours: the host's semantic colours and a theme (product name, icon, accent). The plan card follows the hub assistant's.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
