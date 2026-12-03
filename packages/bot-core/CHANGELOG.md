# @bbmumford/bot-core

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
