import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { expect, it, vi } from 'vitest';

vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const original = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists the inert provider context factory.
  const Layer = await import('effect/Layer');
  return { ...original, AlchemyContextLive: Layer.succeed(original.AlchemyContext, {
    dotAlchemy: 'process-reconciliation-fixture', dev: true, adopt: false,
  }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider: () => {
  throw new Error('Reconciliation generation must not load ambient configuration');
} }));

import { ApplicationProcess, applicationProcessesFromCompiledRuntime, type ApplicationProcessProps } from '../src/application-process-resource.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';

type ManagedProcess = Effect.Success<ReturnType<typeof ApplicationProcess>>;
type FixtureConfig = LocalProvider.DefaultLocalConfig<ManagedProcess> & { readonly environmentDigest: string };

it('actual Alchemy config diff replaces dependent sessions for generation only, then remains idempotent', async () => {
  // Canonical path: owned state refuses a symlinked root such as macOS /var.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-process-reconciliation-')));
  const compiled = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture());
  const declaration = compiled.processes[0];
  if (!declaration) throw new Error('Missing genuine compiler-issued process');
  const baseline = JSON.stringify(compiled);
  const starts: { readonly pid: number; readonly props: ApplicationProcessProps }[] = [];
  const retirements: number[] = [];
  const active = new Set<number>();
  let sequence = 200000;
  // Real ApplicationProcess + upstream LocalProvider registry/config diff;
  // only process acquisition is inert. No OS child/socket/SDK/daemon starts.
  const providers = LocalProvider.make(ApplicationProcess, 'file:///inert-process-reconciliation-fixture', Effect.succeed({
    resolveConfig: ({ news, bindings }: LocalProvider.LocalProviderInput<ManagedProcess>) => Effect.succeed({
      news, bindings, environmentDigest: 'same-private-credential-custody',
    }),
    start: ({ news }: LocalProvider.StartContext<ManagedProcess, FixtureConfig>) => Effect.acquireRelease(
      Effect.sync(() => {
        if (active.size) throw new Error('Previous process session was not retired');
        const pid = ++sequence; active.add(pid); starts.push({ pid, props: structuredClone(news) });
        return { pid, healthUrl: news.healthUrl, configurationDigest: news.configurationDigest };
      }),
      output => Effect.sync(() => { active.delete(output.pid); retirements.push(output.pid); }),
    ),
  }));
  const providerOutputs = Object.fromEntries(declaration.dependencyNodeIds.map(id => [id, `retained:${id}`]));
  try {
    await withConfiguredApplicationAlchemyStack({ name: 'inert-process-reconciliation', stage: 'local', providers,
      runtime: { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}), dev: true },
      assertCurrent: async () => {},
    }, async stack => {
      const initial = await stack.apply(applicationProcessesFromCompiledRuntime(compiled, providerOutputs, 0));
      const first = initial[declaration.nodeId]; if (!first) throw new Error('Missing initial instance');
      expect(starts).toHaveLength(1);
      expect(await stack.apply(applicationProcessesFromCompiledRuntime(compiled, providerOutputs, 0))).toEqual(initial);
      expect(starts).toHaveLength(1);

      const recovered = await stack.apply(applicationProcessesFromCompiledRuntime(compiled, providerOutputs, 1));
      const second = recovered[declaration.nodeId]; if (!second) throw new Error('Missing recovered instance');
      expect(second.pid).not.toBe(first.pid); expect(retirements).toEqual([first.pid]);
      expect(starts).toHaveLength(2); expect(active).toEqual(new Set([second.pid]));
      const before = starts[0]?.props, after = starts[1]?.props;
      if (!before || !after) throw new Error('Missing actual resolved declarations');
      expect(before.dependencyValues).toEqual([...Object.values(providerOutputs), 'reconciliation:0']);
      expect(after.dependencyValues).toEqual([...Object.values(providerOutputs), 'reconciliation:1']);
      const { dependencyValues: _oldGeneration, ...oldIdentity } = before;
      const { dependencyValues: _newGeneration, ...newIdentity } = after;
      expect(newIdentity).toEqual(oldIdentity);
      expect(after.configurationDigest).toBe(declaration.props.configurationDigest);
      expect(after.sourceArtifact).toEqual(declaration.props.sourceArtifact);
      expect(after.environmentNames).toEqual(declaration.props.environmentNames);
      expect(after.sensitiveEnvironmentNames).toEqual(declaration.props.sensitiveEnvironmentNames);
      expect(JSON.stringify(compiled)).toBe(baseline);
      expect(await stack.apply(applicationProcessesFromCompiledRuntime(compiled, providerOutputs, 1))).toEqual(recovered);
      expect(starts).toHaveLength(2);
      // Causal revert: without the generation dependency marker both apply
      // inputs are identical; this same test would keep first.pid and fail.
      await stack.apply(Effect.succeed({}));
      expect(active.size).toBe(0); expect(retirements).toEqual([first.pid, second.pid]);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('accepts legacy undefined and initial zero while refusing invalid generation values before effects', () => {
  const compiled = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture());
  const unreadable = new Proxy({}, { ownKeys(): never { throw new Error('Dependency outputs were read'); } });
  for (const generation of [-1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => applicationProcessesFromCompiledRuntime(compiled, unreadable, generation)).toThrow('APPLICATION_PROCESS_RECONCILIATION_GENERATION_INVALID');
  }
  expect(() => applicationProcessesFromCompiledRuntime(compiled, unreadable, 0)).not.toThrow();
  expect(() => applicationProcessesFromCompiledRuntime(compiled, unreadable)).not.toThrow();
  expect(() => applicationProcessesFromCompiledRuntime(structuredClone(compiled), unreadable, 1)).toThrow('APPLICATION_PROCESS_COMPILER_AUTHORITY_INVALID');
});
