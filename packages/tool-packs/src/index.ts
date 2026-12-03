/**
 * @bbmumford/tool-packs - neutral tools for platforms that have no MCP server of their own: Azure Monitor alert state,
 * Automation runbook jobs, Log Analytics and Resource Graph through NAMED query templates only (the model picks a
 * template and typed parameters; it never writes a query), and Microsoft Graph reads. Each tool declares its risk,
 * schema and the rights it needs; an agent turns tools on as data (its tool-source allow-list). Every pack takes
 * `tokenFor(caller, scope)`, so the app decides whose rights a call uses: the person's (on-behalf-of) or the agent's
 * own fixed grant set. Packs return tools; `createToolSource` from @bbmumford/mcp makes them a tool source.
 */
import { randomUUID } from 'node:crypto';
import type { Caller, JsonSchema, Risk, ToolSpec } from '@bbmumford/bot-contracts';
import type { HttpClient } from '@bbmumford/core';
import { outcome, ToolFailure, ToolRefusal, type LocalTool } from '@bbmumford/mcp';

export type TokenFor = (caller: Caller, scope: string) => Promise<string>;
export const ARM_SCOPE = 'https://management.azure.com/.default';
export const LOG_ANALYTICS_SCOPE = 'https://api.loganalytics.io/.default';
export const GRAPH_SCOPE = 'https://graph.microsoft.com/.default';
const ARM = 'https://management.azure.com';

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) });
const auth = async (tokenFor: TokenFor, c: Caller, scope: string) => ({ authorization: `Bearer ${await tokenFor(c, scope)}` });
const fnName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);

/** The rights the tools need that the grant set doesn't hold (checked when an agent starts). */
export function missingRights(specs: readonly ToolSpec[], granted: readonly string[]): { tool: string; right: string }[] {
  const have = new Set(granted.map(g => g.toLowerCase()));
  return specs.flatMap(s => (s.needs ?? []).filter(n => !have.has(n.toLowerCase())).map(right => ({ tool: s.name, right })));
}

// ---- Azure Monitor alert state ----

const ALERT_ID = '^/subscriptions/[0-9a-fA-F-]{36}/(resourceGroups/[^/]+/)?providers/Microsoft\\.AlertsManagement/alerts/[0-9a-fA-F-]{36}$';
export interface AlertPackOptions { http: HttpClient; tokenFor: TokenFor; apiVersion?: string; /** Alert ids must start with one of these scopes (subscription or resource group ids). */ scopes: string[] }

