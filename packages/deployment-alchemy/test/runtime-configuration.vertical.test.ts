import { registerApplicationFailureDiagnostic, registerApplicationRecoveryFailureDiagnostic, inheritApplicationFirstFailureDiagnostic, applicationCombinedFailure, applicationReaggregateFailure } from '../src/application-failure-diagnostics.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdoptPolicy } from 'alchemy/AdoptPolicy';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { dual } from 'alchemy/Local/ProviderLayer';
import * as Provider from 'alchemy/Provider';
import { Resource } from 'alchemy/Resource';
import { Stack } from 'alchemy/Stack';
import { State } from 'alchemy/State/State';
import * as Config from 'effect/Config';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { expect, it, vi } from 'vitest';

const ambient = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider: ambient.load }));
// Keep these source-only configuration controls out of the working directory
// and every profile/credential file. This replaces only context initialization,
// not the maintained runtime composition, ConfigProvider or policy services.
vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, {
    dotAlchemy: 'inert-runtime-configuration', dev: false, adopt: false,
  }) };
});

import { applicationAlchemyRuntimeEffect, deployConfiguredApplicationAlchemyStack, runApplicationAlchemyEffect, withApplicationAlchemyRuntime } from '../src/runtime.js';
import { applicationAlchemyState } from '../src/state.js';

it('uses only supplied native execution configuration without invoking the ambient loader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-explicit-config-'));
  ambient.load.mockImplementation(() => { throw new Error('Ambient configuration must not be loaded'); });
  try {
    const state = applicationAlchemyState({ root });
    const value = await runApplicationAlchemyEffect(Config.string('ADMITTED_SETTING'), {
      state, configuration: ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'controlled-value' }),
    });
    expect(value).toBe('controlled-value');
    await expect(runApplicationAlchemyEffect(Config.string('MISSING_SETTING'), {
      state, configuration: ConfigProvider.fromUnknown({}),
    })).rejects.toThrow();
    expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves explicit legacy loader behavior when configuration has not been supplied', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-config-compatibility-'));
  ambient.load.mockClear();
  ambient.load.mockReturnValue(Effect.succeed(ConfigProvider.fromUnknown({ COMPATIBILITY_SETTING: 'fixture' })));
  try {
    expect(await runApplicationAlchemyEffect(Config.string('COMPATIBILITY_SETTING'), {
      state: applicationAlchemyState({ root }),
    })).toBe('fixture');
    expect(ambient.load).toHaveBeenCalledTimes(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('captures explicit configuration before lazy execution and cannot fall back to an ambient source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-config-capture-'));
  ambient.load.mockClear();
  ambient.load.mockImplementation(() => { throw new Error('Ambient configuration must not be loaded'); });
  try {
    const options: { state: ReturnType<typeof applicationAlchemyState>; configuration?: ConfigProvider.ConfigProvider } = {
      state: applicationAlchemyState({ root }),
      configuration: ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'original-source' }),
    };
    const prepared = applicationAlchemyRuntimeEffect(Config.string('ADMITTED_SETTING'), options);
    delete options.configuration;
    expect(await Effect.runPromise(prepared)).toBe('original-source');
    expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not substitute a later explicit provider for the captured configuration source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-config-replacement-'));
  ambient.load.mockClear();
  try {
    const options = { state: applicationAlchemyState({ root }),
      configuration: ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'original' }) };
    const prepared = applicationAlchemyRuntimeEffect(Config.string('ADMITTED_SETTING'), options);
    options.configuration = ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'replacement' });
    expect(await Effect.runPromise(prepared)).toBe('original');
    expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('captures provider mode, adoption policy and profile as one consistent execution envelope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-mode-capture-'));
  try {
    const options = { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}),
      dev: false, adopt: false, profile: 'admitted-profile' };
    const prepared = applicationAlchemyRuntimeEffect(Effect.gen(function* () {
      const context = yield* AlchemyContext;
      return { dev: context.dev, contextAdopt: context.adopt, adopt: yield* AdoptPolicy,
        profile: yield* Config.string('ALCHEMY_PROFILE') };
    }), options);
    options.dev = true; options.adopt = true; options.profile = 'replacement-profile';
    expect(await Effect.runPromise(prepared)).toEqual({ dev: false, contextAdopt: false, adopt: false,
      profile: 'admitted-profile' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains deliberate value rotation inside the selected live configuration provider', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-config-live-values-'));
  try {
    const values = { ADMITTED_SETTING: 'before' };
    const prepared = applicationAlchemyRuntimeEffect(Config.string('ADMITTED_SETTING'), {
      state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown(values),
    });
    values.ADMITTED_SETTING = 'after';
    expect(await Effect.runPromise(prepared)).toBe('after');
  } finally { await rm(root, { recursive: true, force: true }); }
});

