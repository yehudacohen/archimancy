import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildConsumerManifest,
  collectCandidateClosure,
  defaultScenarios,
  rewriteInternalTarballDependencies,
} from './check-prepublish-npm-install.mjs';

test('collectCandidateClosure walks dependencies, optionalDependencies, and required peers while skipping optional peers', () => {
  const packageByName = new Map([
    ['@archimancy/app', {
      manifest: {
        dependencies: { '@archimancy/core': '0.1.3', 'external-lib': '^1.0.0' },
        optionalDependencies: { '@archimancy/opt': '0.1.3' },
        peerDependencies: { '@archimancy/req-peer': '0.1.3', '@archimancy/opt-peer': '0.1.3', effect: '4.0.0-rc.110' },
        peerDependenciesMeta: { '@archimancy/opt-peer': { optional: true } },
      },
    }],
    ['@archimancy/core', { manifest: {} }],
    ['@archimancy/opt', { manifest: {} }],
    ['@archimancy/req-peer', { manifest: {} }],
    ['@archimancy/opt-peer', { manifest: {} }],
  ]);

  assert.deepEqual(
    collectCandidateClosure(packageByName, ['@archimancy/app']),
    ['@archimancy/app', '@archimancy/core', '@archimancy/opt', '@archimancy/req-peer'],
  );
});

test('rewriteInternalTarballDependencies rewrites only candidate tarballs and leaves external ranges verbatim', () => {
  const manifest = {
    name: '@archimancy/deployment-alchemy',
    version: '0.1.4',
    dependencies: {
      '@archimancy/core': '0.1.4',
      alchemy: '2.0.0-beta.74',
      typekro: '0.54.0',
    },
    peerDependencies: {
      '@archimancy/peer': '0.1.4',
      effect: '4.0.0-rc.110',
    },
  };
  const tarballByName = new Map([
    ['@archimancy/core', '/tmp/packs/archimancy-core.tgz'],
    ['@archimancy/peer', '/tmp/packs/archimancy-peer.tgz'],
  ]);

  const rewritten = rewriteInternalTarballDependencies(manifest, tarballByName);
  assert.deepEqual(rewritten.dependencies, {
    '@archimancy/core': 'file:/tmp/packs/archimancy-core.tgz',
    alchemy: '2.0.0-beta.74',
    typekro: '0.54.0',
  });
  assert.deepEqual(rewritten.peerDependencies, {
    '@archimancy/peer': 'file:/tmp/packs/archimancy-peer.tgz',
    effect: '4.0.0-rc.110',
  });
  assert.equal(manifest.dependencies['@archimancy/core'], '0.1.4');
});

test('buildConsumerManifest includes only scenario entry packages with zero overrides or external pins', () => {
  const tarballByName = new Map([
    ['@archimancy/archimancy', '/tmp/packs/archimancy-archimancy.tgz'],
    ['@archimancy/cli', '/tmp/packs/archimancy-cli.tgz'],
    ['@archimancy/deployment-alchemy', '/tmp/packs/archimancy-deployment-alchemy.tgz'],
  ]);

  for (const scenario of defaultScenarios) {
    const consumer = buildConsumerManifest(scenario, tarballByName);
    assert.equal('overrides' in consumer, false);
    assert.deepEqual(Object.keys(consumer.dependencies), [...scenario.entryPackages]);
    for (const value of Object.values(consumer.dependencies)) {
      assert.match(value, /^file:\/tmp\/packs\/.*\.tgz$/u);
    }
  }
});
