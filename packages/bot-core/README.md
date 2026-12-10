# @bbmumford/bot-core

The channels. Each turns its event into the same neutral turn for the engine.

- **Teams** (`createTeamsChannel`, `createBotFrameworkVerifier`, `createConnectorClient`):
  - every request is verified, and each refusal has a named reason (`authorization_rewritten` when a proxy replaced the header);
  - duplicate activities are dropped, conversation records are kept, and an invoke is acknowledged within its 5 seconds, then queued or run;
  - each conversation is welcomed once;
  - in a group chat the agent answers only when mentioned;
  - plan cards are updated in place;
  - notes about a press in a shared chat go only to the presser's 1:1 chat;
  - proactive messages go only to people who have written first;
  - notice routes are data;
  - the Bot Connector client is thin, with no SDK.
- **Web chat** (`createWebChannel`): the host app's on-behalf-of token for the agent's chat scope is checked the one way and becomes the person's assertion. Replies stream as NDJSON (cards as the web view model), and step-up claims go back to the browser.
- **E-mail** (`createMailChannel`): answers by mail. A sender's address is not proof, so a proposed change comes back only as a link to confirm in an authenticated channel.
- **MCP** (`createMcpServeChannel`): the agent as `ask_<agent>` and `run_plan_step`, the latter behind the confirmation protocol and the client policy (`clients`): a client runs a step only as a trusted host, or after the person approved it in the app (`approvals`, `approveUrl`).
- **Schedules** (`createScheduler`): once per slot across every instance.
- **Notices** (`createNoticeService`): one card per id and version, edited or withdrawn in place; a notice can leave out route conversations (`to.exclude`), such as the chat the thing was asked in.
- **Card buttons that open a plan:** the Teams and web channels pass a `plan.quick` press (the offer id and the form's typed values only) to the agent.
- **A failing button:** the presser gets a reference in their own 1:1 chat, never the error; the error is logged with the id the activity was accepted with.

The Teams messaging endpoint must not sit behind a Static Web App proxy.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
