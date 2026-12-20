import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import { Stack } from 'alchemy/Stack';
import * as Cause from 'effect/Cause';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';
import { registerApplicationFailureDiagnostic, applicationCombinedFailure } from '../src/application-failure-diagnostics.js';
import type { ApplicationParentRuntimeObservation } from '../src/application-parent-runtime-observation.js';

vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const original = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports.
  const layer = await import('effect/Layer');
  return { ...original, AlchemyContextLive: layer.succeed(original.AlchemyContext, {
    dotAlchemy: 'inert-application-stack', dev: true, adopt: false,
  }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider: () => {
  throw new Error('Application runtime must not load ambient configuration');
} }));

import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';

interface ScopedWorkload extends Resource<'Fixture.ScopedWorkload',
  { revision: string; dependency?: number }, { revision: string; token: number }> {}
const ScopedWorkload = Resource<ScopedWorkload>('Fixture.ScopedWorkload');

async function fixture(retirementFailure?: Error) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-application-stack-'));
  const alive = new Set<number>();
  const retired: number[] = [];
  const observedPrograms: string[][] = [];
  let nextToken = 0, providerBuilds = 0;
  const providers = LocalProvider.make(ScopedWorkload, 'file:///inert-provider-not-launched.mjs', Effect.sync(() => {
    providerBuilds += 1;
    return {
      resolveConfig: (input: LocalProvider.LocalProviderInput<ScopedWorkload>) => Effect.gen(function* () {
        const current = yield* Stack;
        observedPrograms.push(Object.keys(current.resources).sort());
        if (input.news.revision === 'unplannable') throw new Error('INERT_CANDIDATE_PLAN_FAILED');
        return { news: input.news, bindings: input.bindings };
      }),
      start: ({ news }: LocalProvider.StartContext<ScopedWorkload, LocalProvider.DefaultLocalConfig<ScopedWorkload>>) =>
        Effect.acquireRelease(Effect.sync(() => {
          if (news.revision === 'unready') throw new Error('INERT_CANDIDATE_START_FAILED');
          const token = ++nextToken;
          alive.add(token);
          return { revision: news.revision, token };
        }), output => Effect.sync(() => { alive.delete(output.token); retired.push(output.token); if (retirementFailure) throw retirementFailure; })),
    };
  }));
  const options = { name: 'application-runtime-fixture', stage: 'local', providers,
    runtime: { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}), dev: true },
    assertCurrent: vi.fn(async () => {}),
  };
  const desired = (revision: string, worker = true) => Effect.gen(function* () {
    const base = yield* ScopedWorkload('base', { revision: 'stable' });
    if (!worker) return { base, worker: undefined };
    const child = yield* ScopedWorkload('worker', { revision, dependency: base.token });
    return { base, worker: child };
  });
  return { root, options, alive, retired, observedPrograms, desired, providerBuilds: () => providerBuilds };
}

