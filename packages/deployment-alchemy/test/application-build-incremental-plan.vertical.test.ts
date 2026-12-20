import { expect, it } from 'vitest';
import { type ApplicationBuildSnapshot, planApplicationIncrementalBuild as plan } from '../src/application-build-incremental-plan.js';
const snapshot = (): ApplicationBuildSnapshot => ({ globalFingerprint: 'compiler-options-v1', closed: true,
  inputs: [
    { id: 'helper.alpha', fingerprint: 'helper-a1', dependencies: [] },
    { id: 'helper.beta', fingerprint: 'helper-b1', dependencies: [] },
    { id: 'query.alpha', fingerprint: 'body-a1', dependencies: ['helper.alpha'] },
    { id: 'query.beta', fingerprint: 'body-b1', dependencies: ['helper.beta'] },
  ], targets: [
    { id: 'gateway.alpha', fingerprint: 'contract-a1', inputs: ['query.alpha'] },
    { id: 'gateway.beta', fingerprint: 'contract-b1', inputs: ['query.beta'] },
  ] });
const outputs = ['gateway.alpha', 'gateway.beta'];
function change(id: string, fingerprint: string): ApplicationBuildSnapshot {
  const value = snapshot();
  return { ...value, inputs: value.inputs.map(input => input.id === id ? { ...input, fingerprint } : input) };
}
it('reuses both verified targets on a new snapshot with identical dependency inputs', () => {
  expect(plan(snapshot(), snapshot(), outputs)).toEqual({ mode: 'unchanged', compileTargets: [], reuseTargets: outputs, retiredTargets: [] });
});
it('compiles only the changed query target and preserves its unchanged sibling', () => {
  expect(plan(change('query.alpha', 'body-a2'), snapshot(), outputs)).toEqual({ mode: 'incremental', compileTargets: ['gateway.alpha'], reuseTargets: ['gateway.beta'], retiredTargets: [] });
});
it('invalidates a transitive helper even though graph nodes and callback bodies are unchanged', () => {
  expect(plan(change('helper.alpha', 'helper-a2'), snapshot(), outputs).compileTargets).toEqual(['gateway.alpha']);
});
it('invalidates all consumers of a shared helper across transitive module cycles', () => {
  const before = snapshot();
  const inputs = before.inputs.map(input => input.id === 'query.beta' ? { ...input, dependencies: ['helper.alpha'] }
    : input.id === 'helper.alpha' ? { ...input, dependencies: ['helper.beta'] }
      : input.id === 'helper.beta' ? { ...input, dependencies: ['helper.alpha'] } : input);
  const previous = { ...before, inputs };
  const current = { ...previous, inputs: inputs.map(input => input.id === 'helper.beta' ? { ...input, fingerprint: 'changed' } : input) };
  expect(plan(current, previous, outputs).compileTargets).toEqual(outputs);
});
it('does not reuse a target after its resolution/dependency set changes', () => {
  const current = snapshot();
  const changed = { ...current, inputs: current.inputs.map(input => input.id === 'query.alpha' ? { ...input, dependencies: ['helper.beta'] } : input) };
  expect(plan(changed, snapshot(), outputs).compileTargets).toEqual(['gateway.alpha']);
});
it('invalidates old consumers when a helper is deleted and its import removed', () => {
  const current = snapshot();
  const changed = { ...current, inputs: current.inputs.filter(input => input.id !== 'helper.alpha').map(input => input.id === 'query.alpha' ? { ...input, dependencies: [] } : input) };
  expect(plan(changed, snapshot(), outputs).compileTargets).toEqual(['gateway.alpha']);
});
it('rebuilds missing or failed output verification even when every input matches', () => {
  expect(plan(snapshot(), snapshot(), ['gateway.alpha'])).toEqual({ mode: 'incremental', compileTargets: ['gateway.beta'], reuseTargets: ['gateway.alpha'], retiredTargets: [] });
});
it('cold builds on absent baseline, changed compiler/configuration or unclosed dependencies', () => {
  for (const previous of [undefined, { ...snapshot(), globalFingerprint: 'old-toolchain' }, { ...snapshot(), closed: false }]) {
    expect(plan(snapshot(), previous, outputs).compileTargets).toEqual(outputs);
    expect(plan(snapshot(), previous, outputs).mode).toBe('cold');
  }
  expect(plan({ ...snapshot(), closed: false }, snapshot(), outputs).mode).toBe('cold');
});
it('reports removed targets without deleting their retained last-good bytes', () => {
  const current = { ...snapshot(), targets: snapshot().targets.filter(target => target.id !== 'gateway.beta') };
  expect(plan(current, snapshot(), ['gateway.alpha'])).toEqual({ mode: 'incremental', compileTargets: [], reuseTargets: ['gateway.alpha'], retiredTargets: ['gateway.beta'] });
});
it('does not accept dangling dependency graphs, duplicate IDs or foreign verified outputs', () => {
  const current = snapshot();
  const first = current.inputs[0];
  if (!first) throw new Error('EXPECTED_NEUTRAL_INPUT');
  expect(() => plan({ ...current, inputs: [...current.inputs, first] }, current, outputs)).toThrow('APPLICATION_BUILD_DEPENDENCY_PLAN_INVALID');
  expect(() => plan({ ...current, inputs: current.inputs.filter(input => input.id !== 'helper.alpha') }, current, outputs)).toThrow('APPLICATION_BUILD_DEPENDENCY_PLAN_INVALID');
  expect(() => plan(current, current, [...outputs, 'foreign'])).toThrow('APPLICATION_BUILD_DEPENDENCY_PLAN_INVALID');
});

it('cold-falls back when explicitly incomplete discovery contains an unknown dependency', () => {
  const current = snapshot();
  const unknown = { ...current, closed: false, inputs: current.inputs.map(input => input.id === 'query.alpha'
    ? { ...input, dependencies: ['dynamic-unobserved-module'] } : input) };
  expect(plan(unknown, current, outputs)).toEqual({ mode: 'cold', compileTargets: outputs, reuseTargets: [], retiredTargets: [] });
});