interface ConfigurationFixture extends Resource<'Fixture.ConfiguredRuntime', { value: string }, { value: string; mode: string }> {}
const ConfigurationFixture = Resource<ConfigurationFixture>('Fixture.ConfiguredRuntime');

it('keeps awaited step resources alive in one configured operation scope and revokes the runner on retirement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operation-scope-'));
  let acquired = 0, closed = 0;
  let retiredRun: ((effect: Effect.Effect<number, unknown, unknown>) => Promise<number>) | undefined;
  const configuration = ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'scoped-setting' });
  ambient.load.mockClear();
  try {
    const value = await withApplicationAlchemyRuntime(async run => {
      retiredRun = run;
      const first = await run(Effect.acquireRelease(Effect.sync(() => ++acquired),
        () => Effect.sync(() => { closed += 1; })));
      expect(first).toBe(1); expect(closed).toBe(0);
      expect(await run(Config.string('ADMITTED_SETTING'))).toBe('scoped-setting');
      expect(closed).toBe(0);
      return await run(Effect.succeed(2));
    }, { state: applicationAlchemyState({ root }), configuration });
    expect(value).toBe(2); expect(acquired).toBe(1); expect(closed).toBe(1);
    if (!retiredRun) throw new Error('Expected captured runner');
    await expect(retiredRun(Effect.sync(() => ++acquired))).rejects.toThrow('ALCHEMY_OPERATION_RUNTIME_RETIRED');
    expect(acquired).toBe(1); expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('closes scoped resources when the operation fails and never retargets its captured configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operation-scope-failure-'));
  let closed = 0;
  ambient.load.mockClear();
  try {
    const options = { state: applicationAlchemyState({ root }),
      configuration: ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'original' }) };
    await expect(withApplicationAlchemyRuntime(async run => {
      options.configuration = ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'replacement' });
      await run(Effect.acquireRelease(Effect.void, () => Effect.sync(() => { closed += 1; })));
      expect(closed).toBe(0);
      expect(await run(Config.string('ADMITTED_SETTING'))).toBe('original');
      throw new Error('INERT_OPERATION_FAILURE');
    }, options)).rejects.toThrow('INERT_OPERATION_FAILURE');
    expect(closed).toBe(1); expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not disclose success or close its scope while an unawaited started step is unfinished', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operation-unawaited-'));
  let finish: (() => void) | undefined;
  const running = new Promise<void>(resolve => { finish = resolve; });
  let acquired = 0, closed = 0, settled = false;
  try {
    const result = withApplicationAlchemyRuntime(async run => {
      void run(Effect.gen(function* () {
        yield* Effect.acquireRelease(Effect.sync(() => { acquired += 1; }),
          () => Effect.sync(() => { closed += 1; }));
        yield* Effect.promise(() => running);
      })).catch(() => {});
      await Promise.resolve();
      return 'must-not-be-disclosed';
    }, { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}) });
    const assertion = expect(result.finally(() => { settled = true; })).rejects.toMatchObject({
      name: 'AggregateError', cause: { message: 'ALCHEMY_OPERATION_RUNTIME_UNAWAITED_STEPS' },
    });
    await vi.waitFor(() => expect(acquired).toBe(1));
    expect(settled).toBe(false); expect(closed).toBe(0);
    if (!finish) throw new Error('Expected controlled step completion');
    finish(); await assertion;
    expect(closed).toBe(1);
  } finally { finish?.(); await rm(root, { recursive: true, force: true }); }
});

