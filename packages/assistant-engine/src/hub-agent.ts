// The agent's words and skills from Service Hub, as a signed bundle. Optional: without hub-bundle.json in the config
// directory, the image's files are all there is.
//
// - What the hub owns: who the agent is (title, persona, rules, welcome), the words of its skills and which of the
//   app's own tools each skill uses, and whether the agent is on. A hub skill replaces the image's skill of the same key, and
//   one published switched off turns it off.
// - What stays the app's own: what it may reach and how (tool sources, audience, channels, model, budgets, autonomy).
//   A skill's tools are used only within the app's tool sources, so the hub can narrow what the agent does, never widen
//   it.
// - The kit's loader checks every bundle against the hub's key and keeps the last good one. Until one arrives the image
//   runs. When the hub ends the agent for this app, or switches it off, the agent stops answering. So it does when the
//   hub hasn't vouched for the bundle in `maxAgeHours` (24 by default), whatever the reason (a 401 from a hub that no
//   longer trusts this app included), until the hub vouches again; that is logged once (`bundle.stale`).
// - Each instance loads on its own timer (the kept bundle is shared, so a second instance only reads it).
import { HUB_BUNDLE_MAX_AGE_MS, hubAgentStopped, hubBundleLoader, type FetchLike, type HubBundleKey, type HubBundleState, type KeyValueStore, type Telemetry, type TokenProvider } from '@bbmumford/core';
import type { AgentBundle, SkillDefinition } from '@bbmumford/bot-contracts';
import { fillTerms } from './prompt.js';

export interface HubBundleSettings {
  /** The hub's https origin, and its install id (its public address). */
  hub: string; install: string;
  /** The agent's key in the hub, and this app's client principal there (app:<object id>). */
  agent: string; client: string;
  /** The hub's app id URI with /.default: this app's own token for the hub. */
  scope: string;
  /** The hub's public signing key(s), copied from the hub at install. */
  anchor: HubBundleKey[];
  /** How often to ask (minutes, 1-60; default 5). */
  everyMinutes?: number;
  /** How long it runs on a bundle the hub hasn't vouched for (hours, 1-168; default 24). */
  maxAgeHours?: number;
}

const KEY = /^[a-z][a-z0-9-]{1,63}$/;
/** What is wrong with a hub-bundle.json, in words; empty when it is good. */
export function hubBundleProblems(v: unknown): string[] {
  const s = v as Partial<HubBundleSettings> | null, p: string[] = [];
  if (!s || typeof s !== 'object') return ['it must be an object'];
  for (const k of ['hub', 'install'] as const) if (typeof s[k] !== 'string' || !/^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(s[k]!)) p.push(`${k} must be an https origin`);
  if (typeof s.agent !== 'string' || !KEY.test(s.agent)) p.push('agent must be the agent\'s key in the hub');
  if (typeof s.client !== 'string' || !/^app:[0-9a-f-]{36}$/i.test(s.client)) p.push('client must be app:<object id>');
  if (typeof s.scope !== 'string' || !/^api:\/\/\S+\/\.default$/.test(s.scope)) p.push('scope must be api://<hub app>/.default');
  if (!Array.isArray(s.anchor) || !s.anchor.length || !s.anchor.every(k => k && typeof k === 'object' && k.kty === 'EC' && k.crv === 'P-256' && typeof k.x === 'string' && typeof k.y === 'string' && typeof k.kid === 'string')) p.push('anchor must hold the hub\'s P-256 public key(s)');
  if (s.everyMinutes !== undefined && !(Number.isInteger(s.everyMinutes) && s.everyMinutes >= 1 && s.everyMinutes <= 60)) p.push('everyMinutes must be 1 to 60');
  if (s.maxAgeHours !== undefined && !(Number.isInteger(s.maxAgeHours) && s.maxAgeHours >= 1 && s.maxAgeHours <= 168)) p.push('maxAgeHours must be 1 to 168');
  return p;
}

interface HubAgentBody { persona?: string; rules?: string[]; welcome?: string; skills?: string[]; enabled?: boolean }

/** The longest welcome an agent definition holds (the bundle contract's limit). */
export const HUB_WELCOME_MAX = 2000;
/** The hub's welcome for the agent: a string to use ("" = none), or null when the image's stays (absent, or too long). */
function hubWelcome(body: HubAgentBody): string | null {
  return typeof body.welcome === 'string' && body.welcome.length <= HUB_WELCOME_MAX ? body.welcome : null;
}
/** The welcome a new conversation hears: the definition's, its terms filled in; none when it has none. */
export function welcomeOf(bundle: AgentBundle): string | null {
  const w = bundle.agentDefinition.welcome;
  return w && w.trim() ? fillTerms(w, bundle.agentDefinition.terms) : null;
}
interface HubSkillBody { purpose?: string; instructions?: string; asks?: string[]; tools?: string[]; enabled?: boolean }

/**
 * The skill key an agent's skill reference names: the hub writes "agent-skill:<key>", with an optional "@<version>",
 * and a bare "<key>[@<version>]" is read the same way. Any other reference (a hub code skill, "ai-skill:…") names no
 * skill the app runs, so it gives null.
 */
export function hubSkillKey(ref: string): string | null {
  return /^(?:agent-skill:)?([a-z][a-z0-9-]{1,63})(?:@[0-9]+)?$/.exec(ref)?.[1] ?? null;
}

