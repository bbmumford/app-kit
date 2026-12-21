/**
 * @bbmumford/chat-ui - one chat component for every host app (a web component, `<kit-chat>`): streamed replies, cards
 * from the agent's web view model, Confirm and Skip, typed confirmation, and step-up handed to the host. Theme tokens
 * only (CSS custom properties `--kit-*`), no framework, and nothing the agent says is ever set as markup. The reducer
 * and the stream parser are pure, so hosts and tests can drive them without a browser.
 */
export * from './reducer.js';
export { chatRequestHeaders, defineChatElement, handOverStepUp, type ChatHost } from './element.js';
