/**
 * @bbmumford/teams-app - a Teams app from a definition: the manifest, a lint for the traps already hit, the icon
 * checks, a content-hash version kept above the catalog's, the zip, and publishing decided by READING THE CATALOG
 * BACK (Graph can answer an error while storing the new version). Publishing is dry-run unless told otherwise, and a
 * tenant-affecting call needs its owner's word.
 */
import { createHash } from 'node:crypto';

export interface TeamsAppDefinition {
  /** Manifest id, from the app's config. */
  id: string;
  version: string;
  manifestVersion: '1.25';
  name: { short: string; full?: string };
  description: { short: string; full: string };
  developer: { name: string; websiteUrl: string; privacyUrl: string; termsOfUseUrl: string };
  accentColor: string;
  bot?: {
    botId: string; scopes: ('personal' | 'groupChat' | 'team')[]; commands?: { title: string; description: string }[]; supportsFiles?: boolean; isNotificationOnly?: boolean;
    /** Where the commands are offered (default: every scope the bot has). Each must be one of the bot's scopes. */
    commandScopes?: ('personal' | 'groupChat' | 'team')[];
  };
  composeExtensions?: unknown[];
  /** A personal tab is needed for a left-rail pin from a setup policy. */
  staticTabs?: { entityId: string; name: string; contentUrl?: string; websiteUrl?: string; scopes: ['personal'] }[];
  /** Teams SSO. */
  webApplicationInfo?: { id: string; resource: string };
  /** Resource-specific consent: re-prompts on updates and can stall them when tied to a managed identity. */
  rsc?: string[];
  /** A custom engine agent next to a bot has stopped 1:1 chats delivering; a declarative agent beside a bot makes its chat read-only. */
  copilot?: false | { declarativeAgent?: unknown; customEngineAgent?: boolean };
  validDomains: string[];
  /** The app's device permissions (default: identity and messageTeamMembers); an empty list means none (no permissions field). */
  permissions?: ('identity' | 'messageTeamMembers')[];
}

/** The permissions a package carries when its definition names none. */
export const DEFAULT_PERMISSIONS: readonly ('identity' | 'messageTeamMembers')[] = ['identity', 'messageTeamMembers'];
export const MANIFEST_SCHEMA = 'https://developer.microsoft.com/json-schemas/teams/v1.25/MicrosoftTeams.schema.json';
/**
 * Channel readiness. Since late 2026 the Teams catalogue refuses a team-scoped bot without it ("Update your manifest to
 * include supportsChannelFeatures=tier1"); the property exists from schema 1.25 and replaces supportedChannelTypes.
 * Tier 1 is for apps that don't rely on team or channel membership for delivery, tasks or permissions, a team's files,
 * data across channels, or the user type: an assistant acting as each person does none of these.
 */
export const CHANNEL_FEATURES = 'tier1';

export function buildManifest(d: TeamsAppDefinition): Record<string, unknown> {
  return {
    $schema: MANIFEST_SCHEMA, manifestVersion: d.manifestVersion, supportsChannelFeatures: CHANNEL_FEATURES, version: d.version, id: d.id,
    developer: d.developer, name: { short: d.name.short, full: d.name.full ?? d.name.short }, description: d.description,
    icons: { color: 'color.png', outline: 'outline.png' }, accentColor: d.accentColor,
    ...(d.bot ? { bots: [{ botId: d.bot.botId, scopes: d.bot.scopes, supportsFiles: !!d.bot.supportsFiles, isNotificationOnly: !!d.bot.isNotificationOnly,
      ...(d.bot.commands?.length ? { commandLists: [{ scopes: d.bot.commandScopes ?? d.bot.scopes, commands: d.bot.commands }] } : {}) }] } : {}),
    ...(d.composeExtensions?.length ? { composeExtensions: d.composeExtensions } : {}),
    ...(d.staticTabs?.length ? { staticTabs: d.staticTabs } : {}),
    ...(d.webApplicationInfo ? { webApplicationInfo: d.webApplicationInfo } : {}),
    ...(d.rsc?.length ? { authorization: { permissions: { resourceSpecific: d.rsc.map(name => ({ name, type: 'Application' })) } } } : {}),
    ...(d.copilot && d.copilot.declarativeAgent ? { copilotAgents: { declarativeAgents: [d.copilot.declarativeAgent] } } : {}),
    ...(d.copilot && d.copilot.customEngineAgent && d.bot ? { copilotAgents: { customEngineAgents: [{ type: 'bot', id: d.bot.botId }] } } : {}),
    ...((d.permissions ?? DEFAULT_PERMISSIONS).length ? { permissions: [...(d.permissions ?? DEFAULT_PERMISSIONS)] } : {}), validDomains: d.validDomains
  };
}

