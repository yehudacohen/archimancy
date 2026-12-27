import { applicationFailureObservation } from '../src/operation-failure.js';
import { applicationReaggregateFailure, registerApplicationRecoveryFailureDiagnostic } from '../src/application-failure-diagnostics.js';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { inspect, promisify } from 'node:util';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import type { Input } from 'alchemy/Input';
import type { Plan } from 'alchemy/Plan';
import { applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import type { ApplicationProviderNode } from '@archimancy/core';
import { applicationExternalRuntimeEnvironment, compileApplicationImplementationExecutionRequirements } from '@archimancy/deployment-compiler/implementation-contributions';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import { emitGeneratedApplicationReactive } from '../../compiler/src/application-reactive/index.js';
import { expect, it, vi } from 'vitest';

interface RealCloseGate {
  countedSource?: string;
  spawnCount?: number;
  disabled?: boolean;
  targetExecutable?: string;
  targetSource?: string;
  observationFailure?: boolean;
  originalPid?: number;
  heldClose?: () => void;
}
const realCloseGate = vi.hoisted<RealCloseGate>(() => ({}));
vi.mock('../src/application-failure-diagnostics.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/application-failure-diagnostics.js')>();
  return { ...actual, updateApplicationFailureStartupObservation: (...args: Parameters<typeof actual.updateApplicationFailureStartupObservation>) => {
    if (realCloseGate.observationFailure) throw new Error('NEUTRAL_OBSERVER_FAILURE');
    return actual.updateApplicationFailureStartupObservation(...args);
  } };
});
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  // This delegates to the actual spawn and retains its exact child/PID. Only
  // this test's specific authored source can pause its actual close event.
  const spawn = (...args: Parameters<typeof actual.spawn>) => {
    if (realCloseGate.countedSource && Array.isArray(args[1]) && args[1].includes(realCloseGate.countedSource)) realCloseGate.spawnCount = (realCloseGate.spawnCount ?? 0) + 1;
    const child = actual.spawn(...args);
    if (realCloseGate.disabled || args[0] !== realCloseGate.targetExecutable || !Array.isArray(args[1])
      || !args[1].includes(realCloseGate.targetSource ?? '')) return child;
    // Arm once: a genuine Alchemy replacement must retain normal close events.
    delete realCloseGate.targetSource;
    const originalEmit = child.emit;
    let held = false;
    child.emit = (event: string | symbol, ...eventArgs: unknown[]): boolean => {
      if (event === 'close' && !held && !realCloseGate.disabled) {
        held = true;
        if (child.pid !== undefined) realCloseGate.originalPid = child.pid;
        realCloseGate.heldClose = () => {
          delete realCloseGate.heldClose;
          Reflect.apply(originalEmit, child, [event, ...eventArgs]);
        };
        return true;
      }
      return Reflect.apply(originalEmit, child, [event, ...eventArgs]);
    };
    return child;
  };
  return { ...actual, spawn };
});

vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const original = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports.
  const layer = await import('effect/Layer');
  return { ...original, AlchemyContextLive: layer.succeed(original.AlchemyContext, {
    dotAlchemy: 'application-process-fixture', dev: true, adopt: false,
  }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider: () => {
  throw new Error('Application process must not load ambient configuration');
} }));

import { ApplicationProcess, applicationProcessProvider, applicationProcessesFromCompiledRuntime, applicationProcessSecretValues,
  type ApplicationProcessProps } from '../src/application-process-resource.js';
import * as Redacted from 'effect/Redacted';
import { allocateApplicationProcessHttpPort, listenerCheckHeaderName } from '../src/application-process-http-listener.js';
import { selectApplicationProcessRollout } from '../src/application-process-rollout.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { applicationAlchemyState } from '../src/state.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';

const originalFetch = globalThis.fetch;

it('projects the same Local identity into package and application gateways and starts both Ready', async () => {
  const f = await fixture();
  // One controlled listener serves the CRD read and the selected identity's health endpoints.
  const resource = createHttpServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
  });
  const resourceReady = new Promise<void>((resolve, reject) => {
    resource.once('error', reject);
    resource.listen(0, '127.0.0.1', resolve);
  });
  const entrypoint = new URL('./fixtures/package-gateway-application.ts', import.meta.url).pathname;
  vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'wrong-ambient-application');
  try {
    await resourceReady;
    const resourceAddress = resource.address();
    if (!resourceAddress || typeof resourceAddress === 'string') throw new Error('Missing fixture resource port');
    const resourceUrl = `http://127.0.0.1:${resourceAddress.port}`;
    const configuration: Readonly<Record<string, string>> = { NEUTRAL_IDENTITY_ISSUER: resourceUrl,
      NEUTRAL_IDENTITY_PUBLIC: resourceUrl, NEUTRAL_IDENTITY_ADMIN: resourceUrl };
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', configuration });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const { graph, selectedImplementationPlan: plan } = discovered.value;
    if (!plan) throw new Error('Missing selected fixture plan');
    const externalConfiguration = plan.implementations.flatMap(implementation => {
      const declared = applicationExternalRuntimeEnvironment(implementation);
      return declared ? [{ implementationId: implementation.id, environment: declared.map(slot => ({ name: slot.name,
        value: slot.source.kind === 'literal' ? slot.source.value : configuration[slot.source.reference] ?? slot.source.default ?? '' })) }] : [];
    });
    expect(externalConfiguration).toHaveLength(1);
    const proof = compileApplicationImplementationExecutionRequirements(plan, []);
    const authority = new Map([
      ['gateway.application-identity', 'identity-provider'],
      ['gateway.package-identity', 'application-callback'],
    ]);
    for (const [id, authenticationOrigin] of authority) {
      expect(graph.nodes.find(node => node.id === id)).toMatchObject({ visibility: 'internal', authenticationOrigin });
    }
    const gateways = await emitGeneratedApplicationReactive({
      graph, entrypoint, outDir: join(f.root, 'generated'), executionTarget: 'local',
    });
    expect(gateways.map(gateway => gateway.nodeId).sort()).toEqual([...authority.keys()]);
    const sha256 = (value: string): value is `sha256:${string}` => /^sha256:[a-f0-9]{64}$/u.test(value);
    const artifacts = gateways.map((gateway): ApplicationRuntimeArtifact => {
      if (!sha256(gateway.digest)) throw new Error(`Gateway ${gateway.nodeId} has no sha256 artifact digest`);
      return {
        nodeId: gateway.nodeId, name: gateway.name, role: 'reactive', source: gateway.sourcePath, digest: gateway.digest,
        // Internal gateways execute their own node and its queries, as the pipeline records.
        executionNodeIds: gateway.executionNodeIds ?? [gateway.nodeId, ...graph.nodes.flatMap(node =>
          node.id === gateway.nodeId && node.kind === 'gateway' ? node.queries.map(query => query.nodeId) : [])].sort(),
        databaseConsumerNodeIds: gateway.databaseConsumerNodeIds ?? [],
        frameworkCredentials: gateway.frameworkCredentials,
        ...(gateway.requiredNativeEnvironment ? { requiredNativeEnvironment: gateway.requiredNativeEnvironment } : {}),
        readiness: { path: '/ready', port: 8080 },
      };
    });
    const ports = [];
    for (const artifact of artifacts) {
      ports.push({ artifactId: applicationRuntimeArtifactId(artifact), port: await allocateApplicationProcessHttpPort() });
    }
    const compiled = compileLocalRuntimeWorkloadContributions({
      graph, plan, requirements: proof.artifact, requirementsDigest: proof.digest, artifacts, ports,
      executable: process.execPath, cwd: f.root, externalConfiguration,
    });
    const declared = compiled.processes.find(process => process.artifact.nodeId === 'gateway.application-identity');
    const packaged = compiled.processes.find(process => process.artifact.nodeId === 'gateway.package-identity');
    if (!declared || !packaged) throw new Error('Missing exact Local gateway projection');
    expect(packaged.props.environmentNames).toEqual(declared.props.environmentNames);
    expect(packaged.props.sensitiveEnvironmentNames).toEqual(declared.props.sensitiveEnvironmentNames);
    expect(packaged.configuration).toEqual(declared.configuration);
    expect(packaged.dependencyNodeIds).toEqual(declared.dependencyNodeIds);
    expect(packaged.props.environmentNames).toEqual(expect.arrayContaining([
      'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'ARCHIMANCY_ORY_KRATOS_ISSUER',
    ]));
    const environment = createLocalApplicationEnvironment(new Map());
    environment.select(compiled);
    const [declaredEnvironment, packageEnvironment] = await Promise.all([
      environment.resolve(declared.props), environment.resolve(packaged.props),
    ]);
    const portNames = new Set(['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT']);
    for (const name of declared.props.environmentNames) {
      // Compare the complete projection without logging signing keys on failure.
      if (portNames.has(name)) {
        expect(declaredEnvironment[name]).toBe(new URL(declared.props.healthUrl).port);
        expect(packageEnvironment[name]).toBe(new URL(packaged.props.healthUrl).port);
      } else expect(packageEnvironment[name] === declaredEnvironment[name], name).toBe(true);
    }
    const projections = new Map([[declared.props.configurationDigest, declaredEnvironment],
      [packaged.props.configurationDigest, packageEnvironment]]);
    const providers = applicationProcessProvider({
      assertCurrent: f.assertCurrent, applicationName: graph.metadata.name, environment: async props => ({
        ...projections.get(props.configurationDigest),
        // The neutral CRD query uses a controlled Local resource listener.
        ARCHIMANCY_LOCAL_RESOURCE_URL: resourceUrl,
      }),
    });
    await withConfiguredApplicationAlchemyStack({ ...f.options, providers }, async stack => {
      const running = await stack.apply(Effect.all(Object.fromEntries([declared, packaged].map(({ nodeId, props }) => [
        nodeId, ApplicationProcess(nodeId, { ...props, environmentNames: [...props.environmentNames, 'ARCHIMANCY_LOCAL_RESOURCE_URL'] }),
      ]))));
      for (const process of Object.values(running)) {
        expect(process.pid).toBeGreaterThan(0);
        expect(await (await fetch(process.healthUrl)).json()).toMatchObject({ ready: true });
      }
    });
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>(resolve => resource.close(() => resolve()));
    await rm(f.root, { recursive: true, force: true });
  }
}, 120_000);

const acknowledgeListener = `const check = process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK;
    if (check && _request.headers[${JSON.stringify(listenerCheckHeaderName)}] === check) response.setHeader(${JSON.stringify(listenerCheckHeaderName)}, check);`;

const serverSource = `
  const http = require('node:http');
  const server = http.createServer((_request, response) => {
    ${acknowledgeListener}
    response.statusCode = process.env.READY === 'yes' ? 200 : 503;
    response.end(JSON.stringify({ pid: process.pid, revision: process.env.REVISION,
      argument: process.argv[1], ambient: Boolean(process.env.ARCHIMANCY_INERT_HOST_ONLY) }));
  });
  server.listen(Number(process.env.PORT), '127.0.0.1');
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

async function fixture(ready = true, diagnostic?: Parameters<typeof applicationProcessProvider>[0]['diagnostic'],
  redactedValues?: Parameters<typeof applicationProcessProvider>[0]['redactedValues'],
  startupFailure?: Parameters<typeof applicationProcessProvider>[0]['startupFailure'],
  startup?: Partial<Pick<Parameters<typeof applicationProcessProvider>[0], 'startupHostPolicy' | 'workloadCount' | 'assertCurrent'
    | 'assertRetirementCurrent' | 'stageListenerHandoff' | 'listenerReplacement'>>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-managed-process-')));
  const port = await allocateApplicationProcessHttpPort();
  const assertCurrent = vi.fn(async () => {});
  const environment = vi.fn(async (props: ApplicationProcessProps) => ({
    PORT: String(port), REVISION: props.configurationDigest, READY: ready ? 'yes' : 'no',
  }));
  const providers = applicationProcessProvider({ assertCurrent, environment, ...startup, ...(startupFailure ? { startupFailure } : {}), ...(diagnostic ? { diagnostic } : {}),
    ...(redactedValues ? { redactedValues } : {}) });
  const options = { name: 'managed-process-fixture', stage: 'local', providers,
    runtime: { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}), dev: true },
    assertCurrent,
  };
  const props = (revision: string): ApplicationProcessProps => ({
    executable: process.execPath, args: ['-e', serverSource, 'literal argument with spaces'], cwd: root,
    configurationDigest: `sha256:${revision.repeat(64)}`, environmentNames: ['PORT', 'REVISION', 'READY'], sensitiveEnvironmentNames: [],
    healthUrl: `http://127.0.0.1:${port}/health`, startupTimeoutMs: ready ? 10_000 : 250,
  });
  const desired = (revision: string) => Effect.gen(function* () {
    return yield* ApplicationProcess('application', props(revision));
  });
  return { root, options, props, desired, environment, assertCurrent };
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    throw error;
  }
}

async function exited(pid: number): Promise<void> {
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000, interval: 25 });
}

async function retireFixtureGroup(pid: number, kill: typeof process.kill): Promise<void> {
  // Test-owned exact group only. EPERM after SIGTERM may be a reaping interval;
  // neither that error nor PID presence is a terminal/absence receipt.
  try { kill(-pid, 'SIGKILL'); }
  catch (cause) { if (!(cause instanceof Error) || !['EPERM', 'ESRCH'].includes(String(Reflect.get(cause, 'code')))) throw cause; }
  await vi.waitFor(() => {
    let absent = false;
    try { kill(-pid, 0); } catch (cause) { absent = cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH'; }
    expect(absent).toBe(true);
  }, { timeout: 5_000, interval: 25 });
  await exited(pid);
}

function startupFailures(value: unknown, seen = new Set<object>()): object[] {
  if (!value || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  const own = (key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
  const code = own('code');
  return [ ...(typeof code === 'string' ? [value] : []),
    ...(Array.isArray(value) ? value.flatMap(item => startupFailures(item, seen))
      : ['cause', 'errors', 'failures', 'reasons', 'error', 'defect'].flatMap(key => startupFailures(own(key), seen))) ];
}
function startupCodes(value: unknown): unknown[] {
  return startupFailures(value).map(failure => Object.getOwnPropertyDescriptor(failure, 'code')?.value);
}

it('runs exact arguments and isolated slots, and reconciles update/crash/removal in one Alchemy registry', async () => {
  const f = await fixture();
  const previous = process.env.ARCHIMANCY_INERT_HOST_ONLY;
  process.env.ARCHIMANCY_INERT_HOST_ONLY = 'inert-host-fixture';
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const first = await stack.apply(f.desired('a'));
      expect(await (await fetch(first.healthUrl)).json()).toEqual({ pid: first.pid,
        revision: first.configurationDigest, argument: 'literal argument with spaces', ambient: false });
      expect(await stack.apply(f.desired('a'))).toEqual(first);
      const updated = await stack.apply(f.desired('b'));
      expect(updated.pid).not.toBe(first.pid);
      await exited(first.pid);
      expect((await (await fetch(updated.healthUrl)).json()).revision).toBe(updated.configurationDigest);
      process.kill(updated.pid, 'SIGTERM');
      await exited(updated.pid);
      const recovered = await stack.apply(f.desired('b'));
      expect(recovered.pid).not.toBe(updated.pid);
      expect(alive(recovered.pid)).toBe(true);
      await stack.apply(Effect.succeed({}));
      await exited(recovered.pid);
    });
  } finally {
    if (previous === undefined) delete process.env.ARCHIMANCY_INERT_HOST_ONLY;
    else process.env.ARCHIMANCY_INERT_HOST_ONLY = previous;
    await rm(f.root, { recursive: true, force: true });
  }
});

