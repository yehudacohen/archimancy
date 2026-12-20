// typecast-file-boundary: Agent-interface tests supply boundary fixtures.
import { describe, expect, it } from 'vitest';
import {
  AgentRefusalError,
  agentAnswerDefinition,
  agentApprovalRequired,
  agentOk,
  defineAgentRefusals,
  principalLimitRefusal,
  reviewedAgentTools,
} from '../src/agent-interface.js';

const asOf = '2026-12-09T10:00:00.000Z';
const refusals = defineAgentRefusals({
  'item.not_found': 'No item has this identifier.',
  'item.kind_not_admitted': 'The requested kind is not an admitted definition.',
});

describe('agent answer envelope', () => {
  it('answers ok with a validated disclosure and the tool fields', () => {
    expect(agentOk({ evidenceClass: 'observed', asOf }, { items: [1] })).toEqual({ status: 'ok', evidenceClass: 'observed', asOf, items: [1] });
    expect(() => agentOk({ evidenceClass: 'observed', asOf: '2026-12-09' }, {})).toThrow(/exact UTC instant/u);
    expect(() => agentOk({ evidenceClass: 'Observed Facts', asOf }, {})).toThrow(/lowercase identifier/u);
    expect(() => agentOk({ evidenceClass: 'observed', asOf }, { status: 'x' })).toThrow(/reserved/u);
    expect(() => agentOk({ evidenceClass: 'observed', asOf }, { approvalUrl: '/x' })).toThrow(/reserved/u);
    expect(() => agentOk({ evidenceClass: 'observed', asOf }, { retryAfterSeconds: 5 })).toThrow(/reserved/u);
  });

  it('publishes the envelope as a plain schema definition', () => {
    expect(agentAnswerDefinition.status).toBe("'ok' | 'refused' | 'unavailable' | 'approval-required'");
    expect(Object.isFrozen(agentAnswerDefinition)).toBe(true);
  });
});

describe('typed refusals', () => {
  it('answers refused and unavailable with fixed notices', () => {
    expect(refusals.refused('item.not_found')).toEqual({ status: 'refused', code: 'item.not_found', notice: 'No item has this identifier.' });
    expect(refusals.unavailable('item.not_found', { retryAfterSeconds: 30, disclosure: { evidenceClass: 'observed', asOf } }))
      .toMatchObject({ status: 'unavailable', code: 'item.not_found', retryAfterSeconds: 30, asOf });
    expect(() => refusals.unavailable('item.not_found', { retryAfterSeconds: 0 })).toThrow(/positive integer/u);
  });

  it('maps its own thrown refusals to answers and rethrows anything else', () => {
    const error = refusals.error('item.kind_not_admitted');
    expect(error).toBeInstanceOf(AgentRefusalError);
    expect(refusals.answer(error)).toMatchObject({ status: 'refused', code: 'item.kind_not_admitted' });
    const foreign = new AgentRefusalError('other.code', 'Another catalog.');
    expect(() => refusals.answer(foreign)).toThrow(foreign);
    const plain = new Error('boom');
    expect(() => refusals.answer(plain)).toThrow(plain);
  });

  it('refuses malformed codes and notices when the catalog is declared', () => {
    expect(() => defineAgentRefusals({ NotDotted: 'x' })).toThrow(/dotted lowercase/u);
    expect(() => defineAgentRefusals({ 'a.b': '' })).toThrow(/1-300/u);
    expect(() => defineAgentRefusals({})).toThrow(/at least one/u);
    expect(refusals.has('item.not_found')).toBe(true);
    expect(refusals.has('item.other')).toBe(false);
  });
});

describe('approval-required handoff', () => {
  it('carries only where a person approves', () => {
    const answer = agentApprovalRequired({ code: 'purchase.needs_person', approvalUrl: '/approvals/abc', disclosure: { evidenceClass: 'observed', asOf }, fields: { totalMinor: 100 } });
    expect(answer).toEqual({ status: 'approval-required', code: 'purchase.needs_person', evidenceClass: 'observed', asOf, approvalUrl: '/approvals/abc', totalMinor: 100 });
    expect(agentApprovalRequired({ code: 'a.b', approvalUrl: 'https://app.example.test/review/1', expiresAt: asOf, disclosure: { evidenceClass: 'observed', asOf } }).expiresAt).toBe(asOf);
  });

  it.each([
    ['protocol-relative', '//evil.example.test/x'],
    ['plain http', 'http://app.example.test/review'],
    ['credentials', 'https://user:secret@app.example.test/review'],
    ['not a URL', 'review/1'],
  ])('refuses a %s approval URL', (_name, approvalUrl) => {
    expect(() => agentApprovalRequired({ code: 'a.b', approvalUrl, disclosure: { evidenceClass: 'observed', asOf } })).toThrow(TypeError);
  });
});

describe('reviewed tool allowlist', () => {
  const read = { id: 'read' };
  const write = { id: 'write' };

  it('accepts exactly the reviewed operations with declared scopes', () => {
    const tools = [{ name: 'read_items', operation: read }, { name: 'write_item', operation: write, scopes: ['items:write'] }];
    expect(reviewedAgentTools(tools, { operations: [read, write], scopes: ['items:read', 'items:write'] })).toBe(tools);
  });

  it('refuses unreviewed, stale, duplicate and undeclared-scope selections', () => {
    expect(() => reviewedAgentTools([{ name: 'read_items', operation: read }], { operations: [] })).toThrow(/unreviewed/u);
    expect(() => reviewedAgentTools([{ name: 'read_items', operation: read }], { operations: [read, write] })).toThrow(/no longer selected/u);
    expect(() => reviewedAgentTools([{ name: 'a', operation: read }, { name: 'a', operation: write }], { operations: [read, write] })).toThrow(/twice/u);
    expect(() => reviewedAgentTools([{ name: 'a', operation: read, scopes: ['items:admin'] }], { operations: [read], scopes: ['items:read'] })).toThrow(/undeclared scope/u);
  });
});

describe('per-principal limits', () => {
  it('refuses at the limit with a typed code', () => {
    expect(principalLimitRefusal({ name: 'open-requests', maximum: 2 }, 1)).toBeUndefined();
    expect(principalLimitRefusal({ name: 'open-requests', maximum: 2 }, 2)).toMatchObject({ status: 'refused', code: 'limit.open-requests' });
    expect(() => principalLimitRefusal({ name: 'Open Requests', maximum: 2 }, 0)).toThrow(TypeError);
    expect(() => principalLimitRefusal({ name: 'open', maximum: -1 }, 0)).toThrow(TypeError);
  });
});
