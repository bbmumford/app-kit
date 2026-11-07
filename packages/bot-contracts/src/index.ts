/**
 * @bbmumford/bot-contracts - zero-dependency types shared by every bot package (JSON Schemas for non-TypeScript skill
 * hosts are emitted from these later).
 *
 * Rules: no organisation names, ids, domains or resource names; no secret values cross an interface; ids are branded;
 * nothing here reads environment variables - each app maps its own settings into the kit's option objects.
 */
export * from './ids.js';
export * from './conversation.js';
export * from './errors.js';
export * from './policy.js';
export * from './plans.js';
export * from './cards.js';
export * from './ports.js';
