# @bbmumford/bot-core

## 0.12.0

- Released with the kit; no changes in this package.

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

- `channelPosts(post, reply)` on `createTeamsChannel`: every root post, edit and delete in a channel of a team that granted the app resource-specific consent, before the mention filter, with a reply in the post's thread (a post that mentions the agent is still answered). `channelPostOf` reads one from an activity; an edit or a delete is never taken for a repeat of its post. `downloadPictures` fetches a post's PNG and JPEG pictures; `ConnectorClient.download` reads bytes with the bot's token.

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

- Released with the kit; no changes in this package.

## 0.5.0

- Added: `createMcpServeChannel` takes the client policy (`clients`) and, for clients that confirm in the app, `approvals`, `approveUrl` and `audit`. Without a trusted host or an approval store, MCP clients may ask the agent but not run a plan step.

## 0.4.0

- Added: a card button whose handler fails gives the presser a reference in their own 1:1 chat (`friendlyMessage('internal', id)`), never the error, and logs the error (`teams.action`) with the id the activity was accepted with.
- Fixed: the Teams verifier refused a service address that differed only by a trailing slash; it also accepted a token with no `serviceurl` claim and a token whose audience was a list that named this bot among others. A trailing slash is no difference now; the other two are refused (`service_url`, `audience`).

## 0.3.0

- Added: notices leave out the route's conversations listed in `to.exclude`.
- Added: the Teams and web channels pass a `plan.quick` press (an offer id and the form's values) to the agent's `quick`.

## 0.2.1

- Released with the kit; no changes in this package.

## 0.2.0

- Added: Teams single sign-on through the Bot Framework token service (`botTokenService`; the channel's `sso` option answers `signin/tokenExchange` and `signin/verifyState`, sends the sign-in card once an hour in a 1:1 chat when no token is held, and hands tools the person's token).
- Added: `acsMail`, e-mail out through Azure Communication Services as the app's own identity (at most 50 recipients a message).

## 0.1.0

- Implemented: the Teams, web chat, e-mail, MCP and schedule channels, and notices edited in place.

## 0.0.0

- Skeleton: the package's contracts (types, ports and factory signatures).
