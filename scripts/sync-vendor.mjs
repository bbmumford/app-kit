#!/usr/bin/env node
// kit sync: how apps consume the packages until the repository owner decides to publish them.
//
//   node scripts/sync-vendor.mjs --consumer <app repo> --packages bot-contracts,core[,...] [--apply]
//   node scripts/sync-vendor.mjs --consumer <app repo> --check
//
// For each chosen package, the built output (packages/<pkg>/dist, without source maps or the comments that point at
// them, + package.json + LICENSE) is copied into <consumer>/vendor/@bbmumford/<pkg>/. Each vendored package.json points
// its @bbmumford dependencies at the sibling vendored folders (file:../<pkg>), so npm never looks for them in a registry.
// <consumer>/vendor/@bbmumford/manifest.json records each file's sha256 and the package version; --check (the app's own
// check runs it) fails when a vendored file no longer matches the manifest. The app depends on
// "file:vendor/@bbmumford/<pkg>" and bumps the version on every sync (npm doesn't refresh a file: dependency whose
// version is unchanged).
//
// Dry run is the default: it lists what would be copied, with hashes.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const consumer = arg('consumer');
const chosen = (arg('packages') || '').split(',').map(s => s.trim()).filter(Boolean);
const apply = process.argv.includes('--apply');
const check = process.argv.includes('--check');

if (!consumer || (!chosen.length && !check)) { console.error('usage: node scripts/sync-vendor.mjs --consumer <app repo> (--packages <pkg>[,<pkg>...] [--apply] | --check)'); process.exit(2); }

const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
function* files(dir) { for (const e of readdirSync(dir)) { const p = join(dir, e); if (statSync(p).isDirectory()) yield* files(p); else yield p; } }
const vendorRoot = join(resolve(consumer), 'vendor', '@bbmumford');
const manifestPath = join(vendorRoot, 'manifest.json');

if (check) {
  if (!existsSync(manifestPath)) { console.error('kit sync: no vendor manifest'); process.exit(1); }
  const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let drift = 0;
  for (const [pkg, entry] of Object.entries(m.packages)) {
    for (const [file, hash] of Object.entries(entry.files)) {
      const p = join(vendorRoot, pkg, file);
      if (!existsSync(p) || sha(p) !== hash) { console.error(`drift: ${pkg}/${file}`); drift++; }
    }
  }
  console.log(`kit sync: ${Object.keys(m.packages).length} package(s), ${drift} drifted file(s)`);
  process.exit(drift ? 1 : 0);
}

const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { packages: {} };
let missing = 0;
for (const pkg of chosen) {
  const dir = join(root, 'packages', pkg);
  if (!existsSync(join(dir, 'package.json'))) { console.error(`unknown package: ${pkg}`); missing++; continue; }
  const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const dist = join(dir, 'dist');
  if (!existsSync(dist)) { console.error(`${pkg}: not built (npm run build first)`); missing++; continue; }
  const out = join(vendorRoot, pkg);
  console.log(`@bbmumford/${pkg}@${pj.version} -> ${out}`);
  const sources = [...files(dist)].filter(f => !f.endsWith('.tsbuildinfo') && !f.endsWith('.map'));   // maps point at sources a consumer doesn't have
  if (!apply) { for (const f of sources) console.log(`  ${sha(f).slice(0, 16)}  ${relative(root, f)}`); continue; }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of sources) {
    const to = join(out, 'dist', relative(dist, f));
    mkdirSync(dirname(to), { recursive: true });
    if (/\.(js|d\.ts)$/.test(f)) writeFileSync(to, readFileSync(f, 'utf8').replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n'));   // no map shipped
    else cpSync(f, to);
  }
  cpSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
  const deps = Object.fromEntries(Object.entries(pj.dependencies ?? {}).map(([n, v]) => [n, n.startsWith('@bbmumford/') ? `file:../${n.slice('@bbmumford/'.length)}` : v]));
  writeFileSync(join(out, 'package.json'), `${JSON.stringify({ ...pj, dependencies: deps, scripts: undefined }, null, 2)}\n`);
  const entry = { version: pj.version, files: {} };
  for (const f of files(out)) entry.files[relative(out, f).replace(/\\/g, '/')] = sha(f);
  manifest.packages[pkg] = entry;
}
if (apply && !missing) {
  mkdirSync(vendorRoot, { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify({ synced: new Date().toISOString(), packages: Object.fromEntries(Object.entries(manifest.packages).sort()) }, null, 2)}\n`);
  console.log('kit sync: copied, manifest written.');
} else if (!apply) console.log('kit sync: dry run - nothing was copied.');
process.exit(missing ? 1 : 0);