export function lint(d: TeamsAppDefinition): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  if (!/^\d+\.\d+\.\d+$/.test(d.version)) errors.push('version must be major.minor.patch');
  if (d.bot?.commandScopes && (!d.bot.commandScopes.length || d.bot.commandScopes.some(x => !d.bot!.scopes.includes(x)))) errors.push('bot.commandScopes must be some of the bot\'s own scopes');
  if (d.name.short.length > 30) errors.push('name.short is over 30 characters');
  if ((d.name.full ?? '').length > 100) errors.push('name.full is over 100 characters');
  if (d.description.short.length > 80) errors.push('description.short is over 80 characters');
  if (d.description.full.length > 4000) errors.push('description.full is over 4000 characters');
  if (!/^#[0-9A-Fa-f]{6}$/.test(d.accentColor)) errors.push('accentColor must be #RRGGBB');
  if (d.bot && d.copilot && d.copilot.customEngineAgent) errors.push('a custom engine agent next to the bot has stopped 1:1 chats delivering: leave it out');
  if (d.bot && d.copilot && d.copilot.declarativeAgent) errors.push('a declarative agent beside a bot makes its chat read-only: leave it out');
  if (d.rsc?.length) warnings.push('resource-specific consent re-prompts on every update and can stall updates when tied to a managed identity');
  if (d.bot && !d.staticTabs?.length) warnings.push('no personal tab: a setup policy cannot pin it to the left rail');
  for (const v of d.validDomains) if (/^\*\.?[a-z]+$/i.test(v) || v === '*') errors.push(`validDomains entry ${v} is too wide`);
  for (const u of [d.developer.websiteUrl, d.developer.privacyUrl, d.developer.termsOfUseUrl]) if (!/^https:\/\//.test(u)) errors.push(`${u} must be https`);
  return { errors, warnings };
}

/** PNG width and height from the header, or null. */
export function pngSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

export function checkIcons(color: Uint8Array, outline: Uint8Array): string[] {
  const out: string[] = [];
  const c = pngSize(color), o = pngSize(outline);
  if (!c || c.width !== 192 || c.height !== 192) out.push('color.png must be a 192 × 192 PNG');
  if (!o || o.width !== 32 || o.height !== 32) out.push('outline.png must be a 32 × 32 PNG');
  return out;
}

// ---- zip (stored, no compression: small packages, no dependency) ----

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b: Uint8Array): number { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(f.data.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(f.data.length, 20); cen.writeUInt32LE(f.data.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    parts.push(local, name, f.data); central.push(cen, name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

/** The content hash of what users would see (manifest without its version, and the icons). */
export function contentHash(d: TeamsAppDefinition, icons: { color: Uint8Array; outline: Uint8Array }): string {
  const { version: _v, ...rest } = buildManifest(d);
  return createHash('sha256').update(JSON.stringify(rest)).update(icons.color).update(icons.outline).digest('hex');
}

/** The version to publish: the catalog's with the patch bumped when the content changed; null when nothing changed. */
export function nextVersion(catalog: { version: string; contentHash?: string } | null, hash: string, base: string): string | null {
  if (!catalog) return base;
  if (catalog.contentHash === hash) return null;
  const [a, b, c] = catalog.version.split('.').map(Number) as [number, number, number];
  const [x, y, z] = base.split('.').map(Number) as [number, number, number];
  return x > a || (x === a && y > b) || (x === a && y === b && z > c) ? base : `${a}.${b}.${c + 1}`;
}

export function packageApp(d: TeamsAppDefinition, icons: { color: Uint8Array; outline: Uint8Array }): { zip: Uint8Array; sha256: string; manifest: Record<string, unknown>; errors: string[]; warnings: string[] } {
  const l = lint(d);
  const errors = [...l.errors, ...checkIcons(icons.color, icons.outline)];
  const manifest = buildManifest(d);
  const z = zip([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }, { name: 'color.png', data: icons.color }, { name: 'outline.png', data: icons.outline }]);
  return { zip: z, sha256: createHash('sha256').update(z).digest('hex'), manifest, errors, warnings: l.warnings };
}

// ---- publishing, decided by read-back ----

export type CatalogOutcome =
  | { action: 'dry_run'; would: 'create' | 'update'; version: string }
  | { action: 'created' | 'updated' | 'unchanged'; teamsAppId: string; version: string }
  | { action: 'updated_despite_error'; teamsAppId: string; version: string; httpStatus: number }
  | { action: 'pending_review'; teamsAppId: string; version: string }
  | { action: 'failed'; httpStatus: number };

/** The organisation catalog, as the publisher needs it (Graph appCatalogs). */
export interface CatalogPort {
  find(externalId: string): Promise<{ teamsAppId: string; versions: { version: string; publishingState: string }[] } | null>;
  create(zip: Uint8Array): Promise<number>;
  update(teamsAppId: string, zip: Uint8Array): Promise<number>;
}

export async function publish(zipBytes: Uint8Array, manifest: { id: string; version: string }, o: { catalog: CatalogPort; dryRun: boolean }): Promise<CatalogOutcome> {
  const before = await o.catalog.find(manifest.id);
  if (before?.versions.some(v => v.version === manifest.version)) return { action: 'unchanged', teamsAppId: before.teamsAppId, version: manifest.version };
  if (o.dryRun) return { action: 'dry_run', would: before ? 'update' : 'create', version: manifest.version };
  const status = before ? await o.catalog.update(before.teamsAppId, zipBytes) : await o.catalog.create(zipBytes);
  const after = await o.catalog.find(manifest.id);
  const stored = after?.versions.find(v => v.version === manifest.version);
  if (!after || !stored) return { action: 'failed', httpStatus: status };
  if (stored.publishingState === 'submitted') return { action: 'pending_review', teamsAppId: after.teamsAppId, version: manifest.version };
  if (status >= 400) return { action: 'updated_despite_error', teamsAppId: after.teamsAppId, version: manifest.version, httpStatus: status };
  return { action: before ? 'updated' : 'created', teamsAppId: after.teamsAppId, version: manifest.version };
}
