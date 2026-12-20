import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as extension from '@archimancy/archimancy/provider-extension-runtime';
import {
  bindApplicationCallableDependencies,
  resolveApplicationProviderRuntimeImplementation,
} from '@archimancy/archimancy/provider-extension-runtime';

const packageManifestPath = fileURLToPath(
  new URL('../package.json', import.meta.url),
);

describe('provider-extension runtime migration', () => {
  it('retires the internal alias from new packages and preserves the supported extension export', () => {
    const manifest = JSON.parse(readFileSync(packageManifestPath, 'utf8'));
    expect(manifest.exports['./internal/provider-runtime']).toBeUndefined();
    expect(manifest.exports['./provider-extension-runtime']).toEqual({
      types: './dist/application-provider-runtime.d.ts', import: './dist/application-provider-runtime.js', default: './dist/application-provider-runtime.js',
    });
  });

  it('resolves as the same runtime surface as ./provider-extension-runtime', async () => {
    expect(bindApplicationCallableDependencies).toBe(
      extension.bindApplicationCallableDependencies,
    );
    expect(resolveApplicationProviderRuntimeImplementation).toBe(
      extension.resolveApplicationProviderRuntimeImplementation,
    );
  });

  it('exposes callable-dependency binding and provider resolution as functions', () => {
    expect(typeof bindApplicationCallableDependencies).toBe('function');
    expect(typeof resolveApplicationProviderRuntimeImplementation).toBe('function');
  });
});
