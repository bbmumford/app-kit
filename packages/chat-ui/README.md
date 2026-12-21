# @bbmumford/chat-ui

One chat component for every host app: `<kit-chat>`, a web component with no framework.

- It posts to the agent's chat API (through the host app's own route, which swaps the person's token on behalf of them) and streams the reply.
- It draws cards from the agent's web view model and sends Confirm, Skip and typed confirmation back.
- It hands a step-up challenge to the host (`stepUp(claims, reason)`: the host signs the person in again and resolves true), then repeats the last action; without the hook the host calls `stepUpDone()`.
- The token goes as `authorization: Bearer <token>`, or in the host's own headers (`headers(token)`) when a gateway in front of the host rewrites Authorization.
- Nothing the agent says is set as markup.
- Colours, spacing and fonts come only from the host's theme tokens (`--kit-*` custom properties), so the component has no host branches.

The state reducer and the stream parser are pure, so hosts and tests drive them without a browser.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