export function azureMonitorAlertTools(o: AlertPackOptions): LocalTool[] {
  const v = o.apiVersion ?? '2019-05-05-preview';
  const inScope = (id: string) => { if (!o.scopes.some(s => id.toLowerCase().startsWith(s.toLowerCase()))) throw new ToolRefusal('That alert is outside the scopes this agent works in.'); };
  const get = async (c: Caller, id: string) => {
    const r = await o.http.request<{ properties?: { essentials?: Record<string, unknown> }; name?: string }>({ method: 'GET', url: `${ARM}${id}?api-version=${v}`, headers: await auth(o.tokenFor, c, ARM_SCOPE) });
    const e = r.properties?.essentials ?? {};
    return { name: r.name ?? null, state: String(e.alertState ?? ''), condition: String(e.monitorCondition ?? ''), severity: String(e.severity ?? ''), target: String(e.targetResource ?? ''),
      lastModifiedBy: String(e.lastModifiedUserName ?? ''), lastModified: String(e.lastModifiedDateTime ?? '') };
  };
  const STATES = ['New', 'Acknowledged', 'Closed'];
  return [
    { spec: { name: 'get_alert_state', title: 'Get an alert\'s state', description: 'The state, condition and severity of one Azure Monitor alert.', risk: 'read', confirm: 'none',
        input: obj({ alertId: { type: 'string', pattern: ALERT_ID } }, ['alertId']), needs: ['Microsoft.AlertsManagement/alerts/read'] },
      async run(i: { alertId: string }, x) { inScope(i.alertId); return get(x.caller, i.alertId); } },
    { spec: { name: 'change_alert_state', title: 'Change an alert\'s state', description: 'Acknowledge, close or reopen one Azure Monitor alert, with a comment naming the person.', risk: 'external-write', confirm: 'confirm',
        input: obj({ alertId: { type: 'string', pattern: ALERT_ID }, state: { enum: STATES }, comment: { type: 'string', maxLength: 500 } }, ['alertId', 'state']),
        needs: ['Microsoft.AlertsManagement/alerts/changestate/action'] },
      async describe(i: { alertId: string; state: string }, c) { const a = await get(c, i.alertId); return { summary: `${i.state} alert ${a.name ?? ''}`.trim(), lines: [`Now: ${a.state} (${a.condition}, severity ${a.severity})`] }; },
      async precheck(i: { alertId: string }) { inScope(i.alertId); return null; },
      async run(i: { alertId: string; state: string; comment?: string }, x) {
        const before = await get(x.caller, i.alertId);
        if (before.state === i.state) return outcome({ state: before.state }, { acted: false });
        await o.http.request({ method: 'POST', url: `${ARM}${i.alertId}/changestate?api-version=${v}&newState=${encodeURIComponent(i.state)}`, headers: await auth(o.tokenFor, x.caller, ARM_SCOPE),
          body: { comment: (i.comment ?? `Changed by ${x.caller.person?.name ?? x.caller.agent}`).slice(0, 500) } });
        return outcome({ state: i.state }, { acted: true });
      },
      async verify(i: { alertId: string; state: string }, _out, c) { const a = await get(c, i.alertId); return { ok: a.state === i.state, evidence: `the alert's state is ${a.state || 'unknown'}` }; },
      target: (i: { alertId: string }) => `alert:${i.alertId.split('/').pop()}` }
  ];
}

// ---- Automation runbooks ----

export interface RunbookDef {
  /** The runbook's name in the account. */
  runbook: string;
  title: string;
  description: string;
  /** The parameters the model may give, as a JSON Schema (values are passed as strings). */
  input: JsonSchema;
  risk: Risk;
  confirm?: 'none' | 'confirm' | 'typed';
  /** A hybrid worker group. */
  runOn?: string;
  /** Fixed parameters added to every start (who asked is always added as RequestedBy). */
  fixed?: Record<string, string>;
  /** The card's summary, from the input (`{{param}}` placeholders). */
  summary?: string;
}
export interface AutomationPackOptions { http: HttpClient; tokenFor: TokenFor; apiVersion?: string; accounts: Record<string, { id: string; runbooks: Record<string, RunbookDef> }> }

const fill = (t: string, i: Record<string, unknown>) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => String(i[k] ?? ''));