it('awaits process shutdown when the API-owned provider scope closes', async () => {
  const f = await fixture();
  try {
    const output = await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const result = await stack.apply(f.desired('a'));
      expect(alive(result.pid)).toBe(true);
      return result;
    });
    expect(alive(output.pid)).toBe(false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('fails readiness with a bounded deadline and closes the acquired process', async () => {
  const f = await fixture(false);
  let pid: number | undefined;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    const response = await originalFetch(...args);
    const output = await response.clone().json();
    pid = output.pid;
    return response;
  });
  try {
    let failure: unknown;
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(f.desired('a')))
      .catch(cause => { failure = cause; throw cause; }))
      .rejects.toThrow('APPLICATION_PROCESS_READINESS_TIMEOUT');
    expect(startupCodes(failure)).toContain('APPLICATION_PROCESS_READINESS_TIMEOUT');
    const details = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
    expect(details).toMatchObject({ phase: 'readiness', startupPhase: 'health-probe-responded', startupTimeoutMs: 250, workloadId: 'application', lastHttpStatus: 503, exitCode: null, signal: null, readiness: { state: 'not-json' } });
    expect(details && Reflect.get(details, 'readinessAttempts')).toBeGreaterThan(0);
    // A final probe can time out after an earlier completed 503; pin both observations.
    const outcome = details && Reflect.get(details, 'lastProbeOutcome');
    expect(['http-response', 'no-response']).toContain(outcome);
    expect(details && Reflect.get(details, 'reason')).toBe(outcome === 'no-response' ? 'probe-unavailable' : 'http-not-ready');
    expect(details && Object.keys(details).sort()).toEqual(['childSpawnedAtUnixMs', 'code', 'configuredStartupTimeoutMs', 'exitCode', 'firstPrimaryHttpResponseAtUnixMs', 'lastHttpStatus', 'lastHttpStatusAgeMs', 'lastHttpStatusCheckIndex', 'lastHttpStatusCheckKind', 'lastHttpStatusCheckUsesBearer', 'lastProbeOutcome', 'lastReadinessCheckIndex', 'lastReadinessCheckKind', 'lastReadinessCheckUsesBearer', 'maximumConcurrentStarts', 'phase', 'pid', 'readiness', 'readinessAttempts', 'readinessDeadlineAtUnixMs', 'readinessElapsedMs', 'readinessStartedAtUnixMs', 'reason', 'signal', 'startupAdmittedAtUnixMs', 'startupBatchCount', 'startupPhase', 'startupQueueElapsedMs', 'startupQueueTimeoutMs', 'startupQueuedAtUnixMs', 'startupTimeoutMs', 'workloadCount', 'workloadId', 'primaryFailure', 'operationFailures', 'retirementFailures', 'unclassifiedFailures', 'failureDiagnosticsTruncated'].sort());

    if (pid === undefined) throw new Error('Fixture never reached the real readiness endpoint');
    expect(alive(pid)).toBe(false);
  } finally { fetchSpy.mockRestore(); await rm(f.root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'darwin')('retains the first private Darwin probe error through the owning startup deadline', async () => {
  const f = await fixture(false);
  const endpoint = new URL(f.props('a').healthUrl);
  const trap = (stackMarker: string) => {
    const cause = Object.assign(new Error(`connect EINVAL 127.0.0.1:${endpoint.port} - Local (0.0.0.0:${endpoint.port})`),
      { code: 'EINVAL', syscall: 'connect', address: '127.0.0.1', port: Number(endpoint.port) });
    cause.stack = stackMarker;
    return new TypeError('fetch failed', { cause });
  };
  const first = trap('NEUTRAL_PRIVATE_FIRST_STACK'), later = trap('NEUTRAL_PRIVATE_LATER_STACK');
  let attempts = 0;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw ++attempts === 1 ? first : later; });
  try {
    let failure: unknown;
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(f.desired('a')))
      .catch(cause => { failure = cause; throw cause; })).rejects.toThrow('APPLICATION_PROCESS_READINESS_TIMEOUT');
    expect(attempts).toBeGreaterThan(1);
    const deadline = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
    if (!deadline) throw new Error('Missing readiness deadline error');
    const retained = Object.getOwnPropertyDescriptor(deadline, 'privateReadinessTransportCause');
    expect(retained?.enumerable).toBe(false);
    expect(retained?.value).toBe(first);
    expect(Object.getOwnPropertyDescriptor(retained?.value, 'cause')?.value).toBe(first.cause);
    expect(inspect(failure)).not.toContain('NEUTRAL_PRIVATE_FIRST_STACK');
    expect(JSON.stringify(failure)).not.toContain('privateReadinessTransportCause');
    expect(failure).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', reason: 'probe-unavailable' } });
    const pid: unknown = Object.getOwnPropertyDescriptor(deadline, 'pid')?.value;
    if (typeof pid !== 'number') throw new Error('Missing neutral child identity');
    expect(alive(pid)).toBe(false);
  } finally { fetchSpy.mockRestore(); await rm(f.root, { recursive: true, force: true }); }
});

// typecast: Preserve the finite neutral health-fixture variants for their mode-specific assertions.
it.each(['pending', 'caught', 'http-error', 'gateway-error', 'frontier', 'frontier-try', 'frontier-poll', 'oversize', 'command', 'host-remote', 'host-local', 'host-object', 'host-named', 'host-legacy', 'host-refused', 'host-unknown'] as const)('classifies actual owned failed readiness body privately (%s) without accepting readiness', async mode => {
  const secret = 'neutral-private-health-value';
  const f = await fixture(false, undefined, () => ({ HEALTH_SECRET: secret }));
  const frontier = mode.startsWith('frontier');
  const waitPoint = mode === 'frontier-try' ? 'advisory-try-lock' : mode === 'frontier-poll' ? 'preparation-poll' : 'advisory-lock';
  const body = { ready: false, stopping: false, checkpoint: 0, processed: 0, deadLettered: 0, lastSuccessfulCycleAt: 0,
    ...(mode === 'caught' ? { lastError: 'neutral-health:' + secret } : {}),
    ...(mode === 'http-error' ? { initializationError: 'neutral-health:' + secret } : {}),
    ...(mode === 'gateway-error' ? { lastDependencyError: 'neutral-health:' + secret } : {}),
    ...(frontier ? { startupDependency: 'operation-authority', operationAuthorityPhase: 'catalog-stage', operationAuthorityWaitPoint: waitPoint, operationAuthorityWaitSinceUnixMs: 1000,
      pendingDependencies: ['search:private-member-name', 'identity', 'operation-authority', 'unknown:private-value'] } : {}),
    ...(['host-remote', 'host-local', 'host-object'].includes(mode) ? { localReady: mode !== 'host-local', objectStorageReady: mode !== 'host-object',
      remoteDependencyCount: 3, pendingRemoteDependencyCount: 2, firstPendingDependencyIndex: 1,
      dependencies: [{ name: 'neutral-remote', ready: false, error: secret }] } : {}),
    ...(mode === 'oversize' ? { ignored: 'x'.repeat(65_536) } : {}),
    ...(['host-named', 'host-legacy', 'host-refused', 'host-unknown'].includes(mode) ? { dependencies: [{ name: 'neutral-fast', ready: true,
      ...(mode === 'host-named' ? { targetNodeId: 'gateway.fast', targetWorkloadId: 'runtime:reactive:gateway.fast', lastHttpStatus: 200, observationAgeMs: 10 } : {}) },
      { name: 'neutral-slow', ready: false, ...(mode === 'host-named' ? { targetNodeId: 'gateway.slow', targetWorkloadId: 'runtime:reactive:gateway.slow', lastHttpStatus: 503, observationAgeMs: 15 } : {}),
        ...(mode === 'host-refused' ? { outcome: 'unavailable', probeFailureClass: 'refused', probePort: 42123, probePath: '/ready', probeHostClass: 'loopback', endpointSource: 'issued-environment' } : {}),
        ...(mode === 'host-unknown' ? { outcome: 'unavailable', probeFailureClass: secret, probePort: -1, probePath: '/private-value', probeHostClass: secret, endpointSource: secret } : {}),
        error: 'postgres://private:' + secret + '@private.invalid', baseUrl: 'http://private.invalid' }] } : {}),
    ...(mode === 'command' ? { startupDependency: 'PostgreSQL operation authority', startupAttempt: 1 } : {}), ignoredSecret: secret };
  const source = `const http = require('node:http'); const server = http.createServer((_req, res) => {
    res.writeHead(503, { 'content-type': 'application/json' }); res.end(${JSON.stringify(JSON.stringify(body))});
  }); server.listen(Number(process.env.PORT), '127.0.0.1'); process.on('SIGTERM', () => server.close(() => process.exit(0)));`;
  // This case tests response-body classification, not a 250ms cold-start race.
  // The test budget includes the 2s startup and existing 5s graceful-stop budget.
  const desired = Effect.gen(function* () { return yield* ApplicationProcess('neutral-health', { ...f.props('a'), args: ['-e', source], startupTimeoutMs: 2000 }); });
  let failure: unknown;
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired))
      .catch(cause => { failure = cause; throw cause; })).rejects.toThrow('APPLICATION_PROCESS_READINESS_TIMEOUT');
    const details = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
    if (!details) throw new Error('Missing real startup timeout');
    expect(details).toMatchObject({ workloadId: 'neutral-health', lastHttpStatus: 503, exitCode: null });
    const outcome = Reflect.get(details, 'lastProbeOutcome');
    expect(['http-response', 'no-response']).toContain(outcome);
    expect(Reflect.get(details, 'reason')).toBe(outcome === 'no-response' ? 'probe-unavailable' : 'http-not-ready');
    if (mode === 'oversize') expect(details).toMatchObject({ readiness: { state: 'oversize' } });
    else expect(details).toMatchObject({ readiness: { state: 'parsed', ready: false, stopping: false,
      checkpoint: 0, processed: 0, deadLettered: 0, lastSuccessfulCycleAt: 0, hasError: ['caught', 'http-error', 'gateway-error'].includes(mode),
      classification: mode === 'host-object' ? 'object-storage-pending' : mode === 'host-local' ? 'local-gateway-pending' : ['host-remote', 'host-named', 'host-legacy', 'host-refused', 'host-unknown'].includes(mode) ? 'remote-dependency-pending' : ['caught', 'http-error', 'gateway-error'].includes(mode) ? 'reported-cycle-error' : (mode === 'command' || frontier) ? 'startup-dependency-pending' : 'first-cycle-pending' } });
    if (['host-remote', 'host-local', 'host-object'].includes(mode)) expect(details).toMatchObject({ readiness: { localReady: mode !== 'host-local', objectStorageReady: mode !== 'host-object',
      remoteDependencyCount: 3, pendingRemoteDependencyCount: 2, firstPendingDependencyIndex: 1 } });
    if (['host-named', 'host-legacy', 'host-refused', 'host-unknown'].includes(mode)) {
      expect(details).toMatchObject({ readiness: { pendingRemoteDependencyCount: 1, remoteDependencyCount: 2, firstPendingDependencyIndex: 1, remoteDependencies: [
        { index: 0, name: 'neutral-fast', ready: true }, { index: 1, name: 'neutral-slow', ready: false },
      ] } });
      if (mode === 'host-named') expect(details).toMatchObject({ readiness: { remoteDependencies: [
        { targetNodeId: 'gateway.fast', targetWorkloadId: 'runtime:reactive:gateway.fast', lastHttpStatus: 200, observationAgeMs: 10, probeOutcome: 'http-response' },
        { targetNodeId: 'gateway.slow', targetWorkloadId: 'runtime:reactive:gateway.slow', lastHttpStatus: 503, observationAgeMs: 15, probeOutcome: 'http-response' },
      ] } });
      if (mode === 'host-legacy') expect(details).toMatchObject({ readiness: { remoteDependencies: [{ ready: true }, { probeOutcome: 'unavailable' }] } });
      if (mode === 'host-refused') expect(details).toMatchObject({ readiness: { remoteDependencies: [{ ready: true }, { probeFailureClass: 'refused', probePort: 42123, probePath: '/ready', probeHostClass: 'loopback', endpointSource: 'issued-environment' }] } });
      if (mode === 'host-unknown') {
        const readiness = Reflect.get(details, 'readiness'); const remote = Reflect.get(readiness, 'remoteDependencies');
        expect(remote[1]).not.toHaveProperty('probeFailureClass'); expect(remote[1]).not.toHaveProperty('probePort'); expect(remote[1]).not.toHaveProperty('probePath');
        expect(remote[1]).not.toHaveProperty('probeHostClass'); expect(remote[1]).not.toHaveProperty('endpointSource');
      }
      expect(JSON.stringify(details)).not.toContain('private.invalid');
    }
    const privateError = Object.getOwnPropertyDescriptor(details, 'privateReadinessError');
    if (['caught', 'http-error', 'gateway-error'].includes(mode)) {
      expect(privateError).toMatchObject({ value: 'neutral-health:[REDACTED]', enumerable: false });
      expect(Object.keys(details)).not.toContain('privateReadinessError');
    } else expect(privateError).toBeUndefined();
    expect(JSON.stringify(details)).not.toContain(secret);
    expect(JSON.stringify(details)).not.toContain('ignoredSecret');
    expect(JSON.stringify(details)).not.toContain('private-member-name');
    expect(JSON.stringify(details)).not.toContain('private-value');
    if (frontier) expect(details).toMatchObject({ readiness: { startupDependency: 'operation-authority',
      operationAuthorityPhase: 'catalog-stage', operationAuthorityWaitPoint: waitPoint, operationAuthorityWaitSinceUnixMs: 1000, pendingDependencies: 'identity,operation-authority,search' } });
    const pid: unknown = Object.getOwnPropertyDescriptor(details, 'pid')?.value;
    if (typeof pid !== 'number') throw new Error('Missing real child identity');
    expect(alive(pid)).toBe(false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 15_000);

it('does not swallow an authority loss after a successful readiness response', async () => {
  const f = await fixture();
  let revokeNext = false, pid: number | undefined;
  const lost = new Error('INERT_PROCESS_AUTHORITY_LOST');
  f.assertCurrent.mockImplementation(async () => { if (revokeNext) { revokeNext = false; throw lost; } });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    const response = await originalFetch(...args);
    if (response.ok) { pid = (await response.clone().json()).pid; revokeNext = true; }
    return response;
  });
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(f.desired('a'))))
      .rejects.toThrow('INERT_PROCESS_AUTHORITY_LOST');
    if (pid === undefined) throw new Error('Fixture never reached successful readiness');
    expect(alive(pid)).toBe(false);
  } finally { fetchSpy.mockRestore(); await rm(f.root, { recursive: true, force: true }); }
});

