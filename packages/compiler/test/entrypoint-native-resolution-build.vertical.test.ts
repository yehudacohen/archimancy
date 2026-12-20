// Only canonical option assembly and callback registration. These mocks do not
// qualify real plugins, a native helper, discovery, graph evaluation or serving.
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
vi.mock('../src/bundling/index.js', () => ({ archimancyWorkspaceSourcePlugin: () => ({ name: 'neutral-workspace', setup() {} }) }));
vi.mock('../src/pipeline/entrypoint-handler-instrumentation.js', () => ({ handlerSourceMetadataPlugin: () => ({ name: 'neutral-handler', setup() {} }) }));
vi.mock('../src/pipeline/runtime-entrypoint.js', () => ({ absoluteExternalPackagePlugin: () => ({ name: 'neutral-external', setup() {} }) }));
import { compilerDiscoveryBuildOptions } from '../src/pipeline/entrypoint-discovery-build.js';

it('retains the original four-plugin route without a witness and appends final resolver/file observers only for the witnessed route', () => {
  const cold = compilerDiscoveryBuildOptions('/neutral/app.ts', '/neutral/out.mjs');
  const witnessed = compilerDiscoveryBuildOptions('/neutral/app.ts', '/neutral/out.mjs', undefined, new ArtifactWitnessSession());
  expect(cold.plugins?.map(plugin => plugin.name)).toEqual([
    'archimancy-compiler-owned-discovery-dependencies', 'neutral-external', 'neutral-handler', 'neutral-workspace',
  ]);
  expect(witnessed.plugins?.map(plugin => plugin.name)).toEqual([
    ...cold.plugins?.map(plugin => plugin.name) ?? [], 'archimancy-native-discovery-resolution-witness', 'archimancy-native-discovery-file-witness', 'archimancy-discovery-configuration-witness',
  ]);
  expect(cold.tsconfigRaw).toEqual({ compilerOptions: {} }); expect(witnessed.tsconfigRaw).toEqual(cold.tsconfigRaw);
  expect(cold.absWorkingDir).toBe(process.cwd()); expect(witnessed.absWorkingDir).toBe(cold.absWorkingDir);
  expect(cold.nodePaths).toEqual([join(process.cwd(), 'node_modules')]);
  expect(cold.entryPoints).toEqual(witnessed.entryPoints); expect(cold.outfile).toBe(witnessed.outfile);
});