it('retains Alchemy local registries across fresh complete programs and orders teardown through Alchemy', async () => {
  const f = await fixture();
  let lateApply: (() => Promise<unknown>) | undefined;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      lateApply = () => stack.apply(f.desired('three'));
      const first = await stack.apply(f.desired('one'));
      expect(first.worker).toBeDefined();
      const worker = first.worker;
      if (!worker) throw new Error('Expected fixture worker');
      expect(f.alive).toEqual(new Set([first.base.token, worker.token]));
      const unchanged = await stack.apply(f.desired('one'));
      expect(unchanged).toEqual(first);
      expect(f.providerBuilds()).toBe(1);
      expect(f.retired).toEqual([]);
      const updated = await stack.apply(f.desired('two'));
      expect(updated.base.token).toBe(first.base.token);
      expect(updated.worker?.token).not.toBe(worker.token);
      expect(f.retired).toEqual([worker.token]);
      await stack.apply(Effect.succeed({}));
      expect(f.alive.size).toBe(0);
      expect(f.retired.slice(-2)).toEqual([updated.worker?.token, first.base.token]);
    });
    expect(f.alive.size).toBe(0); expect(f.providerBuilds()).toBe(1);
    if (!lateApply) throw new Error('Expected captured application runtime');
    await expect(lateApply()).rejects.toThrow('ALCHEMY_OPERATION_RUNTIME_RETIRED');
    expect(f.alive.size).toBe(0); expect(f.providerBuilds()).toBe(1);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps the serving instances and can retry if candidate planning or admission fails before effects', async () => {
  const f = await fixture();
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const running = await stack.apply(f.desired('one'));
      const beforeEffects = vi.fn(async () => {});
      await expect(stack.apply(f.desired('unplannable'), { beforeEffects })).rejects.toThrow('INERT_CANDIDATE_PLAN_FAILED');
      expect(beforeEffects).not.toHaveBeenCalled();
      beforeEffects.mockRejectedValueOnce(new Error('INERT_CANDIDATE_STALE'));
      await expect(stack.apply(f.desired('two'), { beforeEffects })).rejects.toThrow('INERT_CANDIDATE_STALE');
      expect(f.retired).toEqual([]);
      const updated = await stack.apply(f.desired('two'), { beforeEffects });
      expect(updated.base.token).toBe(running.base.token);
      expect(updated.worker?.token).not.toBe(running.worker?.token);
      expect(f.retired).toEqual([running.worker?.token]);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps the original failure when an accepted candidate fails during apply', async () => {
  const f = await fixture();
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(f.desired('one'));
      const beforeEffects = vi.fn(async () => {});
      await expect(stack.apply(f.desired('unready'), { beforeEffects })).rejects.toThrow('INERT_CANDIDATE_START_FAILED');
      expect(beforeEffects).toHaveBeenCalledOnce();
      await expect(stack.apply(f.desired('two'), { beforeEffects })).rejects.toThrow('ALCHEMY_APPLICATION_STACK_RECOVERY_REQUIRED');
    })).rejects.toThrow('INERT_CANDIDATE_START_FAILED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('re-observes an absent local registry on a new runtime rather than trusting persisted created rows', async () => {
  const f = await fixture();
  try {
    const first = await withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(f.desired('one')));
    expect(f.alive.size).toBe(0);
    const second = await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const output = await stack.apply(f.desired('one'));
      expect(f.alive.size).toBe(2);
      return output;
    });
    expect(second.base.token).not.toBe(first.base.token);
    expect(second.worker?.token).not.toBe(first.worker?.token);
    expect(f.providerBuilds()).toBe(2); expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('serializes overlapping complete-program updates without rebuilding the provider registry', async () => {
  const f = await fixture();
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const [first, second] = await Promise.all([
        stack.apply(f.desired('one', false)), stack.apply(f.desired('one')),
      ]);
      expect(second.base.token).toBe(first.base.token);
      expect(f.providerBuilds()).toBe(1); expect(f.alive.size).toBe(2);
      expect(f.observedPrograms).toContainEqual(['base']);
      expect(f.observedPrograms).toContainEqual(['base', 'worker']);
    });
    expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('does not disclose success or continue applying after authority loss even if the callback catches it', async () => {
  const f = await fixture();
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(f.desired('one'));
      f.options.assertCurrent.mockRejectedValue(new Error('INERT_AUTHORITY_LOST'));
      await expect(stack.apply(f.desired('two'))).rejects.toThrow('INERT_AUTHORITY_LOST');
      await expect(stack.apply(f.desired('three'))).rejects.toThrow('ALCHEMY_APPLICATION_STACK_RECOVERY_REQUIRED');
      return 'must-not-be-success';
    })).rejects.toThrow('INERT_AUTHORITY_LOST');
    expect(f.providerBuilds()).toBe(1); expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('does not construct providers when the enclosing epoch is already lost', async () => {
  const f = await fixture();
  const use = vi.fn(async () => 'must-not-run');
  f.options.assertCurrent.mockRejectedValue(new Error('INERT_AUTHORITY_LOST'));
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, use)).rejects.toThrow('INERT_AUTHORITY_LOST');
    expect(use).not.toHaveBeenCalled(); expect(f.providerBuilds()).toBe(0); expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('retains the original failed apply alongside a different controller failure', async () => {
  const f = await fixture();
  const lost = new Error('INERT_AUTHORITY_LOST'), controller = new Error('INERT_CONTROLLER_FAILURE');
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(f.desired('one'));
      f.options.assertCurrent.mockRejectedValue(lost);
      await expect(stack.apply(f.desired('two'))).rejects.toThrow('INERT_AUTHORITY_LOST');
      throw controller;
    })).rejects.toMatchObject({ name: 'AggregateError', cause: lost,
      errors: expect.arrayContaining([lost, controller]) });
    expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('retains every original parallel failure when a failed apply is caught', async () => {
  const f = await fixture();
  const left = new Error('INERT_LEFT_FAILURE'), right = new Error('INERT_RIGHT_FAILURE');
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await expect(stack.apply(Effect.failCause(Cause.combine(Cause.die(left), Cause.die(right))))).rejects.toThrow();
      return 'must-not-be-success';
    })).rejects.toMatchObject({ name: 'AggregateError', cause: left, errors: [left, right] });
    expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('destroys the same owned state after a failed apply without converting the original failure into success', async () => {
  const f = await fixture();
  const failed = new Error('INERT_PARTIAL_APPLY_FAILURE');
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(f.desired('one'));
      expect(f.alive.size).toBe(2);
      await expect(stack.apply(Effect.die(failed))).rejects.toThrow('INERT_PARTIAL_APPLY_FAILURE');
      await stack.destroy();
      expect(f.alive.size).toBe(0);
      expect(f.retired).toHaveLength(2);
      expect(f.providerBuilds()).toBe(1);
      await expect(stack.apply(f.desired('two'))).rejects.toThrow('ALCHEMY_APPLICATION_STACK_RECOVERY_REQUIRED');
    })).rejects.toThrow('INERT_PARTIAL_APPLY_FAILURE');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('does not destroy owned state after losing the enclosing authority', async () => {
  const f = await fixture();
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(f.desired('one'));
      f.options.assertCurrent.mockRejectedValue(new Error('INERT_AUTHORITY_LOST'));
      await stack.destroy();
    })).rejects.toThrow('INERT_AUTHORITY_LOST');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('names real configured-root compile, plan, effects and destroy phases without changing failure identity', async () => {
  const f = await fixture();
  let finalObservation: (() => ApplicationParentRuntimeObservation) | undefined;
  const failed = new Error('NEUTRAL_DECLARATION_FAILURE');
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      finalObservation = () => stack.observation();
      await stack.apply(f.desired('one'));
      const phases = stack.observation().recentPhases.map(value => value.phase);
      expect(phases).toEqual(expect.arrayContaining(['provider-context', 'apply-compile', 'apply-plan', 'apply-effects']));
      registerApplicationFailureDiagnostic(failed, { class: 'Error', code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED', phase: 'configuration' });
      await expect(stack.apply(Effect.die(failed))).rejects.toThrow('NEUTRAL_DECLARATION_FAILURE');
      const summary = applicationCombinedFailure([failed], [], 'neutral-summary');
      expect(summary).toBe(failed);
      expect(summary).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED', parentRuntime: {
        recentPhases: expect.arrayContaining([expect.objectContaining({ phase: 'apply-compile' })]),
      } } });
      await stack.destroy();
      expect(stack.observation().recentPhases.map(value => value.phase)).toEqual(expect.arrayContaining(['destroy-compile', 'destroy-plan', 'destroy-effects']));
    })).rejects.toThrow('NEUTRAL_DECLARATION_FAILURE');
    expect(f.alive.size).toBe(0);
    expect(finalObservation?.().status).toBe('closed');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('captures a closed terminal snapshot for real scoped finalizer-only failures', async () => {
  const failure = new Error('NEUTRAL_FINALIZER_ONLY_FAILURE'), f = await fixture(failure);
  let caught: unknown;
  try {
    try { await withConfiguredApplicationAlchemyStack(f.options, async stack => { await stack.apply(f.desired('one')); }); }
    catch (cause) { caught = cause; }
    expect(caught).toBe(failure);
    expect(caught).toMatchObject({ primaryFailure: null, retirementFailures: [expect.objectContaining({
      parentRuntime: expect.objectContaining({ scope: 'configured-root-lifetime', status: 'closed', recentPhases: expect.any(Array) }),
    })] });
    expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('refuses expired execution before compiling but permits joined destroy under the original current lease', async () => {
  const f = await fixture(), expired = new Error('NEUTRAL_EXECUTION_ATTEMPT_EXPIRED');
  let cancelled = false, evaluated = false;
  const executionCurrent = vi.fn(async () => { if (cancelled) throw expired; });
  try {
    await expect(withConfiguredApplicationAlchemyStack({ ...f.options, assertExecutionCurrent: executionCurrent }, async stack => {
      await stack.apply(f.desired('one')); expect(f.alive.size).toBe(2); cancelled = true;
      await expect(stack.apply(Effect.suspend(() => { evaluated = true; return f.desired('two'); }))).rejects.toBe(expired);
      expect(evaluated).toBe(false); expect(f.alive.size).toBe(2);
      await expect(stack.destroy()).resolves.toBeUndefined(); expect(f.alive.size).toBe(0);
    })).rejects.toBe(expired);
    expect(f.options.assertCurrent).toHaveBeenCalled(); expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('an execution callback cannot bypass original lease loss for apply or destroy', async () => {
  const f = await fixture(), lost = new Error('NEUTRAL_ORIGINAL_LEASE_LOST');
  const executionCurrent = vi.fn(async () => {});
  try {
    await expect(withConfiguredApplicationAlchemyStack({ ...f.options, assertExecutionCurrent: executionCurrent }, async stack => {
      await stack.apply(f.desired('one')); const observed = f.observedPrograms.length;
      f.options.assertCurrent.mockRejectedValue(lost);
      await expect(stack.apply(f.desired('two'))).rejects.toBe(lost);
      await expect(stack.destroy()).rejects.toBe(lost);
      expect(f.alive.size).toBe(2); expect(f.observedPrograms).toHaveLength(observed);
    })).rejects.toBe(lost);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('captures the execution guard once and refuses expiry after compile before planning or provider effects', async () => {
  const f = await fixture(), expired = new Error('NEUTRAL_POST_COMPILE_ATTEMPT_EXPIRED');
  let evaluated = false;
  const executionCurrent = vi.fn(async () => { if (evaluated) throw expired; });
  const replaced = vi.fn(async () => {}), options = { ...f.options, assertExecutionCurrent: executionCurrent };
  try {
    await expect(withConfiguredApplicationAlchemyStack(options, async stack => {
      options.assertExecutionCurrent = replaced;
      await stack.apply(Effect.suspend(() => { evaluated = true; return f.desired('one'); }));
    })).rejects.toBe(expired);
    expect(evaluated).toBe(true); expect(replaced).not.toHaveBeenCalled();
    expect(f.observedPrograms).toEqual([]); expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('does not turn a completed provider effect into success after execution expiry and still permits owned cleanup', async () => {
  const f = await fixture(), expired = new Error('NEUTRAL_POST_EFFECT_ATTEMPT_EXPIRED');
  const executionCurrent = async () => { if (f.alive.size) throw expired; };
  try {
    await expect(withConfiguredApplicationAlchemyStack({ ...f.options, assertExecutionCurrent: executionCurrent }, async stack => {
      await expect(stack.apply(f.desired('one'))).rejects.toBe(expired);
      expect(f.alive.size).toBe(2);
      await expect(stack.destroy()).resolves.toBeUndefined();
      expect(f.alive.size).toBe(0);
    })).rejects.toBe(expired);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('reproves the original lease after an awaited execution guard before evaluating the program', async () => {
  const f = await fixture(), lost = new Error('NEUTRAL_LEASE_LOST_DURING_ATTEMPT_CHECK');
  let loseOnCheck = false, evaluated = false;
  const executionCurrent = async () => { if (loseOnCheck) f.options.assertCurrent.mockRejectedValue(lost); };
  try {
    await expect(withConfiguredApplicationAlchemyStack({ ...f.options, assertExecutionCurrent: executionCurrent }, async stack => {
      loseOnCheck = true;
      await stack.apply(Effect.suspend(() => { evaluated = true; return f.desired('one'); }));
    })).rejects.toBe(lost);
    expect(evaluated).toBe(false); expect(f.observedPrograms).toEqual([]); expect(f.alive.size).toBe(0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