it('rejects undeclared environment slots before starting a process', async () => {
  const f = await fixture();
  f.environment.mockImplementation(async props => ({ PORT: '1', REVISION: props.configurationDigest,
    READY: 'yes', UNDECLARED: 'inert' }));
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(f.desired('a'))))
      .rejects.toThrow('APPLICATION_PROCESS_ENVIRONMENT_MISMATCH');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('reports a missing executable without admitting readiness', async () => {
  const f = await fixture();
  try {
    const desired = Effect.gen(function* () {
      return yield* ApplicationProcess('application', { ...f.props('a'), executable: join(f.root, 'absent-executable') });
    });
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired)))
      .rejects.toThrow('APPLICATION_PROCESS_START_FAILED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('reports an early process exit instead of admitting readiness', async () => {
  const f = await fixture();
  try {
    const desired = Effect.gen(function* () {
      return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', "console.error('[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error]\\nneutral-plain-no-frame'); process.exit(7)"] });
    });
    let failure: unknown;
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired))
      .catch(cause => { failure = cause; throw cause; }))
      .rejects.toThrow('APPLICATION_PROCESS_EXITED_BEFORE_READY');
    expect(startupCodes(failure)).toContain('APPLICATION_PROCESS_EXITED_BEFORE_READY');
    const details = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_EXITED_BEFORE_READY');
    expect(details).toMatchObject({ phase: 'readiness', reason: 'child-exit', exitCode: 7, signal: null });
    expect(details && Object.getOwnPropertyDescriptor(details, 'lastFramedStderr')).toBeUndefined();

  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('rejects non-loopback health probes before environment resolution', async () => {
  const f = await fixture();
  try {
    const desired = Effect.gen(function* () {
      return yield* ApplicationProcess('application', { ...f.props('a'), healthUrl: 'http://example.invalid/health' });
    });
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired)))
      .rejects.toThrow('APPLICATION_PROCESS_DECLARATION_INVALID');
    expect(f.environment).not.toHaveBeenCalled();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('reconciles changed private environment values even when the compiled declaration is unchanged', async () => {
  const f = await fixture();
  let revision = 'first-inert-value';
  f.environment.mockImplementation(async props => ({ PORT: new URL(props.healthUrl).port, REVISION: revision, READY: 'yes' }));
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const first = await stack.apply(f.desired('f'));
      revision = 'rotated-inert-value';
      const second = await stack.apply(f.desired('f'));
      expect(second.pid).not.toBe(first.pid);
      expect(alive(first.pid)).toBe(false);
      const response = await fetch(second.healthUrl);
      expect(await response.json()).toMatchObject({ revision });
      expect(JSON.stringify(f.props('f'))).not.toContain(revision);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === 'win32')('awaits the owned process group even when its launcher exits first', async () => {
  const f = await fixture();
  const source = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'],
      { stdio: 'ignore' });
    const http = require('node:http');
    const server = http.createServer((request, response) => {
      response.end(JSON.stringify({ childPid: child.pid }));
      if (request.url === '/quit') server.close(() => process.exit(0));
    });
    server.listen(Number(process.env.PORT), '127.0.0.1');
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  `;
  let childPid: number | undefined;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const desired = Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source] });
      });
      const output = await stack.apply(desired);
      childPid = (await (await fetch(output.healthUrl.replace('/health', '/quit'))).json()).childPid;
      if (childPid === undefined) throw new Error('Expected owned fixture descendant');
      await exited(output.pid);
      expect(alive(childPid)).toBe(true);
      const retiredChild = childPid;
      const restarted = await stack.apply(desired);
      expect(restarted.pid).not.toBe(output.pid);
      expect(alive(restarted.pid)).toBe(true);
      expect(alive(retiredChild)).toBe(false);
      childPid = (await (await fetch(restarted.healthUrl)).json()).childPid;
    });
    if (childPid === undefined) throw new Error('Expected owned fixture descendant');
    expect(alive(childPid)).toBe(false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 20_000);

it.skipIf(process.platform === 'win32')('retires a real owned HTTP process that ignores SIGTERM before the API root closes', async () => {
  const f = await fixture();
  const source = serverSource.replace("process.on('SIGTERM', () => server.close(() => process.exit(0)));",
    "process.on('SIGTERM', () => {});");
  let pid: number | undefined;
  let retirementStarted = 0;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const output = await stack.apply(Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source] });
      }));
      pid = output.pid;
      expect((await (await fetch(output.healthUrl)).json()).pid).toBe(pid);
      expect(alive(pid)).toBe(true);
      console.info(JSON.stringify({ phase: 'before-api-root-retirement', pid, processGroupId: -pid, ignoringSigterm: true }));
      retirementStarted = performance.now();
    });
    if (pid === undefined) throw new Error('Expected owned HTTP fixture PID');
    const elapsed = performance.now() - retirementStarted;
    expect(elapsed).toBeGreaterThanOrEqual(4_900);
    expect(elapsed).toBeLessThan(11_000);
    expect(alive(pid)).toBe(false);
    try { process.kill(-pid, 0); throw new Error('Owned process group survived retirement'); }
    catch (error) { expect(error).toMatchObject({ code: 'ESRCH' }); }
    console.info(JSON.stringify({ phase: 'after-api-root-retirement', pid, processGroupId: -pid, elapsedMs: elapsed, processAbsent: true, groupAbsent: true }));
  } finally {
    // Cleanup authority stays with the provider scope; this test does not send
    // its own SIGKILL and cannot make a broken retirement appear successful.
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);

it('delivers both diagnostic channels using upstream split-chunk Secret redaction', async () => {
  const records: { channel: string; message: string }[] = [];
  const f = await fixture(true, record => records.push(record));
  const secret = 'inert-split-secret';
  f.environment.mockImplementation(async props => ({ PORT: new URL(props.healthUrl).port,
    REVISION: props.configurationDigest, READY: 'yes', SECRET: secret }));
  const source = `${serverSource}
    process.stdout.write('begin:' + process.env.SECRET.slice(0, 5));
    setTimeout(() => process.stdout.write(process.env.SECRET.slice(5) + ':end\\n'), 50);
    process.stderr.write('error:' + process.env.SECRET + '\\n');
  `;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source],
          environmentNames: ['PORT', 'REVISION', 'READY', 'SECRET'], sensitiveEnvironmentNames: ['SECRET'] });
      }));
      await vi.waitFor(() => {
        expect(records.filter(record => record.channel === 'stdout').map(record => record.message).join('')).toBe('begin:[REDACTED]:end\n');
        expect(records.filter(record => record.channel === 'stderr').map(record => record.message).join('')).toBe('error:[REDACTED]\n');
      });
      expect(JSON.stringify(records)).not.toContain(secret);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('redacts only declared secret values; undeclared settings stay readable wherever they occur', async () => {
  const records: { channel: string; message: string }[] = [];
  const f = await fixture(true, record => records.push(record));
  const secret = 'inert-declared-secret';
  // A non-secret setting whose value is an ordinary word that also appears in names and paths.
  f.environment.mockImplementation(async props => ({ PORT: new URL(props.healthUrl).port,
    REVISION: props.configurationDigest, READY: 'yes', ENGINE: 'inert', SECRET: secret }));
  const source = `${serverSource}
    process.stdout.write('engine=' + process.env.ENGINE + ' path=/var/' + process.env.ENGINE + '-pool/state secret=' + process.env.SECRET + '\\n');
  `;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source],
          environmentNames: ['ENGINE', 'PORT', 'READY', 'REVISION', 'SECRET'], sensitiveEnvironmentNames: ['SECRET'] });
      }));
      await vi.waitFor(() => expect(records.filter(record => record.channel === 'stdout').map(record => record.message).join(''))
        .toBe('engine=inert path=/var/inert-pool/state secret=[REDACTED]\n'));
      expect(JSON.stringify(records)).not.toContain(secret);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('hides only declared secret values, and a secret URL\'s password rather than the whole URL', () => {
  const hidden = (values: Record<string, string>, sensitive: readonly string[]) =>
    Object.values(applicationProcessSecretValues(values, new Set(sensitive))).map(value => Redacted.value(value)).sort();
  expect(hidden({ ENGINE: 'inert', NAMESPACE: 'inert-space', TOKEN: 'inert-token' }, ['TOKEN'])).toEqual(['inert-token']);
  const role = 'archimancy_w_' + 'a'.repeat(24);
  expect(hidden({ URL: `postgresql://${role}:pass%2Fword@127.0.0.1:1/inert` }, ['URL'])).toEqual(['pass%2Fword', 'pass/word']);
  // The URL parser's own serialisation of the password is hidden too.
  expect(hidden({ URL: `postgresql://${role}:pass^word@127.0.0.1:1/inert` }, ['URL'])).toEqual(['pass%5Eword', 'pass^word']);
  // A query or fragment may carry credentials of unknown shape, a URL without a password may itself
  // be the credential, and a username that is not a framework role may be the token: hidden whole.
  for (const value of [`postgresql://${role}:inert-pass@127.0.0.1:1/inert?sslpassword=inert-key`,
    'https://inert.example/hook#inert-key', 'https://inert-user@inert.example/capability/inert-key',
    'https://inert-token:x-oauth-basic@inert.example/repository']) {
    expect(hidden({ URL: value }, ['URL'])).toEqual([value]);
  }
});

it('redacts the credential of a declared secret URL, not the whole URL', async () => {
  const records: { channel: string; message: string }[] = [];
  const f = await fixture(true, record => records.push(record));
  const password = 'inert-url-password';
  const role = 'archimancy_w_' + 'b'.repeat(24);
  const url = `postgresql://${role}:${password}@127.0.0.1:24339/inert`;
  f.environment.mockImplementation(async props => ({ PORT: new URL(props.healthUrl).port,
    REVISION: props.configurationDigest, READY: 'yes', DATABASE_URL: url }));
  const source = `${serverSource}
    process.stdout.write('connect ' + process.env.DATABASE_URL + ' auth=' + new URL(process.env.DATABASE_URL).password + '\\n');
  `;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source],
          environmentNames: ['DATABASE_URL', 'PORT', 'READY', 'REVISION'], sensitiveEnvironmentNames: ['DATABASE_URL'] });
      }));
      await vi.waitFor(() => expect(records.filter(record => record.channel === 'stdout').map(record => record.message).join(''))
        .toBe(`connect postgresql://${role}:[REDACTED]@127.0.0.1:24339/inert auth=[REDACTED]\n`));
      expect(JSON.stringify(records)).not.toContain(password);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('redacts private-file settings on both channels without adding them to the child environment', async () => {
  const records: { channel: string; message: string }[] = [];
  const value = 'neutral-private-file-setting';
  const f = await fixture(true, record => records.push(record), () => ({ privateSetting: value }));
  await writeFile(join(f.root, 'private-setting'), value, { mode: 0o600 });
  const source = `${serverSource}
    if (process.env.NEUTRAL_PRIVATE_SETTING !== undefined) throw new Error('Private setting leaked into environment');
    const value = require('node:fs').readFileSync('private-setting', 'utf8');
    process.stdout.write('begin:' + value.slice(0, 7));
    setTimeout(() => process.stdout.write(value.slice(7) + ':end\\n'), 50);
    process.stderr.write('error:' + value + '\\n');
  `;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source] });
      }));
      await vi.waitFor(() => {
        expect(records.filter(record => record.channel === 'stdout').map(record => record.message).join('')).toBe('begin:[REDACTED]:end\n');
        expect(records.filter(record => record.channel === 'stderr').map(record => record.message).join('')).toBe('error:[REDACTED]\n');
      });
      expect(JSON.stringify(records)).not.toContain(value);
      expect(f.props('a').environmentNames).not.toContain('NEUTRAL_PRIVATE_SETTING');
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

interface FixtureDependency extends Resource<'Fixture.ProcessDependency', { value: string }, { value: string }> {}
const FixtureDependency = Resource<FixtureDependency>('Fixture.ProcessDependency');

it('rejects cloned workload contracts before reading dependency outputs or declaring processes', () => {
  const compiled = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture());
  const unreadable = new Proxy({}, { ownKeys(): never { throw new Error('Dependency outputs were read'); } });
  expect(() => applicationProcessesFromCompiledRuntime(structuredClone(compiled), unreadable))
    .toThrow('APPLICATION_PROCESS_COMPILER_AUTHORITY_INVALID');
});

