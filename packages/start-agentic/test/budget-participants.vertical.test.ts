import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { agenticLeaseExpiration } from '../src/time.js';

// Execute the actual generated callbacks, not copied reserve/settle logic.
// Participant clients and admitted workspace scope are inert test seams: this
// does not exercise framework injection, authentication or SQL transactions.
const callbacks = (async () => {
  const url = new URL('../src/templates/product/src/features/budgets/model.ts.tmpl', import.meta.url);
  const source = await readFile(url, 'utf8');
  const file = ts.createSourceFile(url.pathname, source, ts.ScriptTarget.Latest, true);
  const bodies = new Map<string, string>();
  const helpers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionExpression(node) && node.name
      && ['reserveWorkspaceAIUsage', 'settleWorkspaceAIUsage'].includes(node.name.text)) {
      if (bodies.has(node.name.text)) throw new Error('Duplicate budget callback');
      bodies.set(node.name.text, node.getText(file));
    }
    if (ts.isFunctionDeclaration(node) && node.body && node.name
      && ['selectedWorkspaceId', 'numberField'].includes(node.name.text)) helpers.push(node.getText(file));
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
      ts.isIdentifier(declaration.name) && declaration.name.text === 'UsageBudgetWorkerSubject')) {
      helpers.push(node.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const reserve = bodies.get('reserveWorkspaceAIUsage');
  const settle = bodies.get('settleWorkspaceAIUsage');
  if (bodies.size !== 2 || !reserve || !settle || helpers.length !== 3) {
    throw new Error('Missing actual budget callback or helper');
  }
  const executable = ts.transpileModule([
    ...helpers,
    `const callbacks = { reserve: (${reserve}), settle: (${settle}) }; callbacks;`,
  ].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const value: unknown = runInNewContext(executable, {
    agenticWorkspaceScope: () => 'workspace-neutral', agenticLeaseExpiration, Error,
  }, { timeout: 1000 });
  if (!value || typeof value !== 'object') throw new Error('Invalid callback result');
  const reserveCallback = Reflect.get(value, 'reserve');
  const settleCallback = Reflect.get(value, 'settle');
  if (typeof reserveCallback !== 'function' || typeof settleCallback !== 'function') {
    throw new Error('Invalid extracted callback functions');
  }
  return { reserve: reserveCallback, settle: settleCallback };
})();

const input = { workspaceId: 'workspace-neutral', maximumTokens: 3, maximumCostMicrounits: 5 };
function context(models: Record<string, unknown>, settlement = false) {
  return {
    principal: {
      kind: 'execution',
      serviceIdentity: { subject: settlement ? 'usage-budget-worker' : 'workspace-assistant' },
      executionContext: { kind: 'agent' },
    },
    trustedContext: { workspaceId: 'workspace-neutral' },
    now: '2026-01-15T12:00:00.000Z', models,
  };
}
function ledger(current: Record<string, unknown> | null = null) {
  return {
    get: vi.fn(async () => current),
    create: vi.fn(async (): Promise<void> => {}),
    patch: vi.fn(async (): Promise<void> => {}),
  };
}
function policy() {
  return { get: vi.fn(async () => ({ spec: { hardLimit: true, maxMonthlyTokens: 100 } })) };
}
function reservation() { return { id: 'reservation-neutral', patch: vi.fn() }; }
function previous(state = 'active') {
  return { get: vi.fn(async () => ({ spec: {
    state, ledgerId: 'ledger-neutral', maximumTokens: 3, maximumCostMicrounits: 5,
  } })) };
}
function pendingWrite() {
  let complete = (): void => { throw new Error('Write not initialized'); };
  const promise = new Promise<void>(resolve => { complete = resolve; });
  return { promise, complete: () => complete() };
}

// Missing clients differ from absent rows. No transition may silently skip a
// selected participant, even when the other participants are available.
describe('generated workspace budget participant writes', () => {
  it.each(['WorkspaceBudgetPolicy', 'AIUsageBudgetLedger'])('refuses reserve without %s', async missing => {
    const models: Record<string, unknown> = { WorkspaceBudgetPolicy: policy(), AIUsageBudgetLedger: ledger() };
    delete models[missing];
    const target = reservation();
    await expect((await callbacks).reserve(target, input, context(models))).rejects.toThrow('declared budget participants');
    expect(target.patch).not.toHaveBeenCalled();
  });

  it.each(['AIUsageReservation', 'AIUsageBudgetLedger'])('refuses settlement without %s', async missing => {
    const models: Record<string, unknown> = { AIUsageReservation: previous(), AIUsageBudgetLedger: ledger() };
    delete models[missing];
    const target = reservation();
    await expect((await callbacks).settle(target, { patch: { state: 'released' } }, context(models, true)))
      .rejects.toThrow('declared budget participants');
    expect(target.patch).not.toHaveBeenCalled();
  });

  it('retains absent-policy behavior when both declared clients are present', async () => {
    const writes = ledger();
    const target = reservation();
    await (await callbacks).reserve(target, input, context({
      WorkspaceBudgetPolicy: { get: vi.fn(async () => null) }, AIUsageBudgetLedger: writes,
    }));
    expect(target.patch).toHaveBeenCalledWith({ spec: expect.objectContaining({ state: 'released', ledgerId: null }) });
    expect(writes.create).not.toHaveBeenCalled();
    expect(writes.patch).not.toHaveBeenCalled();
  });

  it.each([false, true])('joins the actual ledger %s write before activating the reservation', async exists => {
    const writes = ledger(exists ? { spec: { reservedTokens: 1, reservedCostMicrounits: 2 } } : null);
    const pending = pendingWrite();
    const selected = exists ? writes.patch : writes.create;
    selected.mockImplementation(() => pending.promise);
    const target = reservation();
    const done = (await callbacks).reserve(target, input, context({ WorkspaceBudgetPolicy: policy(), AIUsageBudgetLedger: writes }));
    await vi.waitFor(() => expect(selected).toHaveBeenCalledOnce());
    expect(target.patch).not.toHaveBeenCalled();
    pending.complete();
    await done;
    expect(target.patch).toHaveBeenCalledWith({ spec: expect.objectContaining({ state: 'active' }) });
  });

  it.each([false, true])('leaves the reservation unchanged if its ledger %s write rejects', async exists => {
    const writes = ledger(exists ? { spec: {} } : null);
    (exists ? writes.patch : writes.create).mockRejectedValue(new Error('ledger refused'));
    const target = reservation();
    await expect((await callbacks).reserve(target, input, context({ WorkspaceBudgetPolicy: policy(), AIUsageBudgetLedger: writes })))
      .rejects.toThrow('ledger refused');
    expect(target.patch).not.toHaveBeenCalled();
  });

  it('retains the hard budget refusal without writing or activating', async () => {
    const writes = ledger({ spec: { reservedTokens: 100 } });
    const target = reservation();
    await expect((await callbacks).reserve(target, input, context({ WorkspaceBudgetPolicy: policy(), AIUsageBudgetLedger: writes })))
      .rejects.toThrow('monthly token budget');
    expect(writes.create).not.toHaveBeenCalled();
    expect(writes.patch).not.toHaveBeenCalled();
    expect(target.patch).not.toHaveBeenCalled();
  });

  it('joins ledger settlement before changing reservation state', async () => {
    const writes = ledger({ spec: { reservedTokens: 3, reservedCostMicrounits: 5 } });
    const pending = pendingWrite();
    writes.patch.mockImplementation(() => pending.promise);
    const target = reservation();
    const done = (await callbacks).settle(target, { patch: { state: 'settled', actualTokens: 2, actualCostMicrounits: 4 } }, context({
      AIUsageReservation: previous(), AIUsageBudgetLedger: writes,
    }, true));
    await vi.waitFor(() => expect(writes.patch).toHaveBeenCalledOnce());
    expect(target.patch).not.toHaveBeenCalled();
    pending.complete();
    await done;
    expect(target.patch).toHaveBeenCalledWith({ spec: expect.objectContaining({ state: 'settled', actualTokens: 2 }) });
  });

  it('does not settle if the required ledger write rejects', async () => {
    const writes = ledger({ spec: {} });
    writes.patch.mockRejectedValue(new Error('settlement refused'));
    const target = reservation();
    await expect((await callbacks).settle(target, { patch: { state: 'released' } }, context({
      AIUsageReservation: previous(), AIUsageBudgetLedger: writes,
    }, true))).rejects.toThrow('settlement refused');
    expect(target.patch).not.toHaveBeenCalled();
  });

  it('retains terminal replay without a duplicate ledger write', async () => {
    const writes = ledger();
    const target = reservation();
    await (await callbacks).settle(target, { patch: { state: 'settled' } }, context({
      AIUsageReservation: previous('settled'), AIUsageBudgetLedger: writes,
    }, true));
    expect(writes.patch).not.toHaveBeenCalled();
    expect(target.patch).not.toHaveBeenCalled();
  });
});