/** One tool per listed runbook (start it), and one to read a job. Only listed runbooks exist. */
export function automationTools(o: AutomationPackOptions): LocalTool[] {
  const v = o.apiVersion ?? '2023-11-01';
  const tools: LocalTool[] = [];
  const accountKeys = Object.keys(o.accounts);
  for (const [acct, a] of Object.entries(o.accounts)) {
    for (const [key, rb] of Object.entries(a.runbooks)) {
      tools.push({
        spec: { name: fnName(`runbook_${key}`), title: rb.title, description: rb.description, input: rb.input, risk: rb.risk, confirm: rb.confirm ?? 'confirm', needs: ['Microsoft.Automation/automationAccounts/jobs/write'] },
        async describe(i: Record<string, unknown>) { return { summary: rb.summary ? fill(rb.summary, i) : rb.title, lines: Object.entries(i).map(([k, val]) => `${k}: ${String(val)}`) }; },
        async run(i: Record<string, unknown>, x) {
          const job = randomUUID();
          const parameters: Record<string, string> = { ...(rb.fixed ?? {}), ...Object.fromEntries(Object.entries(i).map(([k, val]) => [k, String(val)])),
            RequestedBy: x.caller.person?.email ?? x.caller.person?.name ?? x.caller.agent };
          await o.http.request({ method: 'PUT', url: `${ARM}${a.id}/jobs/${job}?api-version=${v}`, headers: await auth(o.tokenFor, x.caller, ARM_SCOPE),
            body: { properties: { runbook: { name: rb.runbook }, parameters, ...(rb.runOn ? { runOn: rb.runOn } : {}) } } });
          return outcome({ account: acct, jobId: job, runbook: rb.runbook }, { acted: true, handle: `${acct}:${job}` });
        }
      });
    }
  }
  tools.push({
    spec: { name: 'get_runbook_job', title: 'Get a runbook job', description: 'The status and output of a runbook job this agent started.', risk: 'read', confirm: 'none',
      input: obj({ account: { enum: accountKeys }, jobId: { type: 'string', format: 'uuid' } }, ['account', 'jobId']), needs: ['Microsoft.Automation/automationAccounts/jobs/read'] },
    async run(i: { account: string; jobId: string }, x) {
      const a = o.accounts[i.account];
      if (!a) throw new ToolRefusal('Unknown account.', 'invalid');
      const h = await auth(o.tokenFor, x.caller, ARM_SCOPE);
      const j = await o.http.request<{ properties?: { status?: string; runbook?: { name?: string }; startTime?: string; endTime?: string; exception?: string } }>({ method: 'GET', url: `${ARM}${a.id}/jobs/${i.jobId}?api-version=${v}`, headers: h });
      const status = String(j.properties?.status ?? 'Unknown');
      let output: unknown = null;
      if (/^(Completed|Failed|Stopped)$/.test(status)) {
        output = await o.http.request<unknown>({ method: 'GET', url: `${ARM}${a.id}/jobs/${i.jobId}/output?api-version=${v}`, headers: { ...h, accept: 'text/plain' } }).catch(() => null);
      }
      return { status, runbook: j.properties?.runbook?.name ?? null, started: j.properties?.startTime ?? null, ended: j.properties?.endTime ?? null, output, ...(j.properties?.exception ? { error: String(j.properties.exception).slice(0, 500) } : {}) };
    }
  });
  return tools;
}

// ---- named queries (Log Analytics, Resource Graph) ----

export type ParamDef =
  | { type: 'string'; maxLength?: number; pattern?: string; description?: string }
  | { type: 'integer'; minimum?: number; maximum?: number; description?: string }
  | { type: 'enum'; values: string[]; description?: string }
  | { type: 'datetime'; description?: string }
  | { type: 'timespan'; description?: string };

export interface NamedQuery {
  title: string;
  description: string;
  /** The query text with `{{param}}` placeholders: reviewed data, never written by the model. */
  query: string;
  params: Record<string, ParamDef & { required?: boolean; default?: string | number }>;
  maxRows?: number;
  /** Log Analytics: the time range (ISO 8601 duration), default P1D. */
  timespan?: string;
}

const TIMESPAN = /^\d{1,4}(m|h|d)$/;