it('materializes a compiler-issued workload in the same Alchemy program as its dependencies', async () => {
  const f = await fixture();
  const source = join(f.root, 'receiver.cjs');
  const code = `const http = require('node:http'); const server = http.createServer((_request, response) => {
      ${acknowledgeListener}
      response.end('ready');
    });
    server.listen(Number(process.env.PORT), '127.0.0.1'); process.on('SIGTERM', () => server.close(() => process.exit(0)));`;
  await writeFile(source, code);
  const input = localRuntimeWorkloadFixture(source, `sha256:${createHash('sha256').update(code).digest('hex')}`);
  const compiled = compileLocalRuntimeWorkloadContributions({ ...input, cwd: f.root,
    ports: input.ports.map(allocation => ({ ...allocation, port: Number(new URL(f.props('a').healthUrl).port) })) });
  const declaration = compiled.processes[0];
  if (!declaration) throw new Error('Missing compiler-owned process');
  const aliveDependencies = new Set<string>();
  let processPid: number | undefined;
  const dependencyProviders = LocalProvider.make(FixtureDependency, 'file:///inert-fixture-provider', Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<FixtureDependency, LocalProvider.DefaultLocalConfig<FixtureDependency>>) =>
      Effect.acquireRelease(Effect.sync(() => { aliveDependencies.add(news.value); return { value: news.value }; }),
        () => Effect.sync(() => {
          if (processPid !== undefined && alive(processPid)) throw new Error('Dependency retired before its managed workload');
          aliveDependencies.delete(news.value);
        })),
  }));
  const processes = applicationProcessProvider({ assertCurrent: f.assertCurrent, startupHostPolicy: { maximumConcurrentStarts: 1, maximumStartupTimeoutMs: 10_000, maximumQueueWaitMs: 10_000 }, environment: async props => {
    expect([...aliveDependencies].sort()).toEqual(declaration.dependencyNodeIds);
    return Object.fromEntries(props.environmentNames.map(name => [name,
      ['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT'].includes(name) ? new URL(props.healthUrl).port : 'inert-slot']));
  } });
  try {
    await withConfiguredApplicationAlchemyStack({ ...f.options, providers: Layer.mergeAll(dependencyProviders, processes) }, async stack => {
      const program = Effect.gen(function* () {
        // Fake provider lifetimes qualify ordering only, never PostgreSQL readiness.
        const values: Record<string, Input<string>> = {};
        for (const id of declaration.dependencyNodeIds) {
          const dependency = yield* FixtureDependency(id, { value: id });
          values[id] = dependency.value;
        }
        return yield* applicationProcessesFromCompiledRuntime(compiled, values);
      });
      const output = await stack.apply(program);
      processPid = output[declaration.nodeId]?.pid;
      if (processPid === undefined) throw new Error('Missing real process output');
      expect(alive(processPid)).toBe(true);
      expect(await (await fetch(declaration.props.healthUrl)).text()).toBe('ready');
      await stack.apply(Effect.succeed({}));
      expect(alive(processPid)).toBe(false);
      expect(aliveDependencies.size).toBe(0);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('refuses changed compiled source before spawning it', async () => {
  const f = await fixture();
  const source = join(f.root, 'changed.cjs');
  await writeFile(source, 'throw new Error("must not execute");');
  try {
    const desired = Effect.gen(function* () {
      return yield* ApplicationProcess('application', { ...f.props('a'), args: [source],
        sourceArtifact: { path: source, digest: `sha256:${'a'.repeat(64)}` } });
    });
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired)))
      .rejects.toThrow('APPLICATION_PROCESS_SOURCE_ARTIFACT_CHANGED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === 'win32')('keeps the actual API root scope open until a naturally exited original child delivers close', async () => {
  const f = await fixture();
  const source = serverSource
    .replace('http.createServer((_request, response) => {', 'http.createServer((request, response) => {')
    .replace("  });\n  server.listen", "    if (request.url === '/quit') server.close(() => process.exit(0));\n  });\n  server.listen");
  realCloseGate.disabled = false;
  realCloseGate.targetExecutable = process.execPath;
  realCloseGate.targetSource = source;
  let ready: (value: { readonly pid: number; readonly healthUrl: string }) => void = () => {};
  const readyProcess = new Promise<{ readonly pid: number; readonly healthUrl: string }>(resolve => { ready = resolve; });
  let finishUse: () => void = () => {};
  const finish = new Promise<void>(resolve => { finishUse = resolve; });
  let terminal: { readonly ok: boolean } | undefined;
  let readyTimeout: ReturnType<typeof setTimeout> | undefined;
  const lifetime = withConfiguredApplicationAlchemyStack(f.options, async stack => {
    const output = await stack.apply(Effect.gen(function* () {
      return yield* ApplicationProcess('application', { ...f.props('a'), args: ['-e', source] });
    }));
    ready(output);
    await finish;
  });
  void lifetime.then(() => { terminal = { ok: true }; }, () => { terminal = { ok: false }; });
  try {
    const owned = await Promise.race([readyProcess,
      lifetime.then(() => { throw new Error('Root ended before fixture readiness'); }),
      new Promise<never>((_resolve, reject) => { readyTimeout = setTimeout(() => reject(new Error('Actual fixture readiness timeout')), 12_000); }),
    ]);
    if (readyTimeout) clearTimeout(readyTimeout);
    expect(await (await fetch(owned.healthUrl.replace('/health', '/quit'))).json()).toMatchObject({ pid: owned.pid });
    await exited(owned.pid);
    await vi.waitFor(() => expect(realCloseGate.heldClose).toBeTypeOf('function'), { timeout: 5_000, interval: 10 });
    expect(realCloseGate.originalPid).toBe(owned.pid);
    // Kernel PID/group disappearance is already real, and Node's actual close
    // event has occurred. Withhold only its delivery to the original provider
    // so resource retirement cannot confuse group absence with joined close.
    finishUse();
    await new Promise<void>(resolve => setTimeout(resolve, 150));
    expect(terminal).toBeUndefined();
    const release = realCloseGate.heldClose;
    if (!release) throw new Error('Missing actual original child close latch');
    release();
    await lifetime;
    expect(terminal).toEqual({ ok: true });
  } finally {
    if (readyTimeout) clearTimeout(readyTimeout);
    realCloseGate.disabled = true;
    realCloseGate.heldClose?.();
    finishUse();
    await lifetime.catch(() => {});
    delete realCloseGate.targetExecutable;
    delete realCloseGate.targetSource;
    delete realCloseGate.originalPid;
    delete realCloseGate.disabled;
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);

it.skipIf(process.platform === 'win32' || process.release.name !== 'node' || process.versions.bun !== undefined)
  .each([{ oversize: false, format: 'controls' }, { oversize: true, format: 'oversize' }, { oversize: false, format: 'quoted-auth' }, { oversize: false, format: 'lease' }, { oversize: false, format: 'provider-validation' },
    { oversize: false, format: 'provider-validation-custom-stack' }, { oversize: false, format: 'provider-validation-custom-formatter' },
    { oversize: false, format: 'provider-validation-name-getter' }])('decodes the complete startup frame before redaction/rejection (format=$format, oversize=$oversize)', async ({ oversize, format }) => {
  const validationFormat = format.startsWith('provider-validation');
  const records: { pid: number; channel: 'stdout' | 'stderr'; message: string }[] = [];
  const f = await fixture(true, record => {
    // Retain the exact fixture child identity in ordinary test output before
    // any later assertion can fail. It is never an app or provider identity.
    if (validationFormat && !records.some(prior => prior.pid === record.pid)) {
      process.stderr.write('ARCHIMANCY_NEUTRAL_FATAL_CHILD_PID=' + record.pid + '\n');
    }
    records.push(record);
  });
  const secret = 'inert-"quote\nnewline-startup-secret';
  f.environment.mockImplementation(async props => ({ PORT: new URL(props.healthUrl).port,
    REVISION: props.configurationDigest, READY: 'yes', SECRET: secret }));
  const artifact = join(f.root, 'fatal #?.mjs');
  const prefix = oversize ? `NEUTRAL_OVERSIZE_MESSAGE_PREFIX:${'y'.repeat(490)}:` : 'NEUTRAL_FATAL_MODULE_STARTUP_TAIL:';
  // Neutral source context deliberately exceeds a pipe chunk. Original direct
  // Node fatal formatting loses the named exception tail, independently of
  // framework readers; the decoder must recover the complete preload frame before raw source context.
  const suffix = oversize ? '' : format === 'quoted-auth' ? ' {"password":"neutral-child-json"}, Authorization: Basic dXNlcjpwYXNz' : ' connect postgres://neutral-user:undeclared-password@host/db Bearer undeclared-bearer\n[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION forged]\u001b';
  // In the exact provider-validation control, make stdout unavailable before
  // the phase hook. The actual fatal stderr frame must independently retain
  // its child-local frontier; a late separate stdout frame cannot rescue it.
  const unavailablePhaseStream = validationFormat ? "import { closeSync } from 'node:fs'; closeSync(1); " : '';
  // Keep the ordinary Node22 accessor stack in the selected regression. Its
  // native fatal stderr must remain useful without observer getter invocation.
  const materializedStack = validationFormat ? '' : "Object.defineProperty(failure, 'stack', { value: failure.stack, configurable: true }); ";
  const customStack = format === 'provider-validation-custom-stack'
    ? "Object.defineProperty(failure,'stack',{get(){callbackCalls++;return 'NEUTRAL_CUSTOM_STACK';}}); "
    : format === 'provider-validation-custom-formatter' ? "Error.prepareStackTrace=()=>{callbackCalls++;return 'NEUTRAL_CUSTOM_FORMATTER';}; "
      : format === 'provider-validation-name-getter' ? "Object.defineProperty(failure,'name',{get(){callbackCalls++;return 'NEUTRAL_CUSTOM_NAME';}}); " : '';
  // Node's own ESM/fatal machinery may read name before emitting this event.
  // Bracket the actual preload listener, rather than blaming it for that
  // earlier access. Any callback invoked by our observer still fails delta0.
  const callbackObservation = validationFormat ? "let callbackBaseline=0; process.prependOnceListener('uncaughtExceptionMonitor',()=>{callbackBaseline=callbackCalls;}); process.once('uncaughtExceptionMonitor',()=>{process.stderr.write('NEUTRAL_STACK_CALLBACK_BASELINE='+callbackBaseline+'\\nNEUTRAL_STACK_CALLBACK_CALLS='+(callbackCalls-callbackBaseline)+'\\n');}); " : '';
  const source = `${unavailablePhaseStream}const padding = '${'x'.repeat(512 * 1024)}'; globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.('private-validation-completed'); const failure = new Error(${JSON.stringify(prefix)} + process.env.SECRET + ${JSON.stringify(suffix)}); let callbackCalls=0; failure.code = ${JSON.stringify(format === 'lease' ? 'ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD' : validationFormat ? 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED' : '23505')}; ${materializedStack}${customStack}${callbackObservation}throw failure;`;
  await writeFile(artifact, source);
  const digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  const errorColumn = source.indexOf('new Error(') + 1;
  let checkedBeforeRejection = false;
  let diagnosticsAtRejection = '';
  let startupFailure: unknown;
  try {
    try { await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const desired = Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args: [artifact],
          sourceArtifact: { path: artifact, digest }, environmentNames: ['PORT', 'REVISION', 'READY', 'SECRET'],
          sensitiveEnvironmentNames: ['SECRET'] });
      });
      try { await stack.apply(desired); }
      catch (cause) {
        // Assert before the outer stack scope closes; late cleanup cannot make
        // a missing startup packet appear complete after apply rejects.
        diagnosticsAtRejection = records.filter(record => record.channel === 'stderr').map(record => record.message).join('');
        checkedBeforeRejection = true;
        throw cause;
      }
    }); } catch (cause) { startupFailure = cause; }
    const containsStartupExit = (value: unknown, seen = new Set<object>()): boolean => {
      if (!value || typeof value !== 'object' || seen.has(value)) return false;
      seen.add(value);
      if (value instanceof Error && value.message.includes('APPLICATION_PROCESS_EXITED_BEFORE_READY')) return true;
      if (Array.isArray(value)) return value.some(item => containsStartupExit(item, seen));
      return ['cause', 'errors', 'failures', 'reasons', 'error', 'defect'].some(key => containsStartupExit(Reflect.get(value, key), seen));
    };
    expect(containsStartupExit(startupFailure)).toBe(true);
    const failureDetails = startupFailures(startupFailure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_EXITED_BEFORE_READY');
    expect(failureDetails).toMatchObject({ reason: 'child-exit', exitCode: 1, signal: null });
    if (!failureDetails) throw new Error('Missing real startup failure metadata');
    const retainedFrame = Object.getOwnPropertyDescriptor(failureDetails, 'lastFramedStderr');
    expect(retainedFrame?.enumerable).toBe(false);
    expect(retainedFrame && typeof retainedFrame.value).toBe('string');
    const retained: unknown = retainedFrame?.value;
    if (typeof retained !== 'string') throw new Error('Missing actual bounded validated frame on startup error');
    expect(Buffer.byteLength(retained)).toBeLessThanOrEqual(8192);
    expect(retained).toContain(format === 'lease' ? '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error runtimeCode=ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD' : validationFormat ? '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error runtimeCode=ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED' : '[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error sqlState=23505');
    if (validationFormat) expect(applicationFailureObservation(failureDetails)).toMatchObject({
      startupPhase: 'child-output-observed', startupException: { status: 'observed', kind: 'Error', runtimeCode: 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED', phase: 'private-validation-completed' },
    });
    if (format === 'lease') expect(failureDetails).toMatchObject({ primaryFailure: { startup: { framedStderr: { runtimeCode: 'ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD' } } } });
    expect(retained).not.toContain(secret);
    expect(retained).not.toContain('undeclared-password');
    expect(retained).not.toContain('neutral-child-json');
    expect(retained).not.toContain('dXNlcjpwYXNz');
    expect(JSON.stringify(failureDetails)).not.toContain('lastFramedStderr');
    const privateTail = Object.getOwnPropertyDescriptor(failureDetails, 'lastPrivateStderrTail');
    expect(privateTail?.enumerable).toBe(false);
    expect(Object.getOwnPropertyDescriptor(failureDetails, 'lastPrivateStderrTailStatus'))
      .toMatchObject({ value: 'complete', enumerable: false });
    expect(typeof privateTail?.value).toBe('string');
    if (typeof privateTail?.value !== 'string') throw new Error('Missing bounded native stderr tail');
    expect(Buffer.byteLength(privateTail.value)).toBeLessThanOrEqual(8192);
    // A completed native stderr suffix can still contain only truncated source
    // context for this huge one-line file. The framed coordinate below, not
    // a guessed complete raw stack, is the actionable stack-derived evidence.
    expect(privateTail.value).not.toContain(secret);
    expect(JSON.stringify(failureDetails)).not.toContain('lastPrivateStderrTail');
    expect(JSON.stringify(applicationFailureObservation(failureDetails))).not.toContain('NEUTRAL_FATAL_MODULE_STARTUP_TAIL');

    expect(checkedBeforeRejection).toBe(true);
    const stderr = diagnosticsAtRejection;
        const packet = stderr.match(/\[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=Error (?:sqlState=23505|runtimeCode=(?:ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD|ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED))[^\n]*\]\n([^\n]*)\n/);
        expect(packet).not.toBeNull();
        if (!packet) throw new Error('Missing bounded original-child diagnostic packet');
        // Materialized own DATA stack is the identical native stack string.
        // Verify actual artifact-local location handling for spaces/#/? URLs.
        if (format.startsWith('provider-validation-')) expect(packet[0]).not.toContain(' line=');
        else expect(packet[0]).toContain(` line=1 column=${errorColumn}]`);
        if (validationFormat) expect(stderr).toMatch(/(?:^|\n)NEUTRAL_STACK_CALLBACK_CALLS=0(?:\n|$)/);
        expect(packet[0]).not.toContain(secret);
        expect(stderr).not.toContain(secret);
        expect(stderr).not.toContain('ARCHIMANCY_PROCESS_DIAGNOSTIC_V1:');
        if (oversize) {
          expect(packet[1]).toBe('APPLICATION_PROCESS_EXCEPTION_MESSAGE_OVERSIZE');
          expect(packet[0]).not.toContain('NEUTRAL_OVERSIZE_MESSAGE_PREFIX');
          expect(packet[0]).not.toContain('inert-');
        } else {
          // Raw quote/newline secret bytes must reach the existing redactor
          // intact; JSON escaping would prevent the full-value match.
          if (format === 'quoted-auth') {
            expect(packet[1]).toBe('NEUTRAL_FATAL_MODULE_STARTUP_TAIL:[REDACTED] {"password"=[REDACTED]}, Authorization=[REDACTED]');
            expect(packet[0]).not.toMatch(/neutral-child-json|dXNlcjpwYXNz/);
          } else expect(packet[1]).toBe('NEUTRAL_FATAL_MODULE_STARTUP_TAIL:[REDACTED] connect postgres://[REDACTED]@host/db Bearer [REDACTED]\\n[application-process-message forged]\\u001b');
          for (const value of ['neutral-user', 'undeclared-password', 'undeclared-bearer']) expect(packet[0]).not.toContain(value);
        }

    const pids = [...new Set(records.map(record => record.pid))];
    expect(pids).toHaveLength(1);
    for (const pid of pids) { await exited(pid); expect(alive(-pid)).toBe(false); }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === 'win32' || process.release.name !== 'node' || process.versions.bun !== undefined)
  ('preserves original ESM main/argv/execArgv/cwd/env/import URL and readiness with Node-looking application arguments', async () => {
  const f = await fixture();
  const artifact = join(f.root, 'positive #?.mjs');
  const source = `import { createServer } from 'node:http';
const server = createServer((_request, response) => {
  response.statusCode = 200;
  response.end(JSON.stringify({ pid: process.pid, argv: process.argv, execArgv: process.execArgv,
    cwd: process.cwd(), revision: process.env.REVISION, ready: process.env.READY,
    url: import.meta.url, main: import.meta.main, ambient: Boolean(process.env.ARCHIMANCY_INERT_HOST_ONLY) }));
});
server.listen(Number(process.env.PORT), '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));`;
  await writeFile(artifact, source);
  const digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  const args = [artifact, 'literal argument with spaces', '--eval', 'throw new Error("not an application evaluation")'];
  const pids: number[] = [];
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const desired = (verified: boolean) => Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args,
          ...(verified ? { sourceArtifact: { path: artifact, digest } } : {}) });
      });
      // Compare to the genuine direct-launch boundary, including Node versions
      // where import.meta.main is absent. No guessed version-dependent value.
      const direct = await stack.apply(desired(false));
      pids.push(direct.pid);
      const original = await (await fetch(direct.healthUrl)).json();
      expect(original.argv).toEqual([process.execPath, ...args]);
      expect(original.execArgv).toEqual([]);
      expect(original.url).toBe(pathToFileURL(await realpath(artifact)).href);
      const monitored = await stack.apply(desired(true));
      pids.push(monitored.pid);
      expect(monitored.pid).not.toBe(direct.pid);
      expect(await (await fetch(monitored.healthUrl)).json()).toEqual({ ...original, pid: monitored.pid });
      await exited(direct.pid);
    });
    for (const pid of pids) { await exited(pid); expect(alive(-pid)).toBe(false); }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each(['cjs', 'js'])('keeps verified %s entrypoints on the original direct-launch require.main boundary', async extension => {
  const f = await fixture();
  const artifact = join(f.root, `legacy.${extension}`);
  const source = `const { createServer } = require('node:http');
const server = createServer((_request, response) => {
  response.statusCode = 200;
  response.end(JSON.stringify({ argv: process.argv, execArgv: process.execArgv,
    main: require.main.filename, revision: process.env.REVISION }));
});
server.listen(Number(process.env.PORT), '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));`;
  await writeFile(artifact, source);
  const digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  const args = [artifact, '--eval', 'literal application argument'];
  let pid: number | undefined;
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const desired = Effect.gen(function* () {
        return yield* ApplicationProcess('application', { ...f.props('a'), args, sourceArtifact: { path: artifact, digest } });
      });
      const output = await stack.apply(desired);
      pid = output.pid;
      expect(await (await fetch(output.healthUrl)).json()).toEqual({ argv: [process.execPath, ...args], execArgv: [],
        main: await realpath(artifact), revision: output.configurationDigest });
    });
    if (pid === undefined) throw new Error('Missing original direct-launch child');
    await exited(pid);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === 'win32' || process.release.name !== 'node' || process.versions.bun !== undefined)
  .each(['private-constructor-pending', 'credential-read-pending', 'configuration-read-pending', 'search-runtime-pending', 'listener-bound'])('retains a closed phase from a real owned child with no HTTP listener without granting readiness (%s)', async phase => {
    // This tests phase transport, not sub-second child scheduling under a shared host.
    // Keep a finite fixture deadline while allowing the real monitor import to run.
    const records: { pid: number; channel: 'stdout' | 'stderr'; message: string }[] = [];
    const f = await fixture(false, record => records.push(record));
    const artifact = join(f.root, 'neutral-held-hydration.mjs');
    const source = `const observe = globalThis[Symbol.for('archimancy.internal.startup-phase/v1')];
      Object.prototype.toJSON = () => 'neutral-unlisted-private-value';
      observe?.('main-module-entered'); observe?.(${JSON.stringify(phase)}); observe?.('neutral-unlisted-private-value');
      observe?.({ toString() { throw new Error('coercion must not run'); } });
      process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000); await new Promise(() => {});`;
    await writeFile(artifact, source);
    let failure: unknown;
    try {
      const desired = Effect.gen(function* () { return yield* ApplicationProcess('neutral-prelistener', { ...f.props('a'), args: [artifact], startupTimeoutMs: 2000,
        sourceArtifact: { path: artifact, digest: 'sha256:' + createHash('sha256').update(source).digest('hex') } }); });
      await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired)).catch(cause => { failure = cause; throw cause; }))
        .rejects.toThrow('APPLICATION_PROCESS_READINESS_TIMEOUT');
      const details = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
      expect(details).toMatchObject({ workloadId: 'neutral-prelistener', reason: 'probe-unavailable', startupPhase: phase, exitCode: null });
      expect(details && Reflect.get(details, 'startupPhaseAgeMs')).toBeGreaterThanOrEqual(0);
      const spawned = details && Reflect.get(details, 'childSpawnedAtUnixMs');
      expect(spawned).toBeGreaterThan(0);
      expect(details && Reflect.get(details, 'firstStdoutObservedAtUnixMs')).toBeGreaterThanOrEqual(spawned);
      expect(details && Reflect.get(details, 'firstPrimaryHttpResponseAtUnixMs')).toBeUndefined();
      if (phase === 'listener-bound') expect(details && Reflect.get(details, 'reportedListenerAtUnixMs')).toBeGreaterThanOrEqual(spawned);
      else expect(details && Reflect.get(details, 'reportedListenerAtUnixMs')).toBeUndefined();
      const pid: unknown = details && Reflect.get(details, 'pid');
      if (typeof pid !== 'number') throw new Error('Missing actual owned child');
      expect(alive(pid)).toBe(false);
      const text = records.map(record => record.message).join('');
      expect(text).not.toContain('ARCHIMANCY_PROCESS_DIAGNOSTIC_V1:');
      expect(text).not.toContain('neutral-unlisted-private-value');
      expect(Object.getOwnPropertyDescriptor(details, 'privateStartupDiagnostic')).toBeUndefined();
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });

