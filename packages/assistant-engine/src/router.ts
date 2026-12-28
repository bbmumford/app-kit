// The tool router: the agent's tool sources, cut to what its definition turns on, as one capability port.
//
// - A source is used only while its `toolSources` entry is enabled and its audience admits the caller.
// - A tool is offered only when the entry's `allow` patterns list it (`!pattern` turns one off) and, when the agent
//   has skills, an enabled skill that admits the caller lists it too. The agent never offers a tool the definition
//   doesn't list; the owning app still decides every call.
// - Risk is the source's declaration, raised by the definition (never lowered); unknown counts as destructive; the
//   confirmation never goes below the class's floor. Autonomy comes from the rules (agent, then skill), else the default.
// - Tool ids are `<source>/<name>`; the model-facing name is the tool's own, prefixed with the source only when two
//   sources share a name.
import {
  confirmFor, defaultAutonomy, maxRisk, riskOf, TOOL_NAME, type AgentDefinition, type Audience, type Autonomy, type Caller,
  type SkillDefinition, type ToolEntry, type ToolSource, type ToolSourceRef
} from '@bbmumford/bot-contracts';
import type { CapabilityPort } from './engine.js';

const globs = new Map<string, RegExp>();
const glob = (p: string): RegExp => {
  let r = globs.get(p);
  if (!r) { r = new RegExp(`^${p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); globs.set(p, r); }
  return r;
};

/** Does a name match one of the patterns (`*` anywhere matches any run of characters; `!pattern` excludes)? */
export function allowedBy(name: string, patterns: readonly string[]): boolean {
  const hit = (p: string) => p === name || (p.includes('*') && glob(p).test(name));
  if (patterns.filter(p => p.startsWith('!')).some(p => hit(p.slice(1)))) return false;
  return patterns.filter(p => !p.startsWith('!')).some(hit);
}

/** Any match admits: `everyone`, `group:<id>`, `role:<name>`, `user:<oid>`. An empty or missing audience admits everyone the agent serves. */
export function admits(audience: Audience | undefined, c: Caller): boolean {
  if (!audience || !audience.length) return true;
  const oid = c.person ? String(c.person.oid).toLowerCase() : null;
  return audience.some(a => {
    if (a === 'everyone') return true;
    const [kind, ...rest] = a.split(':');
    const v = rest.join(':').toLowerCase();
    if (kind === 'group') return c.groups.some(g => g.toLowerCase() === v);
    if (kind === 'role') return c.roles.some(r => r.toLowerCase() === v);
    if (kind === 'user') return oid === v;
    return false;
  });
}

const matches = (id: string, name: string, p: string) => allowedBy(id, [p]) || allowedBy(name, [p]);
/**
 * A skill's patterns admit a tool when one names it, by its bare name or its whole id, and no exclusion (`!pattern`)
 * names it either way, so `!delete_ticket` and `!desk/delete_ticket` both take desk/delete_ticket out whichever form
 * the pattern that let it in used. The hub's check of what a skill names reads exclusions the same way.
 */
export const skillAdmits = (id: string, name: string, patterns: readonly string[]) =>
  patterns.some(p => !p.startsWith('!') && matches(id, name, p)) && !patterns.some(p => p.startsWith('!') && matches(id, name, p.slice(1)));

export interface ToolRouter {
  /** The tools this caller is offered, in source order. */
  entries(caller: Caller): Promise<ToolEntry[]>;
  /** A capability port over this caller's entries (for the engine). */
  port(caller: Caller): Promise<CapabilityPort & { entries: ToolEntry[] }>;
  /** The skills that admit this caller. */
  skillsFor(caller: Caller): SkillDefinition[];
}

export interface RouterOptions {
  /** The current definitions (re-read on every call, so a kill switch takes effect at once). */
  definitions: () => { agent: AgentDefinition; skills: SkillDefinition[] };
  sources: ReadonlyMap<string, ToolSource>;
}

export function createToolRouter(o: RouterOptions): ToolRouter {
  function skillsFor(caller: Caller): SkillDefinition[] {
    const d = o.definitions();
    return d.skills.filter(s => s.enabled && d.agent.skills.includes(s.key) && admits(s.audience, caller));
  }
  function autonomyFor(id: string, name: string, base: Autonomy, skills: SkillDefinition[]): Autonomy {
    const rules = [...(o.definitions().agent.autonomy ?? []), ...skills.flatMap(s => s.autonomy ?? [])];
    const rule = rules.find(r => matches(id, name, r.tool));
    return rule?.level ?? base;
  }
  async function entries(caller: Caller): Promise<ToolEntry[]> {
    const d = o.definitions();
    if (!d.agent.enabled) return [];
    const skills = skillsFor(caller);
    const skillPatterns = skills.flatMap(s => s.tools);
    const out: ToolEntry[] = [];
    for (const ref of d.agent.toolSources) {
      if (ref.enabled === false || !admits(ref.audience, caller)) continue;
      const src = o.sources.get(ref.connection);
      if (!src) continue;
      let specs;
      try { specs = await src.list(caller); } catch { continue; }
      for (const spec of specs) {
        if (!TOOL_NAME.test(spec.name) || !allowedBy(spec.name, ref.allow)) continue;
        const id = `${ref.connection}/${spec.name}`;
        if (d.agent.skills.length && !skillAdmits(id, spec.name, skillPatterns)) continue;
        let risk = riskOf(spec.risk);
        for (const [p, r] of Object.entries(ref.raise ?? {})) if (matches(id, spec.name, p)) risk = maxRisk(risk, riskOf(r));
        const confirm = risk === 'read' ? 'none' : confirmFor(risk, spec.confirm);
        const autonomy = autonomyFor(id, spec.name, defaultAutonomy(risk, confirm), skills);
        out.push({ ...spec, id, fn: spec.name, source: ref.connection, risk, confirm, autonomy });
      }
    }
    const seen = new Map<string, number>();
    for (const e of out) seen.set(e.name, (seen.get(e.name) ?? 0) + 1);
    for (const e of out) if ((seen.get(e.name) ?? 0) > 1) e.fn = `${e.source}_${e.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return out;
  }
  return {
    entries,
    skillsFor,
    async port(caller) {
      const list = await entries(caller);
      const byId = new Map(list.map(e => [e.id, e]));
      const src = (id: string) => { const e = byId.get(id); return e ? { e, s: o.sources.get(e.source)! } : null; };
      const refused = (id: string) => ({ ok: false as const, refused: { code: 'unknown' as const, reason: `Unknown tool '${id}'.` } });
      return {
        entries: list,
        info: id => { const e = byId.get(id); return e ? { id: e.id, title: e.title, risk: e.risk, confirm: e.confirm, autonomy: e.autonomy } : null; },
        async prepare(id, input, x) { const h = src(id); return h ? h.s.prepare(h.e.name, input, { caller: x.caller }) : refused(id); },
        async invoke(id, input, x) {
          const h = src(id);
          if (!h) return refused(id);
          return h.s.call(h.e.name, input, { caller: x.caller, idempotencyKey: x.idempotencyKey, ...(x.receipt ? { receipt: x.receipt } : {}), ...(x.typed !== undefined ? { typed: x.typed } : {}) });
        },
        async verify(id, input, output, x) { const h = src(id); return h?.s.verify ? h.s.verify(h.e.name, input, output, { caller: x.caller }) : null; },
        target(id, input) { const h = src(id); return h?.s.target?.(h.e.name, input) ?? null; }
      };
    }
  };
}

export type { ToolSourceRef };
