/**
 * @bbmumford/bot-core - the channels: Teams (Bot Connector verify, normalise, dedupe, acknowledge and queue, welcome
 * once, conversation records, proactive delivery and routes, single sign-on through the Bot Framework token service),
 * web chat (streamed, delegated token, step-up), e-mail (in and out, and out through Azure Communication Services;
 * writes are confirmed elsewhere), the agent as an MCP server, schedules, and notices updated in place. Each channel
 * turns its event into the same neutral turn for the engine. A thin in-house Bot Connector client (no Bot Framework
 * SDK) sits behind its ports.
 */
export * from './teams-auth.js';
export * from './teams-connector.js';
export * from './teams.js';
export * from './teams-sso.js';
export * from './mail.js';
export * from './web.js';
export * from './other-channels.js';
export * from './notices.js';
