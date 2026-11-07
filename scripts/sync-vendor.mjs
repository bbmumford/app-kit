#!/usr/bin/env node
// kit sync: how apps consume the packages until the repository owner decides to publish them.
//
//   node scripts/sync-vendor.mjs --consumer <path to an app repo> --packages bot-contracts,core[,...] [--apply]
//
// For each chosen package, the built output (packages/<pkg>/dist + package.json + LICENSE) is copied into
// <consumer>/vendor/@bbmumford/<pkg>/, and <consumer>/vendor/@bbmumford/manifest.json records each file's sha256 and
// the package version. The app's own check fails when a vendored file no longer matches the manifest (drift), and
// the app depends on "file:vendor/@bbmumford/<pkg>" with the version bumped on every sync (a file: dependency whose
// version is unchanged is not refreshed by npm).
//
// Dry run is the default and the only mode implemented so far: it lists what would be copied, with hashes.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const consumer = arg('consumer');
const chosen = (arg('packages') || '').split(',').map(s => s.trim()).filter(Boolean);

if (process.argv.includes('--apply')) { console.error('kit sync: --apply is not implemented yet; run without it for the dry-run listing.'); process.exit(2); }
if (!consumer || !chosen.length) { console.error('usage: node scripts/sync-vendor.mjs --consumer <app repo> --packages <pkg>[,<pkg>...]'); process.exit(2); }

function* files(dir) {
  for (const e of readdirSync(dir)) { const p = join(dir, e); if (statSync(p).isDirectory()) yield* files(p); else yield p; }
}

let missing = 0;
for (const pkg of chosen) {
  const dir = join(root, 'packages', pkg);
  if (!existsSync(join(dir, 'package.json'))) { console.error(`unknown package: ${pkg}`); missing++; continue; }
  const version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
  const dist = join(dir, 'dist');
  if (!existsSync(dist)) { console.error(`${pkg}: not built (npm run build first)`); missing++; continue; }
  console.log(`@bbmumford/${pkg}@${version} -> ${join(consumer, 'vendor', '@bbmumford', pkg)}`);
  for (const f of [join(dir, 'package.json'), join(root, 'LICENSE'), ...files(dist)]) {
    const sha = createHash('sha256').update(readFileSync(f)).digest('hex');
    console.log(`  ${sha.slice(0, 16)}  ${relative(root, f)}`);
  }
}
console.log('kit sync: dry run - nothing was copied.');
process.exit(missing ? 1 : 0);
