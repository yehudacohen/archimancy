import assert from 'node:assert/strict';
import test from 'node:test';
import { findStaleInternalDependencyPins } from './check-release-readiness.mjs';

test('flags stale internal pins in dependencies, peerDependencies, optionalDependencies, and devDependencies', () => {
  const internalNames = new Set(['@archimancy/core', '@archimancy/react', 'create-archimancy']);
  const issues = findStaleInternalDependencyPins(
    'packages/example/package.json',
    {
      dependencies: {
        '@archimancy/core': '0.1.2',
        '@archimancy/react': 'workspace:*',
        lodash: '^4.17.21',
      },
      peerDependencies: {
        '@archimancy/core': '0.1.0',
        '@archimancy/extra': '^0.1.1',
        'create-archimancy': '0.1.2',
      },
      optionalDependencies: {
        '@archimancy/react': '0.1.1',
        'create-archimancy': 'workspace:*',
      },
      devDependencies: {
        '@archimancy/core': 'workspace:*',
        '@archimancy/other': '0.1.0',
      },
    },
    internalNames,
    '0.1.2',
  );

  assert.deepEqual(issues, [
    'packages/example/package.json: dependencies.@archimancy/react must use 0.1.2, got workspace:*.',
    'packages/example/package.json: peerDependencies.@archimancy/core must use 0.1.2, got 0.1.0.',
    'packages/example/package.json: peerDependencies.@archimancy/extra must use 0.1.2, got ^0.1.1.',
    'packages/example/package.json: optionalDependencies.@archimancy/react must use 0.1.2, got 0.1.1.',
    'packages/example/package.json: devDependencies.@archimancy/other must use 0.1.2, got 0.1.0.',
  ]);
});
