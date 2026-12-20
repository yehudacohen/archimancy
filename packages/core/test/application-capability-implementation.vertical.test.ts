import { describe, expect, it } from 'vitest';
import {
  applicationCapabilityImplementationSource,
  declareApplicationCapabilityImplementation,
  type ApplicationCapabilityImplementationDependency,
  type ApplicationImplementationToken,
} from '../src/application-capability-implementation.js';

const token: ApplicationImplementationToken<object> = {
  name: 'Research',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'Research',
    version: 'v1',
    requirements: [],
    guarantees: [],
  },
};

describe('canonical implementation dependency capture', () => {
  it('retains dependency identity and operation limits after caller mutation', () => {
    const operations = ['search'];
    const guarantees = ['bounded'];
    const dependency = {
      slot: 'webSearch', requirement: token, input: token,
      operations, requiredGuarantees: guarantees, visibility: 'private',
    } satisfies ApplicationCapabilityImplementationDependency;
    const implementation = declareApplicationCapabilityImplementation(token, {
      provider: { package: '@example/research', export: 'create', version: '1' },
      configuration: {}, runtimeAdapter: '@example/research/runtime',
      readiness: 'research.ready.v1', lifecycle: 'external',
      migration: 'research.migration.v1', maturity: 'experimental',
      value: {}, dependencies: [dependency],
    });
    dependency.slot = 'replacement';
    dependency.input = { ...token, name: 'Foreign' };
    operations.push('admin');
    guarantees.length = 0;
    for (const value of [implementation, implementation.identified('research.v1')]) {
      const captured = applicationCapabilityImplementationSource(value)?.dependencies?.[0];
      expect(captured).toEqual({
        slot: 'webSearch', requirement: token, input: token,
        operations: ['search'], requiredGuarantees: ['bounded'], visibility: 'private',
      });
      expect(captured?.input).toBe(token);
      expect(captured?.requirement).toBe(token);
      expect(Object.isFrozen(captured)).toBe(true);
      expect(Object.isFrozen(captured?.operations)).toBe(true);
      expect(Object.isFrozen(captured?.requiredGuarantees)).toBe(true);
    }
  });

  it('retains shared capability references without freezing caller-owned dependency records', () => {
    const dependency: ApplicationCapabilityImplementationDependency = {
      slot: 'search', requirement: token, input: token, operations: ['search'],
    };
    const implementation = declareApplicationCapabilityImplementation(token, {
      provider: { package: '@example/research', export: 'create', version: '1' },
      configuration: {}, runtimeAdapter: '@example/research/runtime',
      readiness: 'research.ready.v1', lifecycle: 'external',
      migration: 'research.migration.v1', maturity: 'experimental',
      value: {}, dependencies: [dependency, { ...dependency, slot: 'secondary' }],
    });
    const dependencies = applicationCapabilityImplementationSource(implementation)?.dependencies;
    expect(dependencies?.map(item => item.input)).toEqual([token, token]);
    expect(dependencies?.[0]).not.toBe(dependency);
    expect(Object.isFrozen(dependency)).toBe(false);
    expect(dependencies?.[0]?.requiredGuarantees).toBeUndefined();
  });
});
