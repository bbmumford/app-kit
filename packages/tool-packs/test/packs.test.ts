import { describe, expect, it } from 'vitest';
import { createHttpClient, memoryClaimStore, type FetchLike } from '@bbmumford/core';
import { createReceipts, createToolSource } from '@bbmumford/mcp';
import { caller, toolSourceContract } from '@bbmumford/bot-testing';
import { automationTools, azureMonitorAlertTools, compileQuery, graphReadTools, logAnalyticsTools, missingRights, queryLiteral, type NamedQuery } from '../src/index.js';

const SUB = ['00000000', '0000', '4000', '8000', '000000000aaa'].join('-');
const ALERT = `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/${['00000000', '0000', '4000', '8000', '000000000bbb'].join('-')}`;
const receipts = createReceipts({ key: async () => new Uint8Array(32).fill(5), claims: memoryClaimStore() });

function fake() {
  const calls: { method: string; url: string; body?: string; auth?: string }[] = [];
  let alertState = 'New';
  const fetch: FetchLike = async (url, init) => {
    calls.push({ method: init.method, url, ...(init.body ? { body: init.body } : {}), ...(init.headers.authorization ? { auth: init.headers.authorization } : {}) });
    let body: unknown = {};
    if (url.includes('/changestate')) alertState = new URL(url).searchParams.get('newState')!;
    else if (url.includes('AlertsManagement/alerts')) body = { name: 'Disk full', properties: { essentials: { alertState, monitorCondition: 'Fired', severity: 'Sev2' } } };
    else if (url.includes('/query')) body = { tables: [{ columns: [{ name: 'Computer' }, { name: 'n' }], rows: [['web-1', 3], ['web-2', 1]] }] };
    else if (url.includes('/jobs/') && init.method === 'GET') body = { properties: { status: 'Running', runbook: { name: 'Restart-Service' } } };
    const text = JSON.stringify(body);
    return { status: 200, headers: { get: (n: string) => (n === 'content-type' ? 'application/json' : null) }, text: async () => text };
  };
  return { http: createHttpClient({ allowHosts: ['management.azure.com', 'api.loganalytics.io', 'graph.microsoft.com'], fetch }), calls, state: () => alertState };
}
const tokenFor = async (c: { person: unknown }, scope: string) => `${c.person ? 'person' : 'agent'}:${scope}`;

describe('alert state', () => {
  it('changes an alert\'s state after the confirmation and reads it back; refuses alerts outside its scopes', async () => {
    const f = fake();
    const src = createToolSource({ key: 'azure', kind: 'tool-pack', receipts, tools: azureMonitorAlertTools({ http: f.http, tokenFor, scopes: [`/subscriptions/${SUB}`] }) });
    const who = caller();
    const p = await src.prepare('change_alert_state', { alertId: ALERT, state: 'Acknowledged' }, { caller: who }) as { receipt: string; card: { summary: string } };
    expect(p.card.summary).toBe('Acknowledged alert Disk full');
    const r = await src.call('change_alert_state', { alertId: ALERT, state: 'Acknowledged' }, { caller: who, receipt: p.receipt });
    expect(r).toMatchObject({ ok: true, acted: true });
    expect(await src.verify!('change_alert_state', { alertId: ALERT, state: 'Acknowledged' }, r.output, { caller: who })).toEqual({ ok: true, evidence: "the alert's state is Acknowledged" });
    expect(f.calls.find(c => c.url.includes('changestate'))?.auth).toBe('Bearer person:https://management.azure.com/.default');
    const other = ALERT.replace(SUB, ['00000000', '0000', '4000', '8000', '000000000ccc'].join('-'));
    expect(await src.call('get_alert_state', { alertId: other }, { caller: who })).toMatchObject({ ok: false, refused: { reason: expect.stringMatching(/outside the scopes/) } });
  });
  toolSourceContract({ describe, it, expect: expect as never }, () => createToolSource({ key: 'azure', receipts, tools: azureMonitorAlertTools({ http: fake().http, tokenFor, scopes: [`/subscriptions/${SUB}`] }) }),
    { write: 'change_alert_state', input: { alertId: ALERT, state: 'Closed' } });
});

