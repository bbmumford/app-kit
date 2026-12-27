import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildManifest, contentHash, crc32, lint, nextVersion, packageApp, publish, type CatalogPort, type TeamsAppDefinition } from '../src/index.js';

const png = (w: number, h: number) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const def: TeamsAppDefinition = {
  id: 'app-id', version: '1.0.0', manifestVersion: '1.25', name: { short: 'Helper' }, description: { short: 'Help', full: 'Helps.' },
  developer: { name: 'Example', websiteUrl: 'https://example.test', privacyUrl: 'https://example.test/p', termsOfUseUrl: 'https://example.test/t' },
  accentColor: '#123456', bot: { botId: 'bot-id', scopes: ['personal', 'groupChat'] }, staticTabs: [{ entityId: 'about', name: 'About', websiteUrl: 'https://example.test', scopes: ['personal'] }],
  validDomains: ['example.test']
};

describe('teams app', () => {
  it('lints the traps already hit', () => {
    expect(lint(def)).toEqual({ errors: [], warnings: [] });
    expect(lint({ ...def, copilot: { customEngineAgent: true } }).errors[0]).toMatch(/stopped 1:1 chats/);
    expect(lint({ ...def, copilot: { declarativeAgent: {} } }).errors[0]).toMatch(/read-only/);
    expect(lint({ ...def, rsc: ['ChatMessage.Read.Chat'], staticTabs: [] }).warnings).toHaveLength(2);
    expect(lint({ ...def, validDomains: ['*.test'] }).errors).toHaveLength(1);
  });

  it('offers commands and asks for permissions as the definition says (none at all included), and as before when it says nothing', () => {
    const commands = [{ title: 'What can you do?', description: 'What it helps with' }];
    const plain = buildManifest({ ...def, bot: { ...def.bot!, commands } }) as { bots: { commandLists: { scopes: string[] }[] }[]; permissions: string[] };
    expect(plain.bots[0]!.commandLists[0]!.scopes).toEqual(['personal', 'groupChat']);              // every scope the bot has
    expect(plain.permissions).toEqual(['identity', 'messageTeamMembers']);
    const kept = buildManifest({ ...def, bot: { ...def.bot!, commands, commandScopes: ['personal'] }, permissions: ['identity'] }) as typeof plain;
    expect(kept.bots[0]!.commandLists[0]!.scopes).toEqual(['personal']);
    expect(kept.permissions).toEqual(['identity']);
    expect(lint({ ...def, bot: { ...def.bot!, commandScopes: ['team'] } }).errors).toEqual(['bot.commandScopes must be some of the bot\'s own scopes']);
    expect(buildManifest({ ...def, permissions: [] })).not.toHaveProperty('permissions');          // none, as a package without the field
    expect(lint({ ...def, permissions: [] }).errors).toEqual([]);
  });

  it('packages a zip whose files read back, and checks the icons', () => {
    const p = packageApp(def, { color: png(192, 192), outline: png(32, 32) });
    expect(p.errors).toEqual([]);
    const name = Buffer.from(p.zip.subarray(30, 30 + 13)).toString();
    expect(name).toBe('manifest.json');
    const size = Buffer.from(p.zip).readUInt32LE(18);
    const manifest = JSON.parse(Buffer.from(p.zip.subarray(43, 43 + size)).toString());
    expect(manifest).toMatchObject({ id: 'app-id', bots: [{ botId: 'bot-id' }] });
    // Schema 1.25 with channel readiness: the catalogue refuses a team-scoped bot without it.
    expect(manifest).toMatchObject({ manifestVersion: '1.25', supportsChannelFeatures: 'tier1' });
    expect(manifest.$schema).toMatch(/\/v1\.25\//);
    expect(manifest).not.toHaveProperty('supportedChannelTypes');
    expect(Buffer.from(p.zip).readUInt32LE(14)).toBe(crc32(Buffer.from(JSON.stringify(manifest, null, 2))));
    expect(packageApp(def, { color: png(96, 96), outline: png(32, 32) }).errors).toEqual(['color.png must be a 192 × 192 PNG']);
    void inflateRawSync;
  });

  it('keeps the version above the catalog and only when the content changed', () => {
    const h = contentHash(def, { color: png(192, 192), outline: png(32, 32) });
    expect(nextVersion(null, h, '1.0.0')).toBe('1.0.0');
    expect(nextVersion({ version: '1.4.2', contentHash: h }, h, '1.0.0')).toBeNull();
    expect(nextVersion({ version: '1.4.2', contentHash: 'old' }, h, '1.0.0')).toBe('1.4.3');
    expect(nextVersion({ version: '1.4.2', contentHash: 'old' }, h, '2.0.0')).toBe('2.0.0');
  });

  it('decides the outcome from the catalog read back, not the status (the false 400)', async () => {
    const stored: { version: string; publishingState: string }[] = [{ version: '1.0.0', publishingState: 'published' }];
    const catalog: CatalogPort = { find: async () => ({ teamsAppId: 't1', versions: stored }), create: async () => 201, update: async () => { stored.push({ version: '1.0.1', publishingState: 'published' }); return 400; } };
    expect(await publish(new Uint8Array(), { id: 'app-id', version: '1.0.1' }, { catalog, dryRun: true })).toEqual({ action: 'dry_run', would: 'update', version: '1.0.1' });
    expect(stored).toHaveLength(1);
    expect(await publish(new Uint8Array(), { id: 'app-id', version: '1.0.1' }, { catalog, dryRun: false })).toEqual({ action: 'updated_despite_error', teamsAppId: 't1', version: '1.0.1', httpStatus: 400 });
    expect(await publish(new Uint8Array(), { id: 'app-id', version: '1.0.1' }, { catalog, dryRun: false })).toMatchObject({ action: 'unchanged' });
  });
});
