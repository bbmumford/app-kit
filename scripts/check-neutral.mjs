#!/usr/bin/env node
// Neutrality check: the packages must contain no organisation names, ids, domains or resource names.
//
// It scans every package's src/ and README.md, plus the root README. Two kinds of rule:
//   * always: GUID literals and e-mail addresses (an id or a mailbox in a public package is almost always an
//     organisation's);
//   * a deny list of organisation-specific words (names, domains, resource names), one per line, case-insensitive;
//     a line wrapped in slashes (/.../) is a regular expression; '#' starts a comment. The list itself names
//     organisations, so it is NEVER committed: it is read from $KIT_NEUTRAL_DENYLIST or ./.neutral-denylist (gitignored),
//     and a hit is reported by its entry number, not its text, so the log doesn't leak the list either.
// Exits 1 on any hit.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const listPath = process.env.KIT_NEUTRAL_DENYLIST || join(root, '.neutral-denylist');

const always = [
  { name: 'GUID literal', rx: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { name: 'e-mail address', rx: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i }
];

function loadDenyList(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split(/\r?\n/).map(l => l.replace(/#.*$/, '').trim()).filter(Boolean).map((l, i) => {
    const m = /^\/(.+)\/([a-z]*)$/.exec(l);
    const rx = m ? new RegExp(m[1], m[2].includes('i') ? m[2] : `${m[2]}i`) : new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    return { name: `deny-list entry #${i + 1}`, rx };
  });
}

function* files(dir) {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === 'dist') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx|mts|js|mjs|json|md)$/.test(e)) yield p;
  }
}

const targets = [join(root, 'README.md')];
const pkgs = join(root, 'packages');
for (const pkg of existsSync(pkgs) ? readdirSync(pkgs) : []) {
  const src = join(pkgs, pkg, 'src');
  if (existsSync(src)) targets.push(...files(src));
  const readme = join(pkgs, pkg, 'README.md');
  if (existsSync(readme)) targets.push(readme);
}

const deny = loadDenyList(listPath);
const rules = [...always, ...deny];
let hits = 0;
for (const f of targets) {
  readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, n) => {
    for (const r of rules) if (r.rx.test(line)) { hits++; console.log(`${relative(root, f)}:${n + 1}: ${r.name}`); }
  });
}
console.log(`check-neutral: ${targets.length} file(s), ${deny.length ? `${deny.length} deny-list entr${deny.length === 1 ? 'y' : 'ies'}` : 'no deny list (GUID and e-mail rules only)'}, ${hits} hit(s)`);
process.exit(hits ? 1 : 0);