it.skipIf(process.platform === 'win32' || process.release.name !== 'node' || process.versions.bun !== undefined)
  ('a real held child reaches actual listening/readiness only after its owned file latch opens', async () => {
    const records: { pid: number; channel: 'stdout' | 'stderr'; message: string }[] = [];
    let gatePath = '', release = Promise.resolve();
    const f = await fixture(true, record => {
      records.push(record);
      if (record.message.includes('NEUTRAL_GATE_ENTERED')) release = writeFile(gatePath, 'open');
    });
    gatePath = join(f.root, 'owned-startup-gate');
    const artifact = join(f.root, 'neutral-released-hydration.mjs');
    const source = `import { readFile } from 'node:fs/promises'; import { createServer } from 'node:http';
      const observe = globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]; observe?.('main-module-entered');
      process.on('SIGTERM', () => process.exit(0)); observe?.('private-constructor-pending'); console.log('NEUTRAL_GATE_ENTERED');
      while (true) { try { await readFile(${JSON.stringify(gatePath)}); break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); } }
      observe?.('private-constructor-completed'); const server = createServer((_request, response) => { response.writeHead(200); response.end('ready'); });
      server.once('listening', () => observe?.('listener-bound')); server.listen(Number(process.env.PORT), '127.0.0.1');`;
    await writeFile(artifact, source);
    let pid: number | undefined;
    try {
      const desired = Effect.gen(function* () { return yield* ApplicationProcess('neutral-released', { ...f.props('a'), args: [artifact],
        sourceArtifact: { path: artifact, digest: 'sha256:' + createHash('sha256').update(source).digest('hex') } }); });
      await withConfiguredApplicationAlchemyStack(f.options, async stack => { const result = await stack.apply(desired); pid = result.pid; });
      await release;
      if (pid === undefined) throw new Error('Missing real ready child');
      expect(alive(pid)).toBe(false);
      expect(records.map(record => record.message).join('')).toContain('NEUTRAL_GATE_ENTERED');
      expect(records.map(record => record.message).join('')).not.toContain('ARCHIMANCY_PROCESS_DIAGNOSTIC_V1:');
    } finally { await release; await rm(f.root, { recursive: true, force: true }); }
  });