it('preserves both operation and scoped retirement failures without selecting only one cause', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operation-retirement-failure-'));
  const operationFailure = new Error('INERT_OPERATION_FAILURE'), retirementFailure = new Error('INERT_RETIREMENT_FAILURE');
  try {
    await expect(withApplicationAlchemyRuntime(async run => {
      await run(Effect.acquireRelease(Effect.void, () => Effect.die(retirementFailure)));
      throw operationFailure;
    }, { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}) }))
      .rejects.toMatchObject({ name: 'AggregateError', errors: expect.arrayContaining([operationFailure, retirementFailure]) });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([undefined, null, false])('retains a falsy operation failure (%s) alongside scoped retirement failure', async operationFailure => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operation-falsy-retirement-'));
  const retirementFailure = new Error('INERT_RETIREMENT_FAILURE');
  try {
    await expect(withApplicationAlchemyRuntime(async run => {
      await run(Effect.acquireRelease(Effect.void, () => Effect.die(retirementFailure)));
      throw operationFailure;
    }, { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}) }))
      .rejects.toMatchObject({ name: 'AggregateError', cause: operationFailure,
        errors: expect.arrayContaining([operationFailure, retirementFailure]) });
  } finally { await rm(root, { recursive: true, force: true }); }
});
function configurationFixtureProvider(mode: string) {
  return Provider.succeed(ConfigurationFixture, {
    list: () => Effect.succeed([]), diff: () => Effect.undefined,
    reconcile: ({ news }) => Effect.succeed({ value: news.value, mode }),
    delete: () => Effect.void,
  });
}

it('applies a real Alchemy stack without reloading ambient configuration after API admission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-configured-stack-'));
  ambient.load.mockClear();
  ambient.load.mockImplementation(() => { throw new Error('Nested ambient configuration must not be loaded'); });
  try {
    const state = applicationAlchemyState({ root });
    const result = await runApplicationAlchemyEffect(deployConfiguredApplicationAlchemyStack({
      stack: Stack('configured-runtime-fixture', { providers: configurationFixtureProvider('live'), state },
        Effect.gen(function* () {
          const value = yield* Config.string('ADMITTED_SETTING');
          const resource = yield* ConfigurationFixture('result', { value });
          return { resource };
        })),
      stage: 'resources',
    }), { state, configuration: ConfigProvider.fromUnknown({ ADMITTED_SETTING: 'admitted-value' }) });
    expect(result.resource).toEqual({ value: 'admitted-value', mode: 'live' });
    expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves the captured local mode through real Alchemy provider selection and apply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-configured-mode-'));
  ambient.load.mockClear();
  ambient.load.mockImplementation(() => { throw new Error('Nested ambient configuration must not be loaded'); });
  try {
    const state = applicationAlchemyState({ root });
    const options = { state, configuration: ConfigProvider.fromUnknown({}), dev: true };
    const prepared = applicationAlchemyRuntimeEffect(deployConfiguredApplicationAlchemyStack({
      stack: Stack('configured-mode-fixture', { providers: dual(ConfigurationFixture, {
        live: () => configurationFixtureProvider('live'), local: () => configurationFixtureProvider('local'),
      }), state }, ConfigurationFixture('result', { value: 'fixture' })),
      stage: 'resources',
    }), options);
    options.dev = false;
    expect(await Effect.runPromise(prepared)).toEqual({ value: 'fixture', mode: 'local' });
    expect(ambient.load).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('publishes the registered primary resource separately from two actual scope retirement failures without projecting messages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-structured-runtime-failure-'));
  const primary = new Error('postgres://user:secret@private.invalid/db');
  const left = Object.assign(new Error('Authorization: Bearer private-token'), { code: 'EPERM' });
  const right = new Error('KEY=private-value');
  registerApplicationFailureDiagnostic(primary, { class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT',
    resourceId: 'runtime:http:provider.neutral-host', phase: 'readiness', pid: 123, lastHttpStatus: 503,
    readiness: Object.freeze({ pendingRemoteDependencyCount: 1 }) });
  registerApplicationFailureDiagnostic(left, { class: 'Error', code: 'APPLICATION_PROCESS_RETIREMENT_FAILED',
    resourceId: 'runtime:reactive:gateway.neutral', phase: 'retirement', pid: 124, errno: 'EPERM' });
  try {
    let caught: unknown;
    try {
      await withApplicationAlchemyRuntime(async run => {
        await run(Effect.acquireRelease(Effect.void, () => Effect.die(left)));
        await run(Effect.acquireRelease(Effect.void, () => Effect.die(right)));
        throw primary;
      }, { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}) });
    } catch (cause) { caught = cause; }
    expect(caught).toMatchObject({ cause: primary,
      primaryFailure: { class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', resourceId: 'runtime:http:provider.neutral-host', lastHttpStatus: 503 },
      operationFailures: [{ class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT' }],
      retirementFailures: expect.arrayContaining([{ class: 'Error' }, { class: 'Error', code: 'APPLICATION_PROCESS_RETIREMENT_FAILED', errno: 'EPERM',
        resourceId: 'runtime:reactive:gateway.neutral', phase: 'retirement', pid: 124 }]), failureDiagnosticsTruncated: false });
    if (!(caught instanceof AggregateError)) throw new Error('Missing actual scope aggregate');
    expect(caught.cause).toBe(primary); expect(caught.errors).toEqual(expect.arrayContaining([primary, left, right]));
    const publicFields = JSON.stringify(caught);
    for (const secret of ['postgres://', 'secret', 'private-token', 'private-value', 'Authorization']) expect(publicFields).not.toContain(secret);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not invent an operation failure when a successful body only fails during actual scope retirement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-retirement-only-'));
  const retirement = new Error('private-cleanup-message');
  try {
    await expect(withApplicationAlchemyRuntime(async run => {
      await run(Effect.acquireRelease(Effect.void, () => Effect.die(retirement))); return 'completed-body';
    }, { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}) }))
      .rejects.toMatchObject({ primaryFailure: null, operationFailures: [], retirementFailures: [{ class: 'Error' }] });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps parallel apply failures in the operation group and does not infer cleanup from their array positions', () => {
  const left = new Error('private-left'), right = new Error('private-right');
  const result = applicationCombinedFailure([left, right], [], 'Neutral parallel apply failure');
  expect(result).toMatchObject({ cause: left, errors: [left, right], operationFailures: [{ class: 'Error' }, { class: 'Error' }], retirementFailures: [] });
});

