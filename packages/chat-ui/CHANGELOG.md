# @bbmumford/chat-ui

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

- Released with the kit; no changes in this package.

## 0.9.1

- Fields: the message box and the typed-confirmation field take the host's `--kit-field` colours, its border and radius, at 16px or more (no zoom on iOS); the typed field is full width. Keyboard focus shows a ring (`--kit-focus`). Buttons and fields reach the host's `--kit-target` size (set it to 44px on touch screens). The message box grows with its text to about six lines, then scrolls.

## 0.9.0

- `ChatHost.stepUp(claims, reason)`: a step-up challenge goes to the host's own sign-in; when it resolves true the chat sends the last message or press again (`handOverStepUp`). Without it, the chat shows the reason and the host calls `stepUpDone()`, as before.

## 0.8.1

- After a step-up, the last message or press is sent again with the new claims (it sent an empty body, which the agent's chat API refuses); a failed repeat says so.

## 0.8.0

- `ChatHost.headers(token)`: a host behind a gateway that rewrites Authorization (Azure Static Web Apps does) sends the token in a header of its own; without it the token goes as `authorization: Bearer <token>`, as before. `chatRequestHeaders` builds a call's headers; the content type is always JSON.

## 0.7.0

- Released with the kit; no changes in this package.

## 0.6.0

- Released with the kit; no changes in this package.

## 0.5.1

- Released with the kit; no changes in this package.

## 0.5.0

- Released with the kit; no changes in this package.

## 0.4.0

- Released with the kit; no changes in this package.

## 0.3.0

- Released with the kit; no changes in this package.

## 0.2.1

- Released with the kit; no changes in this package.

## 0.2.0

- Released with the kit; no changes in this package.

## 0.1.0

- First release: `<kit-chat>`, its reducer and the NDJSON stream parser.
