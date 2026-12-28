import { describe, expect, it } from 'vitest';
import { schemaProblems, validate } from '@bbmumford/core';
import { regexProblem } from '@bbmumford/core';
import {
  AGENT_DEFINITION_SCHEMA, AGENT_RULE_MAX, AGENT_RULES_MAX_CHARS, agentRulesProblems, CONNECTION_DEFINITION_SCHEMA, confirmFor, defaultAutonomy,
  friendlyMessage, HOST_PROFILE_SCHEMA, kitError, maxRisk, parsePersonId, riskOf, SKILL_DEFINITION_SCHEMA, type AgentDefinition, type TenantId
} from '../src/index.js';

const T = 'tenant' as TenantId;
const OID = ['00000000', '0000', '4000', '8000', '000000000001'].join('-');

export const exampleAgent: AgentDefinition = {
  key: 'helpdesk', title: 'Helpdesk', persona: 'You are a calm, brief helpdesk assistant.', rules: ['Cite the record.'], audience: ['role:technician'],
  channels: [{ connection: 'teams-helpdesk', host: 'teams-bot', routes: { changes: ['19:example@thread.v2'] } }, { connection: 'web', host: 'hub-panel' }],
  skills: ['tickets'], toolSources: [{ connection: 'desk-mcp', allow: ['ticket_*'], raise: { ticket_delete: 'destructive' } }],
  model: { chat: 'chat-model', fallback: ['fallback-model'], dailyTokens: 1_000_000 },
  memory: { conversationDays: 7, personDays: 90, maxRows: 24, maxChars: 24_000 },
  budgets: { perPersonPerMinute: 10, maxRounds: 6, maxToolCallsPerRound: 8, turnTimeoutMs: 90_000 },
  timezone: 'UTC', locale: 'en', runtime: 'external', enabled: true
};

describe('ids', () => {
  it('takes an object id or an 8:orgid MRI; refuses 29: ids and UPNs', () => {
    expect(parsePersonId(OID, T)).toMatchObject({ ok: true, person: { oid: OID } });
    expect(parsePersonId(`8:orgid:${OID}`, T)).toMatchObject({ ok: true, person: { oid: OID } });
    expect(parsePersonId('29:abc', T)).toEqual({ ok: false, reason: 'channel_id_needs_ref' });
    expect(parsePersonId('someone@example.test', T)).toEqual({ ok: false, reason: 'upn_needs_lookup' });
    expect(parsePersonId('nope', T)).toEqual({ ok: false, reason: 'unrecognised' });
  });
});

describe('risk', () => {
  it('unknown is destructive; raises only; floors per class', () => {
    expect(riskOf('external')).toBe('destructive');
    expect(riskOf(undefined)).toBe('destructive');
    expect(maxRisk('read', 'external-write')).toBe('external-write');
    expect(maxRisk('destructive', 'read')).toBe('destructive');
    expect(confirmFor('read')).toBe('none');
    expect(confirmFor('external-notify')).toBe('confirm');
    expect(confirmFor('destructive', 'confirm')).toBe('typed');
    expect(confirmFor('internal', 'confirm')).toBe('confirm');
    expect(defaultAutonomy('read', 'none')).toBe('act');
    expect(defaultAutonomy('internal', 'none')).toBe('act');
    expect(defaultAutonomy('external-write', 'confirm')).toBe('propose');
  });
});

describe('errors', () => {
  it('friendly messages carry no detail; unexpected ones carry the reference', () => {
    expect(friendlyMessage('internal', 'cid-1')).toContain('cid-1');
    const e = kitError('upstream_unavailable', { detail: 'HTTP 503 body' });
    expect(e.message).not.toContain('503');
    expect(e.retryable).toBe(true);
  });
});

describe('definition schemas', () => {
  it('are valid schemas in the kit subset', () => {
    for (const s of [AGENT_DEFINITION_SCHEMA, SKILL_DEFINITION_SCHEMA, CONNECTION_DEFINITION_SCHEMA, HOST_PROFILE_SCHEMA]) expect(schemaProblems(s, regexProblem)).toEqual([]);
  });
  it('accept the second-tenant example and refuse a typo', () => {
    expect(validate(AGENT_DEFINITION_SCHEMA, exampleAgent).problems).toEqual([]);
    const bad = validate(AGENT_DEFINITION_SCHEMA, { ...exampleAgent, toolSources: [{ connection: 'x', allow: ['*'], raise: { a: 'external' } }], extra: 1 });
    expect(bad.ok).toBe(false);
    expect(bad.problems.map(p => p.path)).toEqual(expect.arrayContaining(['/toolSources/0/raise/a', '/extra']));
  });
  it('hold an agent rule of up to 2000 characters, and its rules up to 16000 characters together', () => {
    const withRules = (...lengths: number[]) => ({ ...exampleAgent, rules: lengths.map((n, i) => String.fromCharCode(97 + i).repeat(n)) });
    expect([AGENT_RULE_MAX, AGENT_RULES_MAX_CHARS]).toEqual([2000, 16000]);
    // a long guide item kept word for word
    expect(validate(AGENT_DEFINITION_SCHEMA, withRules(1106, 593)).problems).toEqual([]);
    expect(agentRulesProblems(withRules(1106, 593))).toEqual([]);
    expect(validate(AGENT_DEFINITION_SCHEMA, withRules(2000)).problems).toEqual([]);
    expect(validate(AGENT_DEFINITION_SCHEMA, withRules(2001)).problems.map(p => [p.path, p.code])).toEqual([['/rules/0', 'max-length']]);
    // together: 16000 exactly is held, one character more is refused, by name, though every rule alone fits
    const full = Array<number>(8).fill(2000);
    expect(validate(AGENT_DEFINITION_SCHEMA, withRules(...full, 1)).problems).toEqual([]);
    expect(agentRulesProblems(withRules(...full))).toEqual([]);
    expect(agentRulesProblems(withRules(...full, 1))).toEqual([
      { path: '/rules', code: 'rules-too-long', message: 'are 16001 characters together (max 16000)' }
    ]);
    expect(agentRulesProblems({ rules: 'not a list' })).toEqual([]);
    expect(agentRulesProblems(null)).toEqual([]);
  });
  it('take a skill\'s purpose of up to 300 characters, apart from its instructions', () => {
    const skill = { key: 'tickets', title: 'Tickets', instructions: 'Use the desk tools.', tools: ['desk/*'], enabled: true };
    expect(validate(SKILL_DEFINITION_SCHEMA, { ...skill, purpose: 'Raise and follow help desk requests.' }).problems).toEqual([]);
    expect(validate(SKILL_DEFINITION_SCHEMA, { ...skill, purpose: 'x'.repeat(300) }).problems).toEqual([]);
    expect(validate(SKILL_DEFINITION_SCHEMA, { ...skill, purpose: 'x'.repeat(301) }).problems.map(p => p.path)).toEqual(['/purpose']);
    expect(validate(SKILL_DEFINITION_SCHEMA, skill).problems).toEqual([]);
  });
});