it('bounds summary traversal, avoids getters and cycles, and never projects unregistered codes or message values', () => {
  let reads = 0;
  const hostile = Object.create(null);
  Object.defineProperties(hostile, { cause: { get() { reads++; throw new Error('private-getter'); } },
    message: { get() { reads++; throw new Error('private-message'); } }, code: { value: 'PRIVATE_SECRET_CODE' }, errors: { value: [hostile] } });
  const result = applicationCombinedFailure([hostile], [new Error('private-retirement')], 'Neutral observed failure');
  expect(reads).toBe(0); expect(result).toMatchObject({ primaryFailure: { class: 'non-error' }, retirementFailures: [{ class: 'Error' }] });
  expect(JSON.stringify(result)).not.toContain('PRIVATE_SECRET_CODE');
  const many = applicationCombinedFailure(Array.from({ length: 40 }, () => new Error('private')), [], 'Neutral bounded failure');
  expect(many).toMatchObject({ operationFailures: expect.any(Array), failureDiagnosticsTruncated: true });
  const values = Object.getOwnPropertyDescriptor(many, 'operationFailures')?.value;
  expect(values).toHaveLength(16);
});


it('does not reuse a raw Error previous retirement grouping as a later operation origin', () => {
  const reused = new Error('private-reused');
  expect(applicationCombinedFailure([], [reused], 'Earlier cleanup')).toBe(reused);
  const later = applicationCombinedFailure([reused], [new Error('later cleanup')], 'Later operation');
  expect(later).toMatchObject({ primaryFailure: { class: 'Error' }, operationFailures: [{ class: 'Error' }], retirementFailures: [{ class: 'Error' }] });
});


it('labels a runtime initialization failure unclassified when no body outcome established its origin', async () => {
  const failure = new Error('private-platform-initialization'); let entered = false;
  await expect(withApplicationAlchemyRuntime(async () => { entered = true; return 'unreachable'; }, {
    state: Layer.effect(State, Effect.die(failure)), configuration: ConfigProvider.fromUnknown({}),
  })).rejects.toMatchObject({ primaryFailure: null, operationFailures: [], retirementFailures: [], unclassifiedFailures: [{ class: 'Error' }] });
  expect(entered).toBe(false);
});


it('retains a revoked proxy cause instead of letting diagnostic inspection replace the failure', () => {
  const proxy = Proxy.revocable([], {}); proxy.revoke();
  const original = { errors: proxy.proxy };
  const result = applicationCombinedFailure([original], [new Error('private cleanup')], 'Neutral inaccessible cause');
  if (!(result instanceof AggregateError)) throw new Error('Missing bounded aggregate');
  expect(result.cause).toBe(original);
  expect(Object.getOwnPropertyDescriptor(result, 'primaryFailure')?.value).toEqual({ class: 'unavailable' });
  expect(Object.getOwnPropertyDescriptor(result, 'retirementFailures')?.value).toEqual([{ class: 'Error' }]);
});