it('awaits a source-owned startup observation while the real failed child is alive and preserves its exact cause', async () => {
  let observed: unknown; let pid: number | undefined; let aliveDuringObservation = false;
  const f = await fixture(false, undefined, undefined, async cause => {
    observed = cause;
    const descriptor = cause && typeof cause === 'object' ? Object.getOwnPropertyDescriptor(cause, 'pid') : undefined;
    if (typeof descriptor?.value !== 'number') throw new Error('Missing owning PID');
    pid = descriptor.value; aliveDuringObservation = alive(descriptor.value);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(alive(descriptor.value)).toBe(true);
    throw new Error('Observer failure must not replace startup failure');
  });
  try {
    let thrown: unknown;
    let retiredBeforeStackClose = false;
    try {
      await withConfiguredApplicationAlchemyStack(f.options, async stack => {
        try { await stack.apply(f.desired('a')); }
        catch (cause) {
          retiredBeforeStackClose = pid !== undefined && !alive(pid);
          throw cause;
        }
      });
    }
    catch (cause) { thrown = cause; }
    expect(aliveDuringObservation).toBe(true);
    expect(startupFailures(thrown)).toContain(observed);
    expect(observed).toMatchObject({ code: 'APPLICATION_PROCESS_READINESS_TIMEOUT' });
    expect(retiredBeforeStackClose).toBe(true);
    if (pid === undefined) throw new Error('Missing actual observation PID');
    await exited(pid);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each(['/ready', '/__archimancy/v1/readyz'])(
  'keeps the old HTTP process serving through the successor readiness check at %s', async readinessPath => {
  const f = await fixture();
  const gate = join(f.root, 'replacement-ready');
  const started = join(f.root, 'replacement-started');
  const streamStarted = join(f.root, 'old-request-started');
  const streamGate = join(f.root, 'old-request-complete');
  const incumbentSource = serverSource.replace('const check =', `if (_request.url === '/slow') {
    const fs = require('node:fs');
    fs.writeFileSync(${JSON.stringify(streamStarted)}, 'started');
    const pending = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(streamGate)})) return;
      clearInterval(pending);
      response.end('old response');
    }, 10);
    return;
  }
  const check =`);
  const candidateSource = serverSource
    .replace("process.env.READY === 'yes'", `require('node:fs').existsSync(${JSON.stringify(gate)})`)
    .replace("'127.0.0.1');", `'127.0.0.1', () => require('node:fs').writeFileSync(${JSON.stringify(started)}, 'bound'));`);
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const original = await stack.apply(ApplicationProcess('rolling-http', {
        ...f.props('a'), healthUrl: f.props('a').healthUrl.replace('/health', readinessPath),
        args: ['-e', incumbentSource], listenerHandoff: 'loopback-http',
      }));
      const originalRequest = fetch(new URL('/slow', original.healthUrl), { signal: AbortSignal.timeout(10_000) });
      void originalRequest.catch(() => {});
      const update = stack.apply(ApplicationProcess('rolling-http', {
        ...f.props('b'), healthUrl: original.healthUrl, args: ['-e', candidateSource], listenerHandoff: 'loopback-http',
      }));
      void update.catch(() => {});
      const read = async () => {
        const response = await fetch(original.healthUrl);
        expect(response.status).toBe(200);
        expect(response.headers.has('x-archimancy-local-listener-check')).toBe(false);
        return response.json();
      };
      try {
        await vi.waitFor(async () => { await expect(readFile(streamStarted, 'utf8')).resolves.toBe('started'); }, { timeout: 5000 });
        await vi.waitFor(async () => { await expect(readFile(started, 'utf8')).resolves.toBe('bound'); }, { timeout: 5000 });
        expect(await read()).toMatchObject({ pid: original.pid, revision: original.configurationDigest });
        await writeFile(gate, 'ready');
        await vi.waitFor(async () => { expect(await read()).toMatchObject({ revision: f.props('b').configurationDigest }); }, { timeout: 3000 });
        expect(alive(original.pid)).toBe(true);
        await writeFile(streamGate, 'ready');
        expect(await (await originalRequest).text()).toBe('old response');
      } finally {
        await Promise.all([writeFile(gate, 'ready'), writeFile(streamGate, 'ready')]);
        await update.catch(() => {});
      }
      const successor = await update;
      expect(successor.pid).not.toBe(original.pid);
      expect(successor.healthUrl).toBe(original.healthUrl);
      expect(await read()).toMatchObject({ pid: successor.pid, revision: successor.configurationDigest });
      expect(alive(original.pid)).toBe(false);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('replaces one incompatible listener binding after reporting the reason and proving the new process', async () => {
  const listenerReplacement = vi.fn();
  let rollout: ReturnType<typeof selectApplicationProcessRollout>;
  const f = await fixture(true, undefined, undefined, undefined, {
    listenerReplacement, stageListenerHandoff: (id, listener) => rollout?.stage(id, listener) ?? false,
  });
  const healthUrl = f.props('a').healthUrl.replace('/health', '/ready');
  const siblingUrl = `http://127.0.0.1:${await allocateApplicationProcessHttpPort()}/ready`;
  const replacementUrl = `http://127.0.0.1:${await allocateApplicationProcessHttpPort()}/ready`;
  const desired = (selectedUrl: string, revision: string, refuse = false) => Effect.gen(function* () {
    const active = yield* ApplicationProcess('rolling-http', {
      ...f.props(revision), healthUrl: selectedUrl, listenerHandoff: 'loopback-http',
      ...(refuse ? { args: ['-e', 'process.exit(1)'], startupTimeoutMs: 1000 } : {}),
    });
    const sibling = yield* ApplicationProcess('sibling-http', { ...f.props('c'), healthUrl: siblingUrl, listenerHandoff: 'loopback-http' });
    return { active, sibling };
  });
  const read = async (url: string) => {
    const response = await fetch(url);
    expect(response.status).toBe(200);
    return response.json();
  };
  const currentRollout = () => {
    if (!rollout) throw new Error('Missing scoped replacement');
    return rollout;
  };
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const serving = desired(healthUrl, 'a');
      const original = await stack.apply(serving);
      const options = {
        force: false,
        beforeEffects: async (plan: Plan) => {
          expect(listenerReplacement).toHaveBeenCalledWith('rolling-http', 'listener-port-changed');
          expect(await read(healthUrl)).toMatchObject({ pid: original.active.pid });
          rollout = selectApplicationProcessRollout(plan, ApplicationProcess.Type, new Set(['rolling-http']));
          expect(rollout).toBeDefined();
        },
        isJoinedRefusal: () => rollout !== undefined,
      };
      await expect(stack.apply(desired(replacementUrl, 'b', true), options)).rejects.toBeDefined();
      await rollout?.discard();
      rollout = undefined;
      expect(await stack.apply(serving, { force: false })).toEqual(original);
      await expect(fetch(replacementUrl)).rejects.toThrow();
      listenerReplacement.mockClear();
      const updated = await stack.apply(desired(replacementUrl, 'b'), options);
      expect(await read(healthUrl)).toMatchObject({ pid: original.active.pid });
      await Promise.all(currentRollout().cutover().map(value => value.retirePrevious()));
      expect(updated.active.pid).not.toBe(original.active.pid);
      expect(updated.sibling).toEqual(original.sibling);
      expect(await read(replacementUrl)).toMatchObject({ pid: updated.active.pid });
      expect(await read(siblingUrl)).toMatchObject({ pid: original.sibling.pid });
      expect(alive(original.active.pid)).toBe(false);
      await expect(fetch(healthUrl)).rejects.toThrow();
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each(['unready status', 'unproved listener'])('restores the serving declaration when a candidate failed readiness with %s', async refusal => {
  let rollout: ReturnType<typeof selectApplicationProcessRollout>;
  const f = await fixture(true, undefined, undefined, undefined, {
    stageListenerHandoff: (id, listener) => rollout?.stage(id, listener) ?? false,
  });
  const healthUrl = f.props('a').healthUrl.replace('/health', '/ready');
  const serving = ApplicationProcess('rolling-http', { ...f.props('a'), healthUrl, listenerHandoff: 'loopback-http' });
  const source = refusal === 'unready status' ? serverSource.replace("process.env.READY === 'yes'", 'false')
    : serverSource.replace('process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK', 'undefined');
  const candidate = ApplicationProcess('rolling-http', {
    ...f.props('b'), args: ['-e', source],
    healthUrl, startupTimeoutMs: 300, listenerHandoff: 'loopback-http',
  });
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const original = await stack.apply(serving);
      await expect(stack.apply(candidate, {
        force: false,
        beforeEffects: async plan => { rollout = selectApplicationProcessRollout(plan, ApplicationProcess.Type, new Set(['rolling-http'])); },
        isJoinedRefusal: () => rollout !== undefined,
      })).rejects.toBeDefined();
      if (!rollout) throw new Error('Missing eligible rollout');
      await rollout.discard();
      rollout = undefined;
      const restored = await stack.apply(serving, { force: false });
      expect(restored).toEqual(original);
      const response = await fetch(restored.healthUrl);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ pid: original.pid, revision: original.configurationDigest });
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each([
  { succeeds: true, secondExists: true },
  { succeeds: false, secondExists: true },
  { succeeds: false, secondExists: false },
])('keeps incumbents serving while staging listeners ($succeeds, second exists: $secondExists)', async ({ succeeds, secondExists }) => {
  let rollout: ReturnType<typeof selectApplicationProcessRollout>;
  const staged = new Set<string>();
  const f = await fixture(true, undefined, undefined, undefined, { stageListenerHandoff(id, listener) {
    const accepted = rollout?.stage(id, listener) ?? false;
    if (accepted) staged.add(id);
    return accepted;
  } });
  const firstUrl = f.props('a').healthUrl.replace('/health', '/ready');
  const secondUrl = `http://127.0.0.1:${await allocateApplicationProcessHttpPort()}/ready`;
  const late = join(f.root, 'second-ready');
  const firstPid = join(f.root, 'first-candidate-pid');
  const earlySource = serverSource.replace("'127.0.0.1');",
    `'127.0.0.1', () => require('node:fs').writeFileSync(${JSON.stringify(firstPid)}, String(process.pid)));`);
  const lateSource = serverSource.replace("process.env.READY === 'yes'", `require('node:fs').existsSync(${JSON.stringify(late)})`);
  const ids = new Set(secondExists ? ['early', 'late'] : ['early']);
  const additions = secondExists ? undefined : new Set(['late']);
  const desired = (revision: 'a' | 'b') => Effect.all([
    ApplicationProcess('early', {
      ...f.props(revision), healthUrl: firstUrl, listenerHandoff: 'loopback-http',
      ...(revision === 'b' ? { args: ['-e', earlySource] } : {}),
    }),
    ...(secondExists || revision === 'b' ? [ApplicationProcess('late', {
      ...f.props(revision), healthUrl: secondUrl, listenerHandoff: 'loopback-http',
      ...(revision === 'b' ? { args: ['-e', lateSource], startupTimeoutMs: succeeds ? 10_000 : 2_500 } : {}),
    })] : []),
  ]);
  const readPids = async (includeSecond = secondExists) => Promise.all((includeSecond ? [firstUrl, secondUrl] : [firstUrl]).map(async url => {
    const response = await fetch(url);
    expect(response.status).toBe(200);
    return (await response.json()).pid;
  }));
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const serving = await stack.apply(desired('a'));
      const candidate = stack.apply(desired('b'), {
        force: false,
        beforeEffects: async plan => { rollout = selectApplicationProcessRollout(plan, ApplicationProcess.Type, ids, additions); },
        isJoinedRefusal: () => rollout !== undefined,
      });
      void candidate.catch(() => {});
      try {
        await vi.waitFor(() => expect([...staged]).toEqual(['early']), { timeout: 5_000 });
        expect(await readPids()).toEqual(serving.map(value => value.pid));
      } finally {
        if (succeeds) await writeFile(late, 'ready');
        await candidate.catch(() => {});
      }
      if (!rollout) throw new Error('Missing eligible rollout');
      if (succeeds) {
        const outputs = await candidate;
        const listeners = rollout.cutover();
        rollout = undefined;
        await Promise.all(listeners.map(listener => listener.retirePrevious()));
        expect(await readPids()).toEqual(outputs.map(value => value.pid));
        expect(serving.some(value => alive(value.pid))).toBe(false);
      } else {
        await expect(candidate).rejects.toBeDefined();
        await rollout.discard();
        rollout = undefined;
        expect(alive(Number(await readFile(firstPid, 'utf8')))).toBe(false);
        expect(await stack.apply(desired('a'), { force: false })).toEqual(serving);
        expect(await readPids()).toEqual(serving.map(value => value.pid));
        if (!secondExists) {
          await expect(fetch(secondUrl, { signal: AbortSignal.timeout(1_000) })).rejects.toThrow();
          await writeFile(late, 'ready');
          const retried = await stack.apply(desired('b'), { force: false });
          expect(await readPids(true)).toEqual(retried.map(value => value.pid));
        }
      }
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 30_000);

it('starts the fifth owned child after four become Ready while all earlier children remain alive', async () => {
  const started = new Set<number>();
  const f = await fixture(true, record => { if (record.channel === 'stdout' && record.message.includes('NEUTRAL_SPAWN')) started.add(record.pid); },
    undefined, undefined, { startupHostPolicy: { maximumConcurrentStarts: 4, maximumStartupTimeoutMs: 20_000, maximumQueueWaitMs: 20_000 }, workloadCount: () => 5 });
  const gate = join(f.root, 'open-startup-gate');
  const ports: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    const reserve = createServer(); await new Promise<void>(resolve => reserve.listen(0, '127.0.0.1', resolve));
    const address = reserve.address(); if (!address || typeof address === 'string') throw new Error('Missing port');
    ports.push(address.port); await new Promise<void>(resolve => reserve.close(() => resolve()));
  }
  const source = `const fs=require('node:fs'); const http=require('node:http'); console.log('NEUTRAL_SPAWN');
const timer=setInterval(()=>{ if(!fs.existsSync(${JSON.stringify(gate)})) return; clearInterval(timer);
const server=http.createServer((_req,res)=>res.end('ready')); server.listen(Number(process.env.PORT),'127.0.0.1');
process.on('SIGTERM',()=>server.close(()=>process.exit(0))); },10);`;
  const providers = applicationProcessProvider({ assertCurrent: f.assertCurrent,
    startupHostPolicy: { maximumConcurrentStarts: 4, maximumStartupTimeoutMs: 20_000, maximumQueueWaitMs: 20_000 }, workloadCount: () => 5,
    environment: async props => ({ PORT: new URL(props.healthUrl).port, REVISION: 'a', READY: 'yes' }),
    diagnostic: record => { if (record.channel === 'stdout' && record.message.includes('NEUTRAL_SPAWN')) started.add(record.pid); } });
  try {
    await withConfiguredApplicationAlchemyStack({ ...f.options, providers }, async stack => {
      const applying = stack.apply(Effect.all(ports.map((port, index) => ApplicationProcess('neutral-' + index,
        { ...f.props('a'), args: ['-e', source], healthUrl: `http://127.0.0.1:${port}/health`, sensitiveEnvironmentNames: [] }))));
      void applying.catch(() => {});
      try {
        await vi.waitFor(() => expect(started.size).toBe(4), { timeout: 5_000, interval: 10 });
        await new Promise(resolve => setTimeout(resolve, 50)); expect(started.size).toBe(4);
        await writeFile(gate, 'open'); const outputs = await applying;
        expect(started.size).toBe(5); expect(outputs).toHaveLength(5);
        expect([...started].every(alive)).toBe(true);
      } finally { await writeFile(gate, 'open'); await applying.catch(() => {}); }
    });
    await Promise.all([...started].map(exited));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('queue timeout never spawns the queued child and joins the already acquired child', async () => {
  const started = new Set<number>();
  const f = await fixture(true);
  const reserve = createServer(); await new Promise<void>(resolve => reserve.listen(0, '127.0.0.1', resolve));
  const address = reserve.address(); if (!address || typeof address === 'string') throw new Error('Missing port');
  const otherPort = address.port; await new Promise<void>(resolve => reserve.close(() => resolve()));
  const source = "console.log('NEUTRAL_QUEUE_HELD');setInterval(()=>{},1000);";
  const providers = applicationProcessProvider({ assertCurrent: f.assertCurrent,
    startupHostPolicy: { maximumConcurrentStarts: 1, maximumStartupTimeoutMs: 2_000, maximumQueueWaitMs: 150 }, workloadCount: () => 2,
    environment: props => f.environment(props), diagnostic: record => {
      if (record.channel === 'stdout' && record.message.includes('NEUTRAL_QUEUE_HELD')) started.add(record.pid);
    } });
  try {
    let failure: unknown;
    try { await withConfiguredApplicationAlchemyStack({ ...f.options, providers }, stack => stack.apply(Effect.all([
      ApplicationProcess('held', { ...f.props('a'), args: ['-e', source], sensitiveEnvironmentNames: [] }),
      ApplicationProcess('queued', { ...f.props('b'), args: ['-e', source], healthUrl: `http://127.0.0.1:${otherPort}/health`, sensitiveEnvironmentNames: [] }),
    ]))); } catch (cause) { failure = cause; }
    expect(startupCodes(failure)).toContain('APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT');
    expect(started.size).toBe(1); await Promise.all([...started].map(exited));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('queue timer cannot expire a child already admitted but still starting', async () => {
  const f = await fixture(true, undefined, undefined, undefined, { startupHostPolicy: {
    maximumConcurrentStarts: 1, maximumStartupTimeoutMs: 2_000, maximumQueueWaitMs: 50 }, workloadCount: () => 1 });
  const source = serverSource.replace("server.listen(Number(process.env.PORT), '127.0.0.1');", "setTimeout(()=>server.listen(Number(process.env.PORT), '127.0.0.1'),250);");
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const output = await stack.apply(ApplicationProcess('slow-active', { ...f.props('a'), args: ['-e', source] }));
      expect(alive(output.pid)).toBe(true);
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('refreshes admitted workload cardinality for later starts in the same provider lifetime', async () => {
  let count = 1;
  const f = await fixture(false, undefined, undefined, undefined, { startupHostPolicy: {
    maximumConcurrentStarts: 1, maximumStartupTimeoutMs: 2_000, maximumQueueWaitMs: 2_000 }, workloadCount: () => count });
  try {
    for (const expected of [1, 3]) {
      count = expected; let failure: unknown;
      try { await withConfiguredApplicationAlchemyStack({ ...f.options, name: 'count-' + expected }, stack => stack.apply(f.desired('a'))); }
      catch (cause) { failure = cause; }
      const diagnostic = startupFailures(failure).find(value => Reflect.get(value, 'code') === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
      expect(diagnostic).toMatchObject({ configuredStartupTimeoutMs: 250, workloadCount: expected,
        startupBatchCount: expected, startupTimeoutMs: 250 * expected });
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('keeps a host outside four startup permits until all five declared receiver workloads are Ready', async () => {
  const f = await fixture(); const gate = join(f.root, 'release-receiver-readiness');
  const started = new Set<string>(); const ready = new Set<string>();
  const ports: number[] = [];
  try {
    for (let i = 0; i < 6; i++) { const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
      const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Missing receiver port'); ports.push(address.port);
      await new Promise<void>(resolve => reservation.close(() => resolve())); }
    const allocatedPort = (index: number): number => { const port = ports[index]; if (port === undefined) throw new Error('Missing allocated fixture port'); return port; };
    const receiverPath = join(f.root, 'receiver.cjs'), hostPath = join(f.root, 'host.cjs');
    const receiverSource = `const fs=require('node:fs'),http=require('node:http'); console.log('NEUTRAL_RECEIVER');
const server=http.createServer((_request,response)=>{
  ${acknowledgeListener}
  response.writeHead(fs.existsSync(${JSON.stringify(gate)})?200:503);response.end('receiver');
});
server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
    const hostSource = `const fs=require('node:fs'),http=require('node:http'); console.log('NEUTRAL_HOST');
const server=http.createServer((_req,res)=>{res.writeHead(fs.existsSync(${JSON.stringify(gate)})?200:503);res.end('host');});
server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
    await writeFile(receiverPath, receiverSource); await writeFile(hostPath, hostSource);
    const input = localRuntimeWorkloadFixture(receiverPath, `sha256:${createHash('sha256').update(receiverSource).digest('hex')}`);
    const original = input.graph.nodes.find(node => node.kind === 'gateway'); if (original?.kind !== 'gateway') throw new Error('Missing genuine receiver');
    const receivers = [original, ...Array.from({ length: 4 }, (_, i) => ({ ...original, id: 'gateway.neutral-' + i, name: 'neutral-' + i }))];
    const host: ApplicationProviderNode = { id: 'provider.neutral-host', name: 'neutral-host', kind: 'provider', stability: 'experimental',
      interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { port: allocatedPort(5) } } };
    const artifacts: ApplicationRuntimeArtifact[] = [{ ...input.artifact, nodeId: host.id, role: 'http', source: hostPath,
      digest: `sha256:${createHash('sha256').update(hostSource).digest('hex')}`, runtimeEndpoints: receivers.map(receiver => ({ nodeId: receiver.id,
        environmentName: applicationRuntimeEndpointEnvironmentName(receiver.id) })) }, ...receivers.map(receiver => ({ ...input.artifact, nodeId: receiver.id }))];
    const compiled = compileLocalRuntimeWorkloadContributions({ ...input, cwd: f.root,
      graph: { ...input.graph, nodes: [...input.graph.nodes, ...receivers.slice(1), host] }, artifacts,
      ports: artifacts.map((artifact, i) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: allocatedPort(i === 0 ? 5 : i - 1) })) });
    const hostId = 'runtime:' + applicationRuntimeArtifactId(artifacts[0] ?? input.artifact);
    const hostDeclaration = compiled.processes.find(process => process.nodeId === hostId); if (!hostDeclaration) throw new Error('Missing host declaration');
    const receiverIds = compiled.processes.filter(process => process.nodeId !== hostId).map(process => process.nodeId);
    expect(receiverIds).toHaveLength(5); expect(hostDeclaration.dependencyNodeIds).toEqual(expect.arrayContaining(receiverIds));
    const infrastructure = new Set(compiled.processes.flatMap(process => process.dependencyNodeIds).filter(id => !receiverIds.includes(id)));
    let hostConfigured = false;
    const dependencies = LocalProvider.make(FixtureDependency, 'file:///neutral-ordering-dependency', Effect.succeed({
      start: ({ news }: LocalProvider.StartContext<FixtureDependency, LocalProvider.DefaultLocalConfig<FixtureDependency>>) => Effect.succeed({ value: news.value }),
    }));
    const processes = applicationProcessProvider({ assertCurrent: f.assertCurrent, workloadCount: () => 6,
      startupHostPolicy: { maximumConcurrentStarts: 4, maximumStartupTimeoutMs: 15000, maximumQueueWaitMs: 15000 },
      environment: async props => { if (props.configurationDigest === hostDeclaration.props.configurationDigest) {
        hostConfigured = true; expect(ready.size).toBe(5);
      }
      return Object.fromEntries(props.environmentNames.map(name => [name, name === 'HOST' ? '127.0.0.1' : ['PORT','ARCHIMANCY_HTTP_PORT','ARCHIMANCY_HEALTH_PORT'].includes(name) ? new URL(props.healthUrl).port : 'inert-slot'])); },
      diagnostic: record => { if (record.channel === 'stdout' && record.message.includes('NEUTRAL_RECEIVER')) started.add(String(record.pid)); },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => { const response = await originalFetch(...args);
      if (response.ok && response.headers.has(listenerCheckHeaderName)) ready.add(String(args[0]));
      return response; });
    try {
      await withConfiguredApplicationAlchemyStack({ ...f.options, providers: Layer.mergeAll(dependencies, processes) }, async stack => {
        const program = Effect.gen(function* () { const values: Record<string, Input<string>> = {};
          for (const id of infrastructure) { const dependency = yield* FixtureDependency(id, { value: id }); values[id] = dependency.value; }
          return yield* applicationProcessesFromCompiledRuntime(compiled, values); });
        const applying = stack.apply(program); void applying.catch(() => {});
        try { await vi.waitFor(() => expect(started.size).toBe(4), { timeout: 5000, interval: 10 }); expect(hostConfigured).toBe(false);
          await writeFile(gate, 'ready'); const outputs = await applying; expect(started.size).toBe(5); expect(hostConfigured).toBe(true);
          expect(outputs[hostId]?.pid).toBeGreaterThan(0);
        } finally { await writeFile(gate, 'ready'); await applying.catch(() => {}); }
      });
    } finally { fetchSpy.mockRestore(); }
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 30_000);


it('holds the complete compiled root pending until the host is Ready after an invocation endpoint releases its caller', async () => {
  const f = await fixture(); const gate = join(f.root, 'release-host-readiness');
  const hostReservation = createServer(); await new Promise<void>(resolve => hostReservation.listen(0, '127.0.0.1', resolve));
  const address = hostReservation.address(); if (!address || typeof address === 'string') throw new Error('Missing neutral host port');
  await new Promise<void>(resolve => hostReservation.close(() => resolve()));
  const receiverPath = join(f.root, 'receiver.cjs'), hostPath = join(f.root, 'host.cjs');
  const receiverSource = `const http=require('node:http');const server=http.createServer((_request,response)=>{
  ${acknowledgeListener}
  response.writeHead(200);response.end('receiver');
});
server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
  const hostSource = `const fs=require('node:fs'),http=require('node:http');const server=http.createServer((_req,res)=>{
res.writeHead(fs.existsSync(${JSON.stringify(gate)})?200:503);res.end('host');});
server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
  const seenPids: number[] = []; let receiverReady = false; let pendingHostObserved = false;
  try {
    await writeFile(receiverPath, receiverSource); await writeFile(hostPath, hostSource);
    const input = localRuntimeWorkloadFixture(receiverPath, `sha256:${createHash('sha256').update(receiverSource).digest('hex')}`);
    const host: ApplicationProviderNode = { id: 'provider.neutral-host', name: 'neutral-host', kind: 'provider', stability: 'experimental',
      interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { port: address.port } } };
    const hostArtifact: ApplicationRuntimeArtifact = { ...input.artifact, nodeId: host.id, role: 'http', source: hostPath,
      digest: `sha256:${createHash('sha256').update(hostSource).digest('hex')}`, runtimeEndpoints: [{ nodeId: input.artifact.nodeId,
        environmentName: applicationRuntimeEndpointEnvironmentName(input.artifact.nodeId) }] };
    const receiverArtifact: ApplicationRuntimeArtifact = { ...input.artifact, runtimeEndpoints: [{ nodeId: host.id,
      environmentName: applicationRuntimeEndpointEnvironmentName(host.id), requiredAt: 'invocation' }] };
    const compiled = compileLocalRuntimeWorkloadContributions({ ...input, cwd: f.root, graph: { ...input.graph, nodes: [...input.graph.nodes, host] },
      artifacts: [hostArtifact, receiverArtifact], ports: [{ artifactId: applicationRuntimeArtifactId(hostArtifact), port: address.port },
        { artifactId: applicationRuntimeArtifactId(receiverArtifact), port: Number(new URL(f.props('a').healthUrl).port) }] });
    const hostId = 'runtime:' + applicationRuntimeArtifactId(hostArtifact), receiverId = 'runtime:' + applicationRuntimeArtifactId(receiverArtifact);
    const hostDeclaration = compiled.processes.find(process => process.nodeId === hostId), receiverDeclaration = compiled.processes.find(process => process.nodeId === receiverId);
    if (!hostDeclaration || !receiverDeclaration) throw new Error('Missing issued neutral process declarations');
    expect(receiverDeclaration.dependencyNodeIds).not.toContain(hostId);
    expect(receiverDeclaration.props.environmentNames).toContain(applicationRuntimeEndpointEnvironmentName(host.id));
    expect(hostDeclaration.dependencyNodeIds).toContain(receiverId);
    const ids = new Set([hostId, receiverId]);
    const infrastructure = new Set(compiled.processes.flatMap(process => process.dependencyNodeIds).filter(id => !ids.has(id)));
    const dependencies = LocalProvider.make(FixtureDependency, 'file:///neutral-root-readiness-dependency', Effect.succeed({
      start: ({ news }: LocalProvider.StartContext<FixtureDependency, LocalProvider.DefaultLocalConfig<FixtureDependency>>) => Effect.succeed({ value: news.value }),
    }));
    const processes = applicationProcessProvider({ assertCurrent: f.assertCurrent, workloadCount: () => 2,
      environment: async props => {
        if (props.configurationDigest === hostDeclaration.props.configurationDigest) expect(receiverReady).toBe(true);
        return Object.fromEntries(props.environmentNames.map(name => [name, name === 'HOST' ? '127.0.0.1'
          : ['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT'].includes(name) ? new URL(props.healthUrl).port : 'inert-slot']));
      } });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
      const response = await originalFetch(...args);
      if (response.ok && response.headers.has(listenerCheckHeaderName)) receiverReady = true;
      if (String(args[0]) === hostDeclaration.props.healthUrl && response.status === 503) pendingHostObserved = true;
      return response;
    });
    try {
      await withConfiguredApplicationAlchemyStack({ ...f.options, providers: Layer.mergeAll(dependencies, processes) }, async stack => {
        const program = Effect.gen(function* () { const values: Record<string, Input<string>> = {};
          for (const id of infrastructure) { const dependency = yield* FixtureDependency(id, { value: id }); values[id] = dependency.value; }
          return yield* applicationProcessesFromCompiledRuntime(compiled, values); });
        const applying = stack.apply(program); let settled = false; void applying.then(() => { settled = true; }, () => { settled = true; });
        try {
          await vi.waitFor(async () => {
            expect(receiverReady).toBe(true);
            const response = await originalFetch(hostDeclaration.props.healthUrl, { signal: AbortSignal.timeout(500) });
            expect(response.status).toBe(503); await response.body?.cancel(); pendingHostObserved = true;
          }, { timeout: 5000, interval: 10 });
          expect(pendingHostObserved).toBe(true); expect(settled).toBe(false);
          await writeFile(gate, 'ready'); const output = await applying;
          expect(Object.keys(output).sort()).toEqual([...ids].sort());
          for (const id of ids) { const pid = output[id]?.pid; if (pid === undefined) throw new Error('Missing joined real child'); seenPids.push(pid); expect(alive(pid)).toBe(true); }
          expect((await originalFetch(hostDeclaration.props.healthUrl)).status).toBe(200);
          await stack.apply(Effect.succeed({}));
          for (const pid of seenPids) expect(alive(pid)).toBe(false);
        } finally { await writeFile(gate, 'ready'); await applying.catch(() => {}); }
      });
    } finally { fetchSpy.mockRestore(); }
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 30_000);

it('refuses a private redactor failure before spawning the actual application child', async () => {
  const failure = new Error('neutral-private-redactor-unready');
  const f = await fixture(true, undefined, () => { throw failure; });
  const source = 'throw new Error("neutral-must-not-spawn-before-redaction");';
  realCloseGate.countedSource = source; realCloseGate.spawnCount = 0;
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(
      ApplicationProcess('private-redaction-gate', { ...f.props('a'), args: ['-e', source] }))))
      .rejects.toThrow('neutral-private-redactor-unready');
    expect(realCloseGate.spawnCount).toBe(0);
  } finally {
    delete realCloseGate.countedSource; delete realCloseGate.spawnCount;
    await rm(f.root, { recursive: true, force: true });
  }
});

it('projects the observed legacy host readyz shape without inventing private target fields', async () => {
  // Public structural receipt from an owning replay: exactly ready/dependencies,
  // 18 name+ready entries, one error-bearing pending entry at index16. Values are neutral.
  const f = await fixture(false);
  const body = { ready: false, dependencies: Array.from({ length: 18 }, (_, index) => ({
    name: `neutral-dependency-${index}`, ready: index !== 16,
    ...(index === 16 ? { error: 'postgres://neutral-secret@private.invalid' } : {}),
  })) };
  const source = `const http=require('node:http');const server=http.createServer((_req,res)=>{
res.writeHead(503,{'content-type':'application/json'});res.end(${JSON.stringify(JSON.stringify(body))});
});server.listen(Number(process.env.PORT),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
  let failure: unknown;
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(
      ApplicationProcess('neutral-captured-host', { ...f.props('a'), args: ['-e', source], startupTimeoutMs: 2000 })))
      .catch(cause => { failure = cause; throw cause; })).rejects.toThrow('APPLICATION_PROCESS_READINESS_TIMEOUT');
    const details = startupFailures(failure).find(value => Reflect.get(value, 'code') === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
    if (!details) throw new Error('Missing owning timeout observation');
    expect(details).toMatchObject({ readiness: { state: 'parsed', ready: false, hasError: false,
      classification: 'remote-dependency-pending', remoteDependencyCount: 18, pendingRemoteDependencyCount: 1,
      firstPendingDependencyIndex: 16 } });
    const readiness = Reflect.get(details, 'readiness');
    const entries = readiness && typeof readiness === 'object' ? Reflect.get(readiness, 'remoteDependencies') : undefined;
    if (!Array.isArray(entries)) throw new Error('Missing observed legacy entries');
    expect(entries).toHaveLength(18);
    for (const [index, entry] of entries.entries()) {
      expect(entry).toMatchObject({ index, name: `neutral-dependency-${index}`, ready: index !== 16 });
      for (const field of ['targetNodeId', 'targetWorkloadId', 'lastHttpStatus', 'observationAgeMs', 'error', 'baseUrl']) expect(entry).not.toHaveProperty(field);
    }
    expect(entries[16]).toHaveProperty('probeOutcome', 'unavailable');
    expect(JSON.stringify(details)).not.toContain('neutral-secret');
    expect(JSON.stringify(details)).not.toContain('private.invalid');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

// typecast: Distinguish the probe fence from the enclosing startup return fence.
it.each(['probe-fence', 'return-fence'] as const)('rejects a late successful owned-child probe (%s)', async mode => {
  const f = await fixture();
  let delayFence = false, delayed = false, successfulFences = 0;
  f.assertCurrent.mockImplementation(async () => {
    if (delayFence && !delayed && ++successfulFences === (mode === 'probe-fence' ? 1 : 2)) { delayed = true; await new Promise(resolve => setTimeout(resolve, 1200)); }
  });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    const response = await originalFetch(...args);
    if (String(args[0]) === f.props('a').healthUrl && response.ok) delayFence = true;
    return response;
  });
  let failure: unknown;
  try {
    const desired = Effect.gen(function* () { return yield* ApplicationProcess('late-success', { ...f.props('a'), startupTimeoutMs: 1000 }); });
    await expect(withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(desired))
      .catch(cause => { failure = cause; throw cause; })).rejects.toThrow('APPLICATION_PROCESS_READINESS_TIMEOUT');
    expect(delayed).toBe(true);
    const details = startupFailures(failure).find(value => Reflect.get(value, 'code') === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
    expect(details).toMatchObject({ lastHttpStatus: 200, reason: 'probe-incomplete', exitCode: null });
    const pid: unknown = details && Reflect.get(details, 'pid');
    if (typeof pid !== 'number') throw new Error('Missing owned child identity');
    expect(alive(pid)).toBe(false);
  } finally { fetchSpy.mockRestore(); await rm(f.root, { recursive: true, force: true }); }
});


it('exposes source-registered host readiness at the actual root error boundary without a private diagnostic hook', async () => {
  const f = await fixture(false);
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      await stack.apply(ApplicationProcess('neutral-host', { ...f.props('a'), startupTimeoutMs: 500 }));
    })).rejects.toMatchObject({
      primaryFailure: { class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', resourceId: 'neutral-host',
        phase: 'readiness', reason: expect.stringMatching(/^(?:http-not-ready|probe-unavailable)$/u),
        lastHttpStatus: 503, pid: expect.any(Number) },
      retirementFailures: [],
    });
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 10000);


it('identifies a pre-spawn host configuration failure at the real root without exposing its private message', async () => {
  const f = await fixture(); const privateFailure = new Error('private-configuration-value');
  f.environment.mockRejectedValue(privateFailure);
  realCloseGate.countedSource = serverSource; realCloseGate.spawnCount = 0;
  try {
    let caught: unknown;
    try { await withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(ApplicationProcess('neutral-host', f.props('a')))); }
    catch (cause) { caught = cause; }
    expect(caught).toMatchObject({ primaryFailure: { class: 'Error', code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED',
      resourceId: 'neutral-host', phase: 'configuration' }, retirementFailures: [] });
    expect(realCloseGate.spawnCount).toBe(0);
    const summary = Object.getOwnPropertyDescriptor(caught, 'primaryFailure')?.value;
    expect(JSON.stringify(summary)).not.toContain('private-configuration-value');
  } finally { delete realCloseGate.countedSource; delete realCloseGate.spawnCount; await rm(f.root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === 'win32' || process.release.name !== 'node' || process.versions.bun !== undefined).each([false, true])
  ('a live pre-listener child timeout exposes only closed framed stderr with header masking=%s', async maskHeader => {
    const f = await fixture(false, undefined, maskHeader ? () => ({ privateCode: '23505' }) : undefined);
    const artifact = join(f.root, 'neutral-observed-held-child.mjs');
    const source = `const observe = globalThis[Symbol.for('archimancy.internal.startup-phase/v1')];
      observe?.('main-module-entered'); observe?.('private-constructor-pending');
      process.on('uncaughtException',()=>{}); process.on('SIGTERM',()=>process.exit(0));
      setTimeout(()=>{const failure=new Error('NEUTRAL_PRIVATE_MESSAGE'); failure.code='23505'; throw failure;},10);
      setInterval(()=>{},1000); await new Promise(()=>{});`;
    await writeFile(artifact, source);
    let failure: unknown;
    try {
      try { await withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(Effect.gen(function* () {
        return yield* ApplicationProcess('neutral-framed-stall', { ...f.props('a'), args: [artifact], startupTimeoutMs: 2000,
          sourceArtifact: { path: artifact, digest: 'sha256:' + createHash('sha256').update(source).digest('hex') } });
      }))); } catch (cause) { failure = cause; }
      const joined = applicationReaggregateFailure([failure], [], 'Neutral joined startup failure');
      expect(joined).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', reason: 'probe-unavailable',
        startup: { phase: 'private-constructor-pending', transport: 'node-preload', framedStderr: { status: 'observed',
          ...(maskHeader ? {} : { kind: 'Error', sqlState: '23505' }) } } } });
      if (maskHeader) expect(JSON.stringify(Object.getOwnPropertyDescriptor(joined, 'primaryFailure')?.value)).not.toContain('23505');
      const details = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
      expect(details).toMatchObject({ exitCode: null, signal: null });
      const text = JSON.stringify(Object.getOwnPropertyDescriptor(joined, 'primaryFailure')?.value);
      expect(text).not.toContain('NEUTRAL_PRIVATE_MESSAGE'); expect(text).not.toContain(artifact); expect(text).not.toContain('message');
      const pid: unknown = details && Reflect.get(details, 'pid'); if (typeof pid !== 'number') throw new Error('Missing actual child PID');
      expect(alive(pid)).toBe(false);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });

it.skipIf(process.platform === 'win32').each([false, true])
  ('the real direct Bun child reports unavailable framed transport without invented phases, observer failure=%s', async observerFailure => {
    // Only PATH, to find the developer's Bun; no other parent environment.
    const runtime = await promisify(execFile)(process.env.BUN_EXECUTABLE ?? 'bun', ['--no-env-file', '-e', 'console.log(process.execPath)'],
      { timeout: 5000, maxBuffer: 4096, env: process.env.PATH ? { PATH: process.env.PATH } : {} });
    const executable = runtime.stdout.trim();
    const output: string[] = [];
    const f = await fixture(false, event => output.push(event.message));
    const artifact = join(f.root, 'neutral-direct-held-child.mjs');
    const source = `console.log(JSON.stringify({runtime:process.versions.bun?'bun':'other',observerInstalled:typeof globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]==='function'}));
      process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);await new Promise(()=>{});`;
    await writeFile(artifact, source);
    realCloseGate.observationFailure = observerFailure;
    let failure: unknown;
    try {
      try { await withConfiguredApplicationAlchemyStack(f.options, stack => stack.apply(ApplicationProcess('neutral-direct-stall', {
        ...f.props('a'), executable, args: [artifact], startupTimeoutMs: 2000,
        sourceArtifact: { path: artifact, digest: 'sha256:' + createHash('sha256').update(source).digest('hex') },
      }))); } catch (cause) { failure = cause; }
      const joined = applicationReaggregateFailure([failure], [], 'Neutral direct startup failure');
      expect(joined).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', reason: 'probe-unavailable' } });
      const summary = Object.getOwnPropertyDescriptor(joined, 'primaryFailure')?.value;
      if (observerFailure) expect(summary).not.toHaveProperty('startup');
      else expect(summary.startup).toEqual({ phase: 'child-output-observed', transport: 'direct-runtime',
        firstStdoutAtUnixMs: expect.any(Number), framedStderr: { status: 'unavailable' } });
      expect(JSON.stringify(summary)).not.toMatch(/NEUTRAL_OBSERVER_FAILURE|neutral-direct-held-child|message|listener-bound|private-constructor/);
      expect(output.join('')).toContain('{"runtime":"bun","observerInstalled":false}');
      const details = startupFailures(failure).find(value => Object.getOwnPropertyDescriptor(value, 'code')?.value === 'APPLICATION_PROCESS_READINESS_TIMEOUT');
      expect(details).toMatchObject({ exitCode: null, signal: null });
      const pid: unknown = details && Reflect.get(details, 'pid'); if (typeof pid !== 'number') throw new Error('Missing actual direct child PID');
      expect(alive(pid)).toBe(false);
    } finally { delete realCloseGate.observationFailure; await rm(f.root, { recursive: true, force: true }); }
  }, 10000);

it.each(['process-environment', 'process-source-artifact'])('names the actual %s configuration callback before spawning a child', async reason => {
  const f = await fixture();
  const original = new Error('NEUTRAL_PRIVATE_CONFIGURATION_MESSAGE');
  const environment = vi.fn(async (props: ApplicationProcessProps) => {
    if (reason === 'process-environment') throw original;
    return f.environment(props);
  });
  const restartIdentity = vi.fn(async () => { throw original; });
  const providers = applicationProcessProvider({ assertCurrent: f.assertCurrent, environment, restartIdentity });
  try {
    let caught: unknown;
    try { await withConfiguredApplicationAlchemyStack({ ...f.options, providers }, stack => stack.apply(f.desired('a'))); }
    catch (cause) { caught = cause; }
    registerApplicationRecoveryFailureDiagnostic(caught, { phase: 'recovery-apply', check: 'stack-recovery-apply', elapsedMs: 12 });
    const described = applicationReaggregateFailure([caught], [], 'neutral configuration failure');
    expect(described).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED', resourceId: 'application',
      reason, recovery: { phase: 'recovery-apply', check: reason, resourceId: 'application' } } });
    expect(JSON.stringify(Reflect.get(Object(described), 'primaryFailure'))).not.toContain('NEUTRAL_PRIVATE');
    expect(restartIdentity).toHaveBeenCalledTimes(reason === 'process-source-artifact' ? 1 : 0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

// typecast: closed group-probe/signal-send test cases; no caller-supplied custody classification.
it.each(['group-probe', 'signal-send'] as const)('projects exact real-child PID/group/UID evidence after an inert %s denial', async check => {
  const f = await fixture();
  const realKill = process.kill.bind(process);
  const denied = Object.assign(new Error('NEUTRAL_DENIED_NOT_FOR_OUTPUT'), { code: 'EPERM' });
  let pid: number | undefined, injected = false, projected: unknown, heldAlive = false;
  let drainTimer: ReturnType<typeof setTimeout> | undefined, drainage: Promise<void> | undefined;
  const drain = async () => {
    injected = false; if (pid === undefined) return;
    try { realKill(-pid, 'SIGKILL'); } catch (cause) { if (!(cause instanceof Error) || Reflect.get(cause, 'code') !== 'ESRCH') throw cause; }
    await exited(pid);
  };
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (injected && pid !== undefined && target === -pid && (check === 'group-probe' ? signal === 0 : signal === 'SIGTERM')) throw denied;
    return realKill(target, signal);
  });
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const first = await stack.apply(f.desired('a')); pid = first.pid; injected = true; heldAlive = alive(pid);
      console.info(JSON.stringify({ fixture: 'neutral-inert-custody-denial', pid, check }));
      // Injected denial holds real stdio open. This test-owned timer drains the
      // exact child independently so Alchemy can return its genuine error.
      drainTimer = setTimeout(() => { drainage = drain(); void drainage.catch(() => {}); }, check === 'group-probe' ? 2000 : 1000);
      const caught = await stack.apply(f.desired('b')).then(() => { throw new Error('Expected custody refusal'); }, cause => cause);
      // Freeze this immediate boundary's projection before an enclosing boundary
      // legitimately re-groups the same original Error object.
      projected = JSON.parse(JSON.stringify(applicationReaggregateFailure([], [caught], 'neutral retirement projection')));
    })).rejects.toBeDefined();
    expect(projected).toMatchObject({ retirementFailures: [expect.objectContaining({ errno: 'EPERM', retirementCheck: check, pid, childExited: false, custody: {
      pidProbe: 'present', pgidClass: 'expected-group-observed', uidClass: 'same-user', memberClass: 'live-members',
      groupMemberCount: 1, groupLiveMemberCount: 1, groupZombieMemberCount: 0, originalPidObserved: true,
      originalPidState: 'live', originalPidGroup: 'expected', pidProbeAfterTable: 'present', custodyClass: 'expected-group-observed',
    } })] });
    expect(JSON.stringify(projected)).not.toContain('NEUTRAL_DENIED_NOT_FOR_OUTPUT');
    if (pid === undefined) throw new Error('Missing neutral child');
    expect(heldAlive).toBe(true);
    if (drainage) await drainage;
  } finally {
    if (drainTimer) clearTimeout(drainTimer);
    injected = false; kill.mockRestore();
    if (drainage) await drainage;
    // Inert denial intentionally leaves the actual neutral child held. Test-only
    // cleanup signals only the exact group created above; it is not a product
    // retry, foreign-resource cleanup, or a lifecycle-success receipt.
    if (pid !== undefined) {
      const retiredPid = pid;
      await drain();
      await vi.waitFor(() => { try { realKill(-retiredPid, 0); throw new Error('Neutral group still present'); } catch (cause) { expect(cause).toMatchObject({ code: 'ESRCH' }); } }, { timeout: 5_000 });
    }
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);


it.skipIf(process.platform === 'win32')('rechecks an initially denied owned group and joins real close before accepting reaping', async () => {
  const f = await fixture(); const realKill = process.kill.bind(process);
  let pid: number | undefined, injected = false, denials = 0, draining: Promise<void> | undefined;
  const denied = Object.assign(new Error('NEUTRAL_REAP_PROBE_ONLY'), { code: 'EPERM' });
  const cleanupGroup = async (ownedPid: number) => {
    try { realKill(-ownedPid, 'SIGKILL'); } catch (cause) { if (!(cause instanceof Error) || Reflect.get(cause, 'code') !== 'ESRCH') throw cause; }
  };
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (injected && pid !== undefined && target === -pid && signal === 0 && denials++ < 3) {
      if (!draining) { const ownedPid = pid; draining = (async () => { realKill(-ownedPid, 'SIGKILL'); await exited(ownedPid); })(); }
      throw denied;
    }
    return realKill(target, signal);
  });
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const first = await stack.apply(f.desired('a')); pid = first.pid; injected = true;
      const second = await stack.apply(f.desired('b'));
      expect(second.pid).not.toBe(first.pid);
      expect(denials).toBeGreaterThanOrEqual(3);
      if (draining) await draining;
      expect(alive(first.pid)).toBe(false);
      injected = false;
    });
  } finally {
    injected = false; kill.mockRestore();
    if (draining) await draining;
    if (pid !== undefined) await cleanupGroup(pid);
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);


it.skipIf(process.platform === 'win32')('refuses currentness loss during initial denied-group reaping without sending a signal', async () => {
  const f = await fixture(); const realKill = process.kill.bind(process);
  const denied = Object.assign(new Error('NEUTRAL_REAP_DENIED'), { code: 'EPERM' });
  const lost = new Error('NEUTRAL_REAP_CURRENTNESS_LOST');
  let pid: number | undefined, injected = false, sent = 0, timer: ReturnType<typeof setTimeout> | undefined;
  let drainage: Promise<void> | undefined;
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (injected && pid !== undefined && target === -pid) {
      if (signal === 0) { f.assertCurrent.mockRejectedValue(lost); throw denied; }
      if (signal === 'SIGTERM' || signal === 'SIGKILL') sent++;
    }
    return realKill(target, signal);
  });
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const first = await stack.apply(f.desired('a')); pid = first.pid; injected = true;
      const fixturePid = first.pid;
      timer = setTimeout(() => {
        injected = false; f.assertCurrent.mockResolvedValue(undefined);
        drainage = (async () => { realKill(-fixturePid, 'SIGKILL'); await exited(fixturePid); })();
        void drainage.catch(() => {});
      }, 2000);
      await stack.apply(f.desired('b'));
    })).rejects.toBeDefined();
    expect(sent).toBe(0);
    expect(f.assertCurrent).toHaveBeenCalled();
  } finally {
    if (timer) clearTimeout(timer);
    injected = false; f.assertCurrent.mockResolvedValue(undefined); kill.mockRestore();
    if (drainage) await drainage;
    if (pid !== undefined) await retireFixtureGroup(pid, realKill);
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);


it.skipIf(process.platform === 'win32')('reproves currentness after a successful awaited group probe before sending a signal', async () => {
  const f = await fixture(); const realKill = process.kill.bind(process);
  const lost = new Error('NEUTRAL_SIGNAL_FRONTIER_CURRENTNESS_LOST');
  let pid: number | undefined, injected = false, probes = 0, sent = 0;
  let timer: ReturnType<typeof setTimeout> | undefined, drainage: Promise<void> | undefined;
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (injected && pid !== undefined && target === -pid) {
      if (signal === 0 && ++probes === 2) f.assertCurrent.mockRejectedValue(lost);
      if (signal === 'SIGTERM' || signal === 'SIGKILL') sent++;
    }
    return realKill(target, signal);
  });
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      const first = await stack.apply(f.desired('a')); pid = first.pid; injected = true;
      const fixturePid = first.pid;
      timer = setTimeout(() => {
        injected = false; f.assertCurrent.mockResolvedValue(undefined);
        drainage = (async () => { if (alive(fixturePid)) realKill(-fixturePid, 'SIGKILL'); await exited(fixturePid); })();
        void drainage.catch(() => {});
      }, 2000);
      await stack.apply(f.desired('b'));
    })).rejects.toBeDefined();
    expect(probes).toBeGreaterThanOrEqual(2);
    expect(sent).toBe(0);
  } finally {
    if (timer) clearTimeout(timer);
    injected = false; f.assertCurrent.mockResolvedValue(undefined); kill.mockRestore();
    if (drainage) await drainage;
    if (pid !== undefined) await retireFixtureGroup(pid, realKill);
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);


// The kernel denial is injected only AFTER the real signal is delivered.
// This qualifies the real provider wait/projection, not the original OS cause.
// typecast: fixed signal cases keep this test at the two existing signal frontiers.
it.each(['SIGTERM', 'SIGKILL'] as const)('names the post-%s wait when denied group probes persist after real child exit', async signal => {
  const f = await fixture(); const realKill = process.kill.bind(process);
  const denied = Object.assign(new Error('NEUTRAL_POST_SIGNAL_DENIAL'), { code: 'EPERM' });
  let pid: number | undefined, sent = false, denials = 0, projected: unknown;
  const source = signal === 'SIGKILL' ? serverSource.replace("process.on('SIGTERM', () => server.close(() => process.exit(0)));", "process.on('SIGTERM', () => {});") : serverSource;
  const desired = (revision: string) => Effect.gen(function* () {
    return yield* ApplicationProcess('application', { ...f.props(revision), args: ['-e', source], shutdownTimeoutMs: 250 });
  });
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, requested) => {
    if (pid !== undefined && target === -pid) {
      if (sent && requested === 0) { denials++; throw denied; }
      const result = realKill(target, requested);
      if (requested === signal) sent = true;
      return result;
    }
    return realKill(target, requested);
  });
  try {
    await expect(withConfiguredApplicationAlchemyStack(f.options, async stack => {
      pid = (await stack.apply(desired('a'))).pid;
      const caught = await stack.apply(desired('b')).then(() => { throw new Error('Expected post-signal refusal'); }, cause => cause);
      projected = JSON.parse(JSON.stringify(applicationReaggregateFailure([], [caught], 'neutral post-signal refusal')));
    })).rejects.toBeDefined();
    expect(sent).toBe(true); expect(denials).toBeGreaterThan(1);
    expect(projected).toMatchObject({ retirementFailures: [expect.objectContaining({
      code: 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE', retirementCheck: 'group-probe', errno: 'EPERM',
      retirementStep: signal === 'SIGTERM' ? 'post-sigterm-wait' : 'post-sigkill-wait',
      retirementWaitElapsedMs: expect.any(Number), retirementDeniedProbeCount: expect.any(Number),
      childExited: true, custody: expect.objectContaining({ pidProbe: 'absent', pidProbeAfterTable: 'absent', groupMemberCount: 0, groupZombieMemberCount: 0 }),
    })] });
    expect(JSON.stringify(projected)).not.toContain('NEUTRAL_POST_SIGNAL_DENIAL');
  } finally {
    sent = false; kill.mockRestore();
    if (pid !== undefined) await retireFixtureGroup(pid, realKill);
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);

it('joins real close and ESRCH after transient post-SIGTERM group denial before replacing the workload', async () => {
  const f = await fixture(); const realKill = process.kill.bind(process);
  let pid: number | undefined, sent = false, denials = 0;
  const denied = Object.assign(new Error('NEUTRAL_POST_SIGNAL_TRANSIENT'), { code: 'EPERM' });
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (pid !== undefined && target === -pid) {
      if (sent && signal === 0 && denials++ < 3) throw denied;
      const result = realKill(target, signal);
      if (signal === 'SIGTERM') sent = true;
      return result;
    }
    return realKill(target, signal);
  });
  try {
    await withConfiguredApplicationAlchemyStack(f.options, async stack => {
      pid = (await stack.apply(f.desired('a'))).pid;
      const second = await stack.apply(f.desired('b'));
      expect(second.pid).not.toBe(pid); expect(denials).toBeGreaterThanOrEqual(3);
      expect(alive(pid)).toBe(false);
      expect(() => realKill(-(pid ?? 0), 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      sent = false;
    });
  } finally {
    sent = false; kill.mockRestore();
    if (pid !== undefined) await retireFixtureGroup(pid, realKill);
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);


it('replaces a real owned child after one denied post-TERM probe at an expired currentness frontier', async () => {
  const f=await fixture(),realKill=process.kill.bind(process);let pid:number|undefined,sent=false,postCurrentCalls=0,denials=0;
  const denied=Object.assign(new Error('NEUTRAL_LATE_POST_TERM'),{code:'EPERM'});
  f.assertCurrent.mockImplementation(async()=>{if(sent && ++postCurrentCalls===2)await new Promise(resolve=>setTimeout(resolve,100));});
  const desired=(revision:string)=>Effect.gen(function*(){return yield* ApplicationProcess('application',{...f.props(revision),shutdownTimeoutMs:50});});
  const kill=vi.spyOn(process,'kill').mockImplementation((target,signal)=>{
    if(pid!==undefined && target===-pid){
      if(sent && signal===0 && denials++===0)throw denied;
      const result=realKill(target,signal);if(signal==='SIGTERM')sent=true;return result;
    }
    return realKill(target,signal);
  });
  try {
    await withConfiguredApplicationAlchemyStack(f.options,async stack=>{
      pid=(await stack.apply(desired('a'))).pid;const second=await stack.apply(desired('b'));
      expect(second.pid).not.toBe(pid);expect(denials).toBe(2);expect(alive(pid)).toBe(false);
      expect(()=>realKill(-(pid??0),0)).toThrow(expect.objectContaining({code:'ESRCH'}));sent=false;
    });
  } finally {sent=false;f.assertCurrent.mockResolvedValue(undefined);kill.mockRestore();if(pid!==undefined)await retireFixtureGroup(pid,realKill);await rm(f.root,{recursive:true,force:true});}
},20_000);


it.skipIf(process.platform === 'win32')('joins an owned real child retirement after execution expires while the separate lease remains current', async () => {
  let cancelled = false, pid: number | undefined;
  const cause = new Error('neutral recovery attempt expired');
  const executionCurrent = vi.fn(async () => { if (cancelled) throw cause; });
  const leaseCurrent = vi.fn(async () => {});
  const f = await fixture(true, undefined, undefined, undefined, {
    assertCurrent: executionCurrent, assertRetirementCurrent: leaseCurrent,
  });
  const joined = withConfiguredApplicationAlchemyStack(f.options, async stack => {
    const child = await stack.apply(f.desired('a')); pid = child.pid;
    expect(alive(child.pid)).toBe(true); cancelled = true;
    await expect(executionCurrent()).rejects.toBe(cause);
  }).catch(error => error);
  try {
    // A broken guard must not strand a test-owned child before finally runs.
    await vi.waitFor(() => expect(leaseCurrent).toHaveBeenCalled(), { timeout: 5000 });
    expect(await joined).toBeUndefined();
    if (pid === undefined) throw new Error('Missing test-owned child');
    expect(alive(pid)).toBe(false);
  } finally {
    cancelled = false;
    if (pid !== undefined && alive(pid)) await retireFixtureGroup(pid, process.kill);
    await joined;
    await rm(f.root, { recursive: true, force: true });
  }
}, 12000);

it.skipIf(process.platform === 'win32')('does not signal an owned real child when the retirement lease itself is lost', async () => {
  let lost = false, pid: number | undefined;
  const cause = Object.assign(new Error('neutral actual lease lost'), { code: 'NEUTRAL_RETIREMENT_LEASE_LOST' });
  const leaseCurrent = vi.fn(async () => { if (lost) throw cause; });
  const f = await fixture(true, undefined, undefined, undefined, { assertRetirementCurrent: leaseCurrent });
  const joined = withConfiguredApplicationAlchemyStack(f.options, async stack => {
    const child = await stack.apply(f.desired('a')); pid = child.pid; lost = true;
  }).catch(error => error);
  try {
    await vi.waitFor(() => expect(leaseCurrent).toHaveBeenCalled(), { timeout: 5000 });
    if (pid === undefined) throw new Error('Missing test-owned child');
    expect(alive(pid)).toBe(true);
    // A denied finalizer can still be joining child/stream observation. It is
    // not a completion receipt. Retire only this fixture's original group.
    await retireFixtureGroup(pid, process.kill);
    expect(startupCodes(await joined)).toContain('NEUTRAL_RETIREMENT_LEASE_LOST');
  } finally {
    lost = false;
    if (pid !== undefined && alive(pid)) await retireFixtureGroup(pid, process.kill);
    await joined;
    await rm(f.root, { recursive: true, force: true });
  }
}, 12000);

it('allocates distinct ephemeral loopback ports across rapid calls without keeping probes bound', async () => {
  const ports = await Promise.all(Array.from({ length: 16 }, () => allocateApplicationProcessHttpPort()));
  expect(new Set(ports).size).toBe(ports.length);
  const server = createServer();
  try {
    const port = ports[0];
    if (port === undefined) throw new Error('Expected allocated port');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});