/** A parameter as a query literal: strings escaped into a single-quoted literal, numbers checked, times typed. */
export function queryLiteral(def: ParamDef, value: unknown): string {
  switch (def.type) {
    case 'integer': { const n = Number(value); if (!Number.isInteger(n)) throw new ToolRefusal('A whole number is needed.', 'invalid'); return String(n); }
    case 'enum': { const s = String(value); if (!def.values.includes(s)) throw new ToolRefusal(`One of: ${def.values.join(', ')}.`, 'invalid'); return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`; }
    case 'datetime': { const s = String(value); if (Number.isNaN(Date.parse(s))) throw new ToolRefusal('A date and time is needed.', 'invalid'); return `datetime(${new Date(s).toISOString()})`; }
    case 'timespan': { const s = String(value); if (!TIMESPAN.test(s)) throw new ToolRefusal('A time span such as 30m, 4h or 2d is needed.', 'invalid'); return s; }
    case 'string': default: return `'${String(value ?? '').replace(/[\r\n]/g, ' ').replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  }
}

function paramSchema(p: NamedQuery['params']): JsonSchema {
  const props: Record<string, JsonSchema> = {};
  for (const [k, d] of Object.entries(p)) {
    props[k] = d.type === 'integer' ? { type: 'integer', ...(d.minimum !== undefined ? { minimum: d.minimum } : {}), ...(d.maximum !== undefined ? { maximum: d.maximum } : {}) }
      : d.type === 'enum' ? { enum: d.values } : d.type === 'datetime' ? { type: 'string', format: 'date-time' }
      : d.type === 'timespan' ? { type: 'string', pattern: TIMESPAN.source } : { type: 'string', maxLength: d.maxLength ?? 200, ...(d.pattern ? { pattern: d.pattern } : {}) };
    if (d.description) props[k] = { ...props[k], description: d.description };
  }
  return obj(props, Object.entries(p).filter(([, d]) => d.required).map(([k]) => k));
}

/** The query with every placeholder replaced by its typed, escaped literal. */
export function compileQuery(q: NamedQuery, input: Record<string, unknown>): string {
  return q.query.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => {
    const d = q.params[k];
    if (!d) throw new ToolRefusal(`The query names an unknown parameter ${k}.`, 'invalid');
    const v = input[k] ?? d.default;
    if (v === undefined) throw new ToolRefusal(`${k} is needed.`, 'invalid');
    return queryLiteral(d, v);
  });
}

type Table = { columns?: { name: string }[]; rows?: unknown[][] };
const rowsOf = (t: Table | undefined, max: number) => (t?.rows ?? []).slice(0, max).map(r => Object.fromEntries((t?.columns ?? []).map((c, n) => [c.name, r[n]])));

/** One read tool per named Log Analytics query (`query_<name>`). */
export function logAnalyticsTools(o: { http: HttpClient; tokenFor: TokenFor; workspaceId: string; queries: Record<string, NamedQuery>; endpoint?: string }): LocalTool[] {
  return Object.entries(o.queries).map(([key, q]) => ({
    spec: { name: fnName(`query_${key}`), title: q.title, description: q.description, risk: 'read' as const, confirm: 'none' as const, input: paramSchema(q.params), needs: ['Microsoft.OperationalInsights/workspaces/query/read'] },
    async run(i: Record<string, unknown>, x: { caller: Caller }) {
      const query = compileQuery(q, i);
      const r = await o.http.request<{ tables?: Table[] }>({ method: 'POST', url: `${o.endpoint ?? 'https://api.loganalytics.io'}/v1/workspaces/${encodeURIComponent(o.workspaceId)}/query`,
        headers: await auth(o.tokenFor, x.caller, LOG_ANALYTICS_SCOPE), body: { query, timespan: q.timespan ?? 'P1D' } });
      return { rows: rowsOf(r.tables?.[0], q.maxRows ?? 50) };
    }
  }));
}

/** One read tool per named Resource Graph query (`resources_<name>`). */
export function resourceGraphTools(o: { http: HttpClient; tokenFor: TokenFor; subscriptions: string[]; queries: Record<string, NamedQuery> }): LocalTool[] {
  return Object.entries(o.queries).map(([key, q]) => ({
    spec: { name: fnName(`resources_${key}`), title: q.title, description: q.description, risk: 'read' as const, confirm: 'none' as const, input: paramSchema(q.params), needs: ['Microsoft.ResourceGraph/resources/read'] },
    async run(i: Record<string, unknown>, x: { caller: Caller }) {
      const r = await o.http.request<{ data?: unknown[] | Table }>({ method: 'POST', url: `${ARM}/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01`,
        headers: await auth(o.tokenFor, x.caller, ARM_SCOPE), body: { subscriptions: o.subscriptions, query: compileQuery(q, i), options: { resultFormat: 'objectArray', $top: q.maxRows ?? 100 } } });
      return { rows: Array.isArray(r.data) ? r.data.slice(0, q.maxRows ?? 100) : rowsOf(r.data, q.maxRows ?? 100) };
    }
  }));
}

// ---- Microsoft Graph reads ----

const PERSON_FIELDS = 'id,displayName,mail,userPrincipalName,jobTitle,department,officeLocation,mobilePhone,businessPhones,accountEnabled';

/** Directory reads (people, their manager and groups, managed devices). Run as the person: Graph applies their rights. */
export function graphReadTools(o: { http: HttpClient; tokenFor: TokenFor; endpoint?: string }): LocalTool[] {
  const g = o.endpoint ?? 'https://graph.microsoft.com/v1.0';
  const get = async <T>(c: Caller, path: string, extra: Record<string, string> = {}) => o.http.request<T>({ method: 'GET', url: `${g}${path}`, headers: { ...(await auth(o.tokenFor, c, GRAPH_SCOPE)), ...extra } });
  const id = (s: string) => encodeURIComponent(s.trim());
  return [
    { spec: { name: 'find_people', title: 'Find people', description: 'People in the directory by name or e-mail (at most 10).', risk: 'read', confirm: 'none', input: obj({ query: { type: 'string', minLength: 2, maxLength: 100 } }, ['query']), needs: ['User.Read.All'] },
      async run(i: { query: string }, x) {
        const q = i.query.replace(/"/g, '');
        const r = await get<{ value?: Record<string, unknown>[] }>(x.caller, `/users?$search=${encodeURIComponent(`"displayName:${q}" OR "mail:${q}"`)}&$select=${PERSON_FIELDS}&$top=10`, { ConsistencyLevel: 'eventual' });
        return (r.value ?? []).map(u => ({ id: u.id, name: u.displayName, email: u.mail ?? u.userPrincipalName, title: u.jobTitle, department: u.department }));
      } },
    { spec: { name: 'get_person', title: 'Get a person', description: 'One person\'s profile and manager, by object id or e-mail.', risk: 'read', confirm: 'none', input: obj({ person: { type: 'string', minLength: 3, maxLength: 200 } }, ['person']), needs: ['User.Read.All'] },
      async run(i: { person: string }, x) {
        const u = await get<Record<string, unknown>>(x.caller, `/users/${id(i.person)}?$select=${PERSON_FIELDS}`).catch(e => { throw e?.status === 404 ? new ToolRefusal('No such person.', 'invalid') : e; });
        const m = await get<Record<string, unknown>>(x.caller, `/users/${id(i.person)}/manager?$select=displayName,mail`).catch(() => null);
        return { ...u, manager: m ? { name: m.displayName, email: m.mail } : null };
      } },
    { spec: { name: 'get_person_groups', title: 'A person\'s groups', description: 'The groups a person is a direct member of (at most 100).', risk: 'read', confirm: 'none', input: obj({ person: { type: 'string', minLength: 3, maxLength: 200 } }, ['person']), needs: ['GroupMember.Read.All'] },
      async run(i: { person: string }, x) {
        const r = await get<{ value?: Record<string, unknown>[] }>(x.caller, `/users/${id(i.person)}/memberOf?$select=displayName,id&$top=100`);
        return (r.value ?? []).map(v => ({ id: v.id, name: v.displayName }));
      } },
    { spec: { name: 'find_devices', title: 'Find managed devices', description: 'Managed devices by device name prefix or by user (at most 20).', risk: 'read', confirm: 'none',
        input: obj({ name: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9._-]+$' }, user: { type: 'string', maxLength: 200 } }), needs: ['DeviceManagementManagedDevices.Read.All'] },
      async run(i: { name?: string; user?: string }, x) {
        if (!i.name && !i.user) throw new ToolRefusal('Give a device name or a person.', 'invalid');
        const filter = i.name ? `startswith(deviceName,'${i.name.replace(/'/g, "''")}')` : `userPrincipalName eq '${String(i.user).replace(/'/g, "''")}'`;
        const r = await get<{ value?: Record<string, unknown>[] }>(x.caller, `/deviceManagement/managedDevices?$filter=${encodeURIComponent(filter)}&$top=20&$select=id,deviceName,userPrincipalName,operatingSystem,osVersion,complianceState,lastSyncDateTime,model,serialNumber`);
        return r.value ?? [];
      } }
  ];
}

export { ToolFailure, ToolRefusal };
