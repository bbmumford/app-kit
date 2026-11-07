/**
 * @bbmumford/teams-app - Teams app definition -> manifest, icons, validate, zip, publish / update, availability and
 * installs (library + CLI). Every tenant-affecting call is dry-run by default.
 */
import type { TokenProvider } from '@bbmumford/core';

export interface TeamsAppDefinition {
  /** Manifest id, from the app's config. */
  id: string;
  /** The tool computes a content hash and keeps the version above the catalog's. */
  version: string;
  /** One manifest schema for every app. */
  manifestVersion: '1.21';
  name: { short: string; full?: string };
  description: { short: string; full: string };
  developer: { name: string; websiteUrl: string; privacyUrl: string; termsOfUseUrl: string };
  icons: { color: string; outline: string };
  accentColor: string;
  bot?: { botId: string; scopes: ('personal' | 'groupChat' | 'team')[]; commands?: { title: string; description: string }[]; supportsFiles?: boolean };
  /** Message extensions. */
  composeExtensions?: unknown[];
  /** A personal tab is needed for a left-rail pin from a setup policy. */
  staticTabs?: { entityId: string; name: string; contentUrl?: string; websiteUrl?: string; scopes: ['personal'] }[];
  /** Teams SSO. */
  webApplicationInfo?: { id: string; resource: string };
  /** Linted: resource-specific consent re-prompts on updates and can stall them when tied to a managed identity. */
  rsc?: string[];
  /** Linted: a custom engine agent next to a bot has stopped 1:1 chats delivering; a declarative agent beside a bot makes its chat read-only. */
  copilot?: false | { declarativeAgent: unknown };
  validDomains: string[];
}

export type CatalogOutcome =
  | { action: 'created' | 'updated' | 'unchanged'; teamsAppId: string; version: string }
  /** Graph answered an error (e.g. 400 "Value cannot be null") but the catalog read-back shows the new version stored. */
  | { action: 'updated_despite_error'; teamsAppId: string; version: string; httpStatus: number; graphMessage: string }
  | { action: 'pending_review'; teamsAppId: string; version: string }
  | { action: 'failed'; httpStatus: number; graphMessage: string };

export interface TeamsAppTools {
  build(def: TeamsAppDefinition, outDir: string): Promise<{ zip: string; sha256: string; warnings: string[] }>;
  validate(zip: string): Promise<{ errors: string[]; warnings: string[] }>;
  /** Decides the outcome by READING THE CATALOG BACK, never from the POST status. Dry-run unless dryRun is false. */
  publish(zip: string, o: { tokens: TokenProvider; dryRun: boolean }): Promise<CatalogOutcome>;
  /** Upgrades existing installs (people, teams with consent): 8 s pacing, 429 Retry-After, read-back, one retry. */
  upgradeInstalls(o: { teamsAppId: string; dryRun: boolean }): Promise<{ target: string; from?: string; to: string; outcome: string }[]>;
  /** Availability and pinning are not fully a Graph surface: returns the exact admin steps, or runs them when allowed. */
  availabilityPlan(want: { groups: string[]; pinFor?: string[] }): Promise<{ steps: string[] }>;
}

export function createTeamsAppTools(_o: { tokens: TokenProvider }): TeamsAppTools {
  throw new Error('createTeamsAppTools is not implemented yet');
}