it('prefers a readiness operation over an earlier body-origin retirement diagnostic', () => {
  const cleanup = new Error('private cleanup'), primary = new Error('private operation');
  registerApplicationFailureDiagnostic(cleanup, { class: 'Error', code: 'APPLICATION_PROCESS_RETIREMENT_FAILED', phase: 'retirement', resourceId: 'neutral-cleanup' });
  registerApplicationFailureDiagnostic(primary, { class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', phase: 'readiness', resourceId: 'neutral-primary' });
  const result = applicationCombinedFailure([cleanup, primary], [], 'Neutral parallel body failure');
  expect(result).toMatchObject({ cause: cleanup, primaryFailure: { phase: 'readiness', resourceId: 'neutral-primary' },
    operationFailures: [{ phase: 'retirement' }, { phase: 'readiness' }], retirementFailures: [] });
  expect(Object.getOwnPropertyDescriptor(applicationCombinedFailure([cleanup], [], 'Only body cleanup'), 'primaryFailure')?.value).toBeNull();
});


it('carries a single retirement-only error through an owned wrapper without making it an operation primary', () => {
  const first = new Error('private first release'), second = new Error('private second release');
  const inner = applicationCombinedFailure([], [first], 'Inner retirement'); expect(inner).toBe(first);
  const outer = applicationReaggregateFailure([inner], [second], 'Outer owned wrapper');
  expect(outer).toMatchObject({ cause: first, errors: [first, second], primaryFailure: null,
    operationFailures: [], retirementFailures: [{ class: 'Error' }, { class: 'Error' }] });
});

it('recovery context preserves the first registered process check without exposing exception text', async () => {
  const original = Object.freeze(new Error('NEUTRAL_PRIVATE_EXCEPTION_TEXT'));
  registerApplicationFailureDiagnostic(original, { class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', phase: 'readiness', resourceId: 'neutral-worker' });
  const wrapper = new Error('neutral wrapper', { cause: original });
  registerApplicationRecoveryFailureDiagnostic(wrapper, { phase: 'recovery-apply', check: 'stack-recovery-apply', elapsedMs: 123 });
  registerApplicationRecoveryFailureDiagnostic(wrapper, { phase: 'post-providers', check: 'provider-readiness', elapsedMs: 456 });
  const result = applicationReaggregateFailure([wrapper], [], 'neutral');
  expect(result).toBe(wrapper);
  expect(result).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', resourceId: 'neutral-worker',
    recovery: { phase: 'recovery-apply', check: 'process-readiness', resourceId: 'neutral-worker', elapsedMs: 123 } } });
  expect(JSON.stringify(Reflect.get(Object(result), 'primaryFailure'))).not.toContain('NEUTRAL_PRIVATE');
});

it('reused exception objects retain their first frontier and inherited operation label', () => {
  const reused = new Error('neutral reused exception');
  registerApplicationFailureDiagnostic(reused, { class: 'Error', code: 'JETSTREAM_STREAM_REQUEST_FAILED', reason: 'stream-info' });
  registerApplicationFailureDiagnostic(reused, { class: 'Error', code: 'JETSTREAM_STREAM_REQUEST_FAILED', reason: 'stream-delete' });
  registerApplicationRecoveryFailureDiagnostic(reused, { phase: 'providers', check: 'provider-readiness', elapsedMs: 7 });
  registerApplicationRecoveryFailureDiagnostic(reused, { phase: 'http-readiness', check: 'process-readiness', elapsedMs: 19 });
  expect(applicationReaggregateFailure([reused], [], 'neutral')).toMatchObject({ primaryFailure: {
    reason: 'stream-info', recovery: { phase: 'providers', check: 'stream-info', elapsedMs: 7 } } });
  const close = new Error('neutral reused close');
  registerApplicationFailureDiagnostic(close, { class: 'Error', code: 'JETSTREAM_STREAM_REQUEST_FAILED', reason: 'connection-close' });
  inheritApplicationFirstFailureDiagnostic(close, reused);
  registerApplicationFailureDiagnostic(close, { class: 'Error', code: 'JETSTREAM_STREAM_REQUEST_FAILED', reason: 'manager-open' });
  expect(applicationReaggregateFailure([close], [], 'neutral')).toMatchObject({ primaryFailure: {
    reason: 'stream-info', recovery: { phase: 'providers', check: 'stream-info', elapsedMs: 7 } } });
});
