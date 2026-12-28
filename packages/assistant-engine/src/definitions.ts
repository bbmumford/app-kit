// How an agent gets its definitions: it pulls ONE signed, versioned bundle from the control plane (every published
// definition it uses, resolved), checks the ES256 signature under the publisher's key epoch, refuses an older version
// or another agent's bundle, validates every definition, and keeps the last good bundle on disk. An outage never stops
// the agent: it runs on the last good bundle, or on the defaults shipped in its image. Kill switches are data:
// `enabled: false` on the agent, a skill, a tool source or a single tool takes effect on the next poll.
import {
  AGENT_DEFINITION_SCHEMA, agentRulesProblems, CONNECTION_DEFINITION_SCHEMA, HOST_PROFILE_SCHEMA, SKILL_DEFINITION_SCHEMA, type AgentBundle,
  type SignedBundle
} from '@bbmumford/bot-contracts';
import { canonicalJson, validate, verifyEs256, type Jwk, type Telemetry } from '@bbmumford/core';

export type BundleSource = 'hub' | 'disk' | 'image';
export interface LoadedDefinitions { bundle: AgentBundle; source: BundleSource; loadedAt: string }

export interface BundleStore { read(): Promise<SignedBundle | null>; write(b: SignedBundle): Promise<void> }

export interface LoaderOptions {
  agent: string;
  /** GET the bundle newer than `since`: null when nothing newer (304), or the signed bundle. Throws when unreachable. */
  fetch(since: number): Promise<SignedBundle | null>;
  /** The publisher's public key for an epoch (pinned in the agent's settings). */
  key(epoch: number): Jwk | null;
  store: BundleStore;
  /** The in-image defaults: used only when no signed bundle was ever loaded. */
  defaults: AgentBundle;
  now?: () => number;
  telemetry?: Telemetry;
}

export type BundleCheck = { ok: true } | { ok: false; reason: string };

/** Signature, agent, and every definition against its schema. */
export function checkBundle(s: SignedBundle, agent: string, key: (epoch: number) => Jwk | null): BundleCheck {
  const b = s?.bundle;
  if (!b || typeof b !== 'object') return { ok: false, reason: 'no bundle' };
  if (b.agent !== agent || b.agentDefinition?.key !== agent) return { ok: false, reason: 'another agent\'s bundle' };
  const jwk = key(b.epoch);
  if (!jwk) return { ok: false, reason: `unknown key epoch ${b.epoch}` };
  if (!verifyEs256(canonicalJson(b), s.signature, jwk)) return { ok: false, reason: 'bad signature' };
  return checkDefinitions(b);
}

/** Every definition in a bundle against its schema, and the agent's rules against their limit together (also used for
 * the in-image defaults). */
export function checkDefinitions(b: AgentBundle): BundleCheck {
  const problems: string[] = [];
  const add = (what: string, r: ReturnType<typeof validate>) => { if (!r.ok) problems.push(...r.problems.slice(0, 5).map(p => `${what}${p.path} ${p.message}`)); };
  add('agent', validate(AGENT_DEFINITION_SCHEMA, b.agentDefinition));
  for (const p of agentRulesProblems(b.agentDefinition)) problems.push(`agent${p.path} ${p.message}`);
  for (const s of b.skills ?? []) add(`skill ${s.key}`, validate(SKILL_DEFINITION_SCHEMA, s));
  for (const c of b.connections ?? []) add(`connection ${c.key}`, validate(CONNECTION_DEFINITION_SCHEMA, c));
  for (const h of b.hosts ?? []) add(`host ${h.key}`, validate(HOST_PROFILE_SCHEMA, h));
  const skills = new Set((b.skills ?? []).map(s => s.key));
  for (const k of b.agentDefinition?.skills ?? []) if (!skills.has(k)) problems.push(`agent names skill ${k}, which the bundle doesn't carry`);
  return problems.length ? { ok: false, reason: problems.slice(0, 10).join('; ') } : { ok: true };
}

export interface DefinitionLoader {
  current(): LoadedDefinitions;
  /** Load from disk (or the defaults); call once at start. */
  init(): Promise<LoadedDefinitions>;
  /** Pull once: 'updated', 'unchanged', 'refused' (kept the last good) or 'unavailable' (kept the last good). */
  refresh(): Promise<'updated' | 'unchanged' | 'refused' | 'unavailable'>;
}

export function createDefinitionLoader(o: LoaderOptions): DefinitionLoader {
  const now = o.now ?? Date.now;
  const stamp = () => new Date(now()).toISOString();
  const d = checkDefinitions(o.defaults);
  if (!d.ok) throw new Error(`The in-image definitions are invalid: ${d.reason}`);
  let cur: LoadedDefinitions = { bundle: o.defaults, source: 'image', loadedAt: stamp() };
  return {
    current: () => cur,
    async init() {
      const disk = await o.store.read().catch(() => null);
      if (disk) {
        const c = checkBundle(disk, o.agent, o.key);
        if (c.ok) cur = { bundle: disk.bundle, source: 'disk', loadedAt: stamp() };
        else o.telemetry?.event('definitions.refused', { source: 'disk', reason: c.reason });
      }
      o.telemetry?.event('definitions.loaded', { source: cur.source, version: cur.bundle.version });
      return cur;
    },
    async refresh() {
      let s: SignedBundle | null;
      try { s = await o.fetch(cur.source === 'image' ? 0 : cur.bundle.version); }
      catch { o.telemetry?.event('definitions.refused', { source: 'hub', reason: 'unavailable' }); return 'unavailable'; }
      if (!s) return 'unchanged';
      const c = checkBundle(s, o.agent, o.key);
      if (!c.ok) { o.telemetry?.event('definitions.refused', { source: 'hub', reason: c.reason }); return 'refused'; }
      if (cur.source !== 'image' && s.bundle.version <= cur.bundle.version) {
        o.telemetry?.event('definitions.refused', { source: 'hub', reason: `version ${s.bundle.version} is not newer than ${cur.bundle.version}` });
        return s.bundle.version === cur.bundle.version ? 'unchanged' : 'refused';
      }
      await o.store.write(s).catch(() => undefined);
      cur = { bundle: s.bundle, source: 'hub', loadedAt: stamp() };
      o.telemetry?.event('definitions.loaded', { source: 'hub', version: s.bundle.version });
      return 'updated';
    }
  };
}

/** A bundle store in one file (the container's disk), written whole. */
export function fileBundleStore(path: string, fs: { readFile(p: string, e: 'utf8'): Promise<string>; writeFile(p: string, d: string): Promise<void>; rename(a: string, b: string): Promise<void> }): BundleStore {
  return {
    async read() { try { return JSON.parse(await fs.readFile(path, 'utf8')) as SignedBundle; } catch { return null; } },
    async write(b) { const tmp = `${path}.tmp`; await fs.writeFile(tmp, JSON.stringify(b)); await fs.rename(tmp, path); }
  };
}