describe('runbooks', () => {
  it('only listed runbooks exist; a start names who asked and returns a handle', async () => {
    const f = fake();
    const tools = automationTools({ http: f.http, tokenFor, accounts: { ops: { id: `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Automation/automationAccounts/aa-ops`, runbooks: {
      restart: { runbook: 'Restart-Service', title: 'Restart a service', description: 'Restart a listed service.', risk: 'external-write', summary: 'Restart {{Service}}',
        input: { type: 'object', additionalProperties: false, required: ['Service'], properties: { Service: { enum: ['print', 'web'] } } } } } } } });
    expect(tools.map(t => t.spec.name)).toEqual(['runbook_restart', 'get_runbook_job']);
    const src = createToolSource({ key: 'ops', receipts, tools });
    expect(await src.prepare('runbook_restart', { Service: 'database' }, { caller: caller() })).toMatchObject({ ok: false, refused: { code: 'invalid' } });
    const p = await src.prepare('runbook_restart', { Service: 'print' }, { caller: caller() }) as { receipt: string; card: { summary: string } };
    expect(p.card.summary).toBe('Restart print');
    const r = await src.call('runbook_restart', { Service: 'print' }, { caller: caller(), receipt: p.receipt });
    expect(r).toMatchObject({ ok: true, handle: expect.stringMatching(/^ops:/) });
    const put = f.calls.find(c => c.method === 'PUT')!;
    expect(JSON.parse(put.body!).properties).toMatchObject({ runbook: { name: 'Restart-Service' }, parameters: { Service: 'print', RequestedBy: 'Pat Example' } });
  });
});

describe('named queries', () => {
  const q: NamedQuery = { title: 'Errors by computer', description: 'Error counts.', query: 'Event | where Computer startswith {{prefix}} and TimeGenerated > ago({{window}}) | take {{top}}',
    params: { prefix: { type: 'string', required: true }, window: { type: 'timespan', default: '1h' }, top: { type: 'integer', minimum: 1, maximum: 100, default: 10 } } };
  it('compiles typed, escaped literals; the model never writes the query', async () => {
    expect(compileQuery(q, { prefix: "web' | delete" })).toBe("Event | where Computer startswith 'web\\' | delete' and TimeGenerated > ago(1h) | take 10");
    expect(() => queryLiteral({ type: 'timespan' }, '1h; drop')).toThrow();
    expect(() => queryLiteral({ type: 'integer' }, '5 or 1')).toThrow();
    const f = fake();
    const src = createToolSource({ key: 'logs', receipts, tools: logAnalyticsTools({ http: f.http, tokenFor, workspaceId: 'ws', queries: { errors: q } }) });
    expect((await src.list(caller())).map(t => [t.name, t.risk])).toEqual([['query_errors', 'read']]);
    expect(await src.call('query_errors', { prefix: 'web' }, { caller: caller() })).toMatchObject({ ok: true, output: { rows: [{ Computer: 'web-1', n: 3 }, { Computer: 'web-2', n: 1 }] } });
    expect(await src.call('query_errors', { prefix: 'web', query: 'anything' }, { caller: caller() })).toMatchObject({ ok: false, refused: { code: 'invalid' } });
  });
});

describe('rights', () => {
  it('lists the rights a set of tools needs that the grant set lacks', () => {
    const specs = [...graphReadTools({ http: fake().http, tokenFor }), ...azureMonitorAlertTools({ http: fake().http, tokenFor, scopes: [] })].map(t => t.spec);
    expect(missingRights(specs, ['User.Read.All', 'GroupMember.Read.All', 'Microsoft.AlertsManagement/alerts/read']).map(m => m.right))
      .toEqual(['DeviceManagementManagedDevices.Read.All', 'Microsoft.AlertsManagement/alerts/changestate/action']);
  });
});
