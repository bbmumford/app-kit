# @bbmumford/chat-ui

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