/** The image's bundle with what the hub owns laid over it (see the top of this file). */
export function overlay(local: AgentBundle, state: HubBundleState | null, clock: { nowMs?: number; maxAgeMs?: number } = {}): AgentBundle {
  if (!state) return local;
  const off = (b: AgentBundle): AgentBundle => ({ ...b, agentDefinition: { ...b.agentDefinition, enabled: false } });
  if (hubAgentStopped(state, clock)) return off(local);
  const p = state.payload;
  const agent = p.definitions.find(d => d.kind === 'agent' && d.key === p.agent);
  const body = (agent?.body ?? {}) as HubAgentBody;
  if (typeof body.persona !== 'string' || !body.persona.trim()) return off(local);
  const hubSkills: SkillDefinition[] = (body.skills ?? []).flatMap(ref => {
    const key = typeof ref === 'string' ? hubSkillKey(ref) : null;
    if (!key) return [];
    const d = p.definitions.find(x => x.kind === 'agent-skill' && x.key === key);
    const s = d?.body as HubSkillBody | undefined;
    if (!d || !s || typeof s.instructions !== 'string') return [];
    return [{
      key, title: d.title ?? key,
      ...(s.purpose ? { purpose: s.purpose } : {}),
      instructions: s.purpose ? `${s.purpose}\n\n${s.instructions}` : s.instructions,
      ...(s.asks?.length ? { examples: s.asks } : {}),
      tools: s.tools ?? [],
      enabled: s.enabled !== false
    }];
  });
  const named = new Set(hubSkills.map(s => s.key));
  const skills = [...local.skills.filter(s => !named.has(s.key)), ...hubSkills];
  const a = local.agentDefinition;
  return {
    ...local,
    version: p.version, issuedAt: new Date(p.iat * 1000).toISOString(),
    agentDefinition: {
      ...a,
      ...(agent?.title ? { title: agent.title } : {}),
      persona: body.persona, rules: body.rules ?? [],
      ...(hubWelcome(body) !== null ? { welcome: hubWelcome(body) || null } : {}),
      skills: [...a.skills.filter(k => !named.has(k)), ...hubSkills.map(s => s.key)],
      enabled: a.enabled && body.enabled !== false
    },
    skills
  };
}

/** The agent's definitions for an app's agent, from the hub when the app's hub-bundle settings say so. */
export function hubDefinitions(o: {
  settings: HubBundleSettings; local: AgentBundle; tokens: TokenProvider; fetch: FetchLike;
  store: KeyValueStore<HubBundleState>; telemetry: Telemetry; now?: () => number;
}) {
  const now = o.now ?? Date.now;
  const loader = hubBundleLoader({
    hub: o.settings.hub, agent: o.settings.agent, install: o.settings.install, client: o.settings.client,
    anchor: o.settings.anchor, tokens: o.tokens, scope: o.settings.scope, fetch: o.fetch, store: o.store, nowMs: now
  });
  const maxAgeMs = o.settings.maxAgeHours ? o.settings.maxAgeHours * 3_600_000 : HUB_BUNDLE_MAX_AGE_MS;
  let state: HubBundleState | null = null, loadedAt = '', last = '', staleSaid = false;
  const refresh = async (): Promise<void> => {
    const r = await loader.load();
    // Another instance may have stored a newer one meanwhile: the kept bundle is the one to run.
    state = (await loader.current()) ?? r.state;
    if (r.status === 'updated') loadedAt = new Date(now()).toISOString();
    const said = `${r.status}:${state?.version ?? 0}:${r.status === 'kept' ? r.reason : ''}`;
    if (said !== last) {
      last = said;
      o.telemetry.event('bundle.load', { status: r.status, version: String(state?.version ?? 0), runs: String(!hubAgentStopped(state, { nowMs: now(), maxAgeMs })), ...(r.status === 'kept' ? { reason: r.reason } : {}) });
      // A welcome longer than a definition holds is left out (the image's stays): said once per bundle.
      const w = (state?.payload.definitions.find(d => d.kind === 'agent' && d.key === state?.payload.agent)?.body as HubAgentBody | undefined)?.welcome;
      if (typeof w === 'string' && w.length > HUB_WELCOME_MAX) o.telemetry.event('bundle.welcome', { version: String(state?.version ?? 0), length: String(w.length), max: String(HUB_WELCOME_MAX) });
    }
  };
  return {
    current: () => {
      const stopped = state ? hubAgentStopped(state, { nowMs: now(), maxAgeMs }) : null;
      // Said once each time it goes stale: the agent takes no new work until the hub vouches again.
      if (stopped === 'stale' && !staleSaid) { staleSaid = true; o.telemetry.event('bundle.stale', { version: String(state?.version ?? 0), maxAgeHours: String(maxAgeMs / 3_600_000) }); }
      if (stopped !== 'stale') staleSaid = false;
      return { bundle: overlay(o.local, state, { nowMs: now(), maxAgeMs }), source: (state ? 'hub' : 'image') as 'hub' | 'image', loadedAt };
    },
    refresh,
    /** Read what is kept, load once, then load on the timer. Returns the stop. */
    async start(): Promise<() => void> {
      state = await loader.current();
      await refresh().catch(e => o.telemetry.exception(e, { where: 'bundle.load' }));
      const t = setInterval(() => { refresh().catch(e => o.telemetry.exception(e, { where: 'bundle.load' })); }, (o.settings.everyMinutes ?? 5) * 60_000);
      t.unref?.();
      return () => clearInterval(t);
    }
  };
}
