import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { afterEach, expect, it, vi } from 'vitest';

// Entire lifecycle boundaries are inert: no daemon socket, compiler child,
// watcher, provider, or process driver is selected by these routing tests.
const boundaries = vi.hoisted(() => ({ open: vi.fn(), daemon: vi.fn() }));
vi.mock('@archimancy/server/local-native-operation-api', async () => {
  // static-import-exception: Vitest keeps the controller inert while reusing genuine metadata-only source issuance.
  const { captureLocalProtectedCredentialSource } = await import('@archimancy/deployment-alchemy/local-postgres');
  const { DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY } = await vi.importActual<typeof import('@archimancy/server/local-native-operation-api')>('@archimancy/server/local-native-operation-api');
  return {
    openApiLocalNativeOperationController: boundaries.open,
    captureApiLocalNativeProtectedCredentialSource: captureLocalProtectedCredentialSource,
    DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY,
  };
});
vi.mock('@archimancy/dev/server', () => ({ createDevelopmentDaemon: boundaries.daemon }));
import { runLocalDevelopmentCommand, type LocalDevelopmentCommandOptions } from '../src/local-development-command.js';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

const defaultOptions = { protectedSource: false, listenerPolicy: false, coreBudget: false, outputBudget: false };
it.each([
  { endpoints: true, admissionPhase: 'blocked' },
  { endpoints: false, admissionPhase: 'blocked' },
  { endpoints: true, admissionPhase: 'ready' },
  { endpoints: false, admissionPhase: 'ready' },
].flatMap(row => [false, true].map(queryBody => ({ ...defaultOptions, ...row, queryBody }))).concat([
  { ...defaultOptions, endpoints: true, admissionPhase: 'ready', queryBody: true, protectedSource: true },
  { ...defaultOptions, endpoints: true, admissionPhase: 'ready', queryBody: true, listenerPolicy: true },
  { ...defaultOptions, endpoints: true, admissionPhase: 'ready', queryBody: false, coreBudget: true },
  { ...defaultOptions, endpoints: true, admissionPhase: 'ready', queryBody: false, outputBudget: true },
]))('routes a PG-free server-free Local graph through the API (%j)', async ({ endpoints, admissionPhase, queryBody, protectedSource, listenerPolicy, coreBudget, outputBudget }) => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-api-route-'));
  let manifestPath: string | undefined, credentialPath: string | undefined;
  if (protectedSource) {
    await mkdir(join(root, 'protected-inputs'), { mode:0o700 });
    const protectedRoot = await realpath(join(root, 'protected-inputs')); await chmod(protectedRoot,0o700);
    credentialPath = join(protectedRoot,'token'); await writeFile(credentialPath,'neutral-cli-token',{mode:0o600});
    manifestPath=join(protectedRoot,'sources.json');await writeFile(manifestPath,JSON.stringify({
      apiVersion:'archimancy.localProtectedCredentialSources/v1alpha1',profile:'local',sources:[{
        reference:{apiVersion:'v1',kind:'Secret',namespace:'neutral-system',name:'neutral-provider',key:'token'},path:credentialPath,
      }],
    }),{mode:0o600});
  }
  const outDir = join(root, 'retained-output');
  await mkdir(join(outDir, 'typekro'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-api-route","type":"module"}');
  const entrypoint = join(root, 'application.ts');
  await writeFile(entrypoint, 'export const application = {};');
  const graph = applicationGraphFor(app('neutral-cli-api-route').composition);
  if (!graph) throw new Error('Expected authored graph');
  await writeFile(join(outDir, 'typekro', 'application-graph.json'), JSON.stringify(graph));
  // Deliberately no legacy composition, supervisor plan, or selected PG file.
  const terminal = new Error('NEUTRAL_TEST_LIFETIME_TERMINAL');
  let end: (cause: Error) => void = () => { throw new Error('Missing lifetime'); };
  const failed = new Promise<unknown>(resolve => { end = resolve; });
  const ready = { phase: 'ready', applicationState: 'ready',
    ...(endpoints ? { endpoints: [{ origin: 'http://127.0.0.1:12345' }] } : {}) };
  const controller = { admit: vi.fn(async () => ({ phase: admissionPhase, revision: admissionPhase === 'ready' ? 3 : 1 })),
    startApplication: vi.fn(async () => ready), updateApplication: vi.fn(async () => ready),
    stopApplication: vi.fn(async () => {}), close: vi.fn(async () => {}), failed,
    processManifest: () => ({ processes: [{ nodeId: 'runtime:http:server.api', kind: 'http', group: 'api', units: ['api'],
      pid: 4242, workload: { name: 'api', role: 'http' } }] }) };
  boundaries.open.mockResolvedValue(controller);
  const stopDaemon = vi.fn(async () => {});
  boundaries.daemon.mockResolvedValue({ origin: 'http://127.0.0.1:12346', sessionToken: 'neutral-session',
    bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop: stopDaemon });
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe('http://127.0.0.1:12346/v1/internal/local-operation/admit');
    expect(init?.headers).toEqual({ authorization: 'Bearer neutral-session', origin: 'http://127.0.0.1:12346',
      'x-archimancy-csrf': '1', 'content-type': 'application/json' });
    return new Response(JSON.stringify({ admission: await controller.admit() }), { status: 200 });
  });
  vi.stubGlobal('fetch', request);
  let rebuild: (() => Promise<void>) | undefined;
  let reportUpdateError: (error: Error) => void = () => { throw new Error('Missing watcher error callback'); };
  let watcherReady: () => void = () => {};
  const watching = new Promise<void>(resolve => { watcherReady = resolve; });
  const closeWatcher = vi.fn(async () => {});
  const build = vi.fn(async () => 0), stderr = vi.fn(), stdout: string[] = [];
  const driverStart = vi.fn(async () => { throw new Error('SECOND_LIFECYCLE_FORBIDDEN'); });
  const excludedPorts = [27037,27036];
  const retainedOutputBudgetBytes = 1024 ** 3;
  vi.stubEnv('NEUTRAL_DEV_DISCOVERY_VALUE', 'original');
  const running = runLocalDevelopmentCommand(entrypoint, {
    portal: false, outDir, profile: 'local',
    ...(queryBody ? { devTier: 'query-body' } : {}),
    ...(manifestPath ? { protectedCredentialSources: manifestPath } : {}),
    ...(listenerPolicy ? { excludeNativePort: excludedPorts } : {}),
    ...(coreBudget ? { maxParallelism: 6 } : {}),
    ...(outputBudget ? { retainedOutputBudgetBytes } : {}),
  },
    { cwd: root, stdout(line) { stdout.push(line); }, stderr }, { runBuild: build,
      startWatcher(options) { rebuild = () => options.rebuild([entrypoint]); reportUpdateError = options.onError; watcherReady(); return { close: closeWatcher }; },
      supervisor: { driver: { startContainer: driverStart, startProcess: driverStart,
        async waitHealthy() {}, async stop() {}, async remove() {} } } });
  excludedPorts[0] = 8080;
  // Attach the rejection observer before deliberately ending the mock lifetime.
  const completion = expect(running).rejects.toBe(terminal);
  await watching;
  try {
    expect(controller.startApplication).toHaveBeenCalledOnce();
    expect(stdout.join('\n')).toContain('Processes (1):\n  http  api');
    const configured=boundaries.open.mock.calls[0]?.[0];if(queryBody){expect(configured.localDevQueryRefresh).toBe('root-query-body');expect(configured.localRuntimeOutputReuse).toBe('eligible-http-and-query');}else{expect(configured).not.toHaveProperty('localDevQueryRefresh');expect(configured).not.toHaveProperty('localRuntimeOutputReuse');}
    const configurationEnvironment = configured.configurationEnvironment;
    expect(Object.getPrototypeOf(configurationEnvironment) === Object.prototype).toBe(true);
    vi.stubEnv('NEUTRAL_DEV_DISCOVERY_VALUE', 'changed');
    expect(configurationEnvironment.NEUTRAL_DEV_DISCOVERY_VALUE).toBe('original');
    if(listenerPolicy){expect(configured.localRuntimeListenerHostPolicy).toEqual({excludedPorts:[27036,27037]});expect(Object.isFrozen(configured.localRuntimeListenerHostPolicy.excludedPorts)).toBe(true);}else expect(configured).not.toHaveProperty('localRuntimeListenerHostPolicy');
    if(coreBudget)expect(configured.localRuntimePreflightHostPolicy).toEqual({heapMiB:2048,timeoutMs:60_000,maxParallelism:6});else expect(configured).not.toHaveProperty('localRuntimePreflightHostPolicy');
    if (outputBudget) {
      expect(configured.retainedOutputBudgetBytes).toBe(retainedOutputBudgetBytes);
      expect(build).toHaveBeenCalledWith(entrypoint, expect.objectContaining({ retainedOutputBudgetBytes }), expect.anything());
    } else {
      expect(configured).not.toHaveProperty('retainedOutputBudgetBytes');
      expect(build).toHaveBeenCalledWith(entrypoint, expect.not.objectContaining({ retainedOutputBudgetBytes: expect.anything() }), expect.anything());
    }
    if(protectedSource){const sources=configured.protectedCredentialSources;expect(sources).toHaveLength(1);expect(Object.isFrozen(sources)).toBe(true);expect(sources[0].identity.path).toBe(credentialPath);expect(sources[0].reference).toEqual({apiVersion:'v1',kind:'Secret',namespace:'neutral-system',name:'neutral-provider',key:'token'});expect(JSON.stringify(configured).includes('neutral-cli-token')).toBe(false);}else expect(configured).not.toHaveProperty('protectedCredentialSources');
    expect(rebuild).toBeDefined();
    const updateFailure = new Error('NEUTRAL_API_UPDATE_FAILED');
    controller.updateApplication.mockRejectedValueOnce(updateFailure);
    await expect(rebuild?.()).rejects.toBe(updateFailure);
    reportUpdateError(updateFailure);
    const readState = boundaries.daemon.mock.calls[0]?.[0]?.state;
    expect(await readState()).toMatchObject({ application: { state: 'failed' } });
    expect(stderr).toHaveBeenCalledExactlyOnceWith('API-owned source update failed: NEUTRAL_API_UPDATE_FAILED');
    expect(controller.stopApplication).not.toHaveBeenCalled();
    expect(controller.close).not.toHaveBeenCalled();
    expect(closeWatcher).not.toHaveBeenCalled();
    await rebuild?.();
    await rebuild?.();
    expect(await readState()).toMatchObject({ application: { state: 'ready',
      message: 'The updated application is ready under the same API operation claim.' } });
    expect(boundaries.open).toHaveBeenCalledOnce();
    expect(controller.updateApplication).toHaveBeenCalledTimes(3);expect(controller.updateApplication.mock.calls).toEqual([[],[],[]]);
    expect(build).toHaveBeenCalledOnce();
    expect(driverStart).not.toHaveBeenCalled();
    expect(await readFile(entrypoint, 'utf8')).toBe('export const application = {};');
  } finally { end(terminal); await completion; }
  expect(controller.stopApplication).toHaveBeenCalledOnce();
  expect(controller.close).toHaveBeenCalledOnce();
  expect(closeWatcher).toHaveBeenCalledOnce();
  expect(stopDaemon).toHaveBeenCalledOnce();
});

it('refuses an explicit retained output budget above the host ceiling before setup', async () => {
  const build = vi.fn(async () => 0);
  await expect(runLocalDevelopmentCommand('/not-selected/app.ts', { retainedOutputBudgetBytes: 2 * 1024 ** 3 + 1 },
    { cwd: '/directory-that-must-not-be-read', stdout() {}, stderr() {} }, { runBuild: build }))
    .rejects.toThrow('Invalid retained artifact budget');
  expect(build).not.toHaveBeenCalled();
  expect(boundaries.open).not.toHaveBeenCalled();
  expect(boundaries.daemon).not.toHaveBeenCalled();
});

const listenerPolicyUnsupportedModes: readonly Partial<LocalDevelopmentCommandOptions>[] = [
  {target:'aws-local'}, {status:true}, {reset:true}, {retainOnlyTransition:'retained.json'},
];
it.each(listenerPolicyUnsupportedModes)('refuses native listener policy in unrelated modes before asynchronous setup (%j)', async mode => {
  const build=vi.fn(async()=>0);
  await expect(runLocalDevelopmentCommand('/not-selected/app.ts',{...mode,excludeNativePort:[27036]},
    {cwd:'/directory-that-must-not-be-read',stdout(){},stderr(){}},{runBuild:build}))
    .rejects.toThrow('LOCAL_DEVELOPMENT_LISTENER_POLICY_OPTIONS_UNSUPPORTED');
  expect(build).not.toHaveBeenCalled();expect(boundaries.open).not.toHaveBeenCalled();expect(boundaries.daemon).not.toHaveBeenCalled();
});

it.each([[0],[65536],[27036,27036],[NaN],Array.from({length:257},(_,index)=>index+1)].map(excludedPorts=>({excludedPorts})))(
  'refuses malformed listener policies before input reads (%j)',async ({excludedPorts})=>{
    const build=vi.fn(async()=>0);
    await expect(runLocalDevelopmentCommand('/not-selected/app.ts',{excludeNativePort:excludedPorts},
      {cwd:'/directory-that-must-not-be-read',stdout(){},stderr(){}},{runBuild:build}))
      .rejects.toThrow('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
    expect(build).not.toHaveBeenCalled();expect(boundaries.open).not.toHaveBeenCalled();expect(boundaries.daemon).not.toHaveBeenCalled();
  });

it('has no Local supervisor fallback after API admission refusal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-api-refusal-'));
  const outDir = join(root, 'retained-output');
  await mkdir(join(outDir, 'typekro'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-api-refusal"}');
  const graph = applicationGraphFor(app('neutral-cli-api-refusal').composition);
  await writeFile(join(outDir, 'typekro', 'application-graph.json'), JSON.stringify(graph));
  const close = vi.fn(async () => {}), start = vi.fn();
  boundaries.open.mockResolvedValue({ close, startApplication: start });
  const stop = vi.fn(async () => {});
  boundaries.daemon.mockResolvedValue({ origin: 'http://127.0.0.1:12346', sessionToken: 'neutral-session',
    bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('NEUTRAL_REFUSAL', { status: 409 })));
  await expect(runLocalDevelopmentCommand(join(root, 'application.ts'), { portal: false, outDir },
    { cwd: root, stdout() {}, stderr() {} }, { async runBuild() { return 0; } })).rejects.toThrow('LOCAL_NATIVE_OPERATION_API_REJECTED');
  expect(start).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
});

it('reports an admission failure before joining a retirement that never settles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-api-unsettled-close-'));
  const outDir = join(root, 'retained-output');
  await mkdir(join(outDir, 'typekro'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-api-unsettled-close"}');
  const graph = applicationGraphFor(app('neutral-cli-api-unsettled-close').composition);
  await writeFile(join(outDir, 'typekro', 'application-graph.json'), JSON.stringify(graph));
  let closeCalled: () => void = () => {};
  const closing = new Promise<void>(resolve => { closeCalled = resolve; });
  // The retirement holds nothing that keeps the process alive and never settles.
  const close = vi.fn(() => { closeCalled(); return new Promise<void>(() => {}); });
  boundaries.open.mockResolvedValue({ close, startApplication: vi.fn() });
  boundaries.daemon.mockResolvedValue({ origin: 'http://127.0.0.1:12347', sessionToken: 'neutral-session',
    bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop: vi.fn(async () => {}) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('NEUTRAL_ADMISSION_CAUSE', { status: 422 })));
  const stderr: string[] = [];
  void runLocalDevelopmentCommand(join(root, 'application.ts'), { portal: false, outDir },
    { cwd: root, stdout() {}, stderr(line) { stderr.push(line); } }, { async runBuild() { return 0; } });
  await closing;
  expect(stderr.join('\n')).toContain('NEUTRAL_ADMISSION_CAUSE');
});

it('refuses a legacy retain-only transition before compilation or API admission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-api-transition-'));
  await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-api-transition"}');
  const build = vi.fn(async () => 0);
  await expect(runLocalDevelopmentCommand(join(root, 'application.ts'),
    { portal: false, retainOnlyTransition: 'legacy-transition.json' },
    { cwd: root, stdout() {}, stderr() {} }, { runBuild: build }))
    .rejects.toThrow('LOCAL_DEVELOPMENT_API_TRANSITION_UNSUPPORTED');
  expect(build).not.toHaveBeenCalled();
  expect(boundaries.open).not.toHaveBeenCalled();
  expect(boundaries.daemon).not.toHaveBeenCalled();
});

it.each([
  ['CHOKIDAR_USEPOLLING', 'false'], ['CHOKIDAR_INTERVAL', '5000'],
])('refuses incompatible source detection %s before compilation or API admission', async (key, value) => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-watch-policy-'));
  await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-watch-policy"}');
  vi.stubEnv(key, value); const build = vi.fn(async () => 0);
  await expect(runLocalDevelopmentCommand(join(root, 'application.ts'), { portal: false },
    { cwd: root, stdout() {}, stderr() {} }, { runBuild: build }))
    .rejects.toThrow('LOCAL_DEVELOPMENT_WATCH_POLICY_UNSUPPORTED');
  expect(build).not.toHaveBeenCalled(); expect(boundaries.open).not.toHaveBeenCalled();
  expect(boundaries.daemon).not.toHaveBeenCalled();
});

it.each(['unknown','query-body'] )('refuses an invalid or nonlocal DEV tier %s before compilation or API opening',async tier=>{const root=await mkdtemp(join(tmpdir(),'neutral-cli-dev-tier-'));await writeFile(join(root,'package.json'),'{}');const build=vi.fn(async()=>0);await expect(Reflect.apply(runLocalDevelopmentCommand,undefined,[join(root,'app.ts'),{devTier:tier,target:tier==='query-body'?'aws-local':'local'},{cwd:root,stdout(){},stderr(){}},{runBuild:build}])).rejects.toThrow('LOCAL_DEVELOPMENT_DEV_TIER_UNSUPPORTED');expect(build).not.toHaveBeenCalled();expect(boundaries.open).not.toHaveBeenCalled();});


const protectedSourceUnsupportedModes: readonly Partial<LocalDevelopmentCommandOptions>[] = [{target:'aws-local'}, {status:true}, {reset:true}, {retainOnlyTransition:'retained.json'}];
it.each(protectedSourceUnsupportedModes)(
  'refuses protected-source input in an unrelated command mode before capture or lifecycle (%j)',async mode=>{
    const root=await mkdtemp(join(tmpdir(),'neutral-cli-source-mode-'));await writeFile(join(root,'package.json'),'{}');const build=vi.fn(async()=>0);
    await expect(runLocalDevelopmentCommand(join(root,'app.ts'),{...mode,protectedCredentialSources:'/not-selected/sources.json',portal:false},
      {cwd:root,stdout(){},stderr(){}},{runBuild:build})).rejects.toThrow('LOCAL_DEVELOPMENT_PROTECTED_CREDENTIAL_OPTIONS_UNSUPPORTED');
    expect(build).not.toHaveBeenCalled();expect(boundaries.open).not.toHaveBeenCalled();expect(boundaries.daemon).not.toHaveBeenCalled();
  });


it('closes the existing inert Builder if the explicit manifest profile refuses before compilation',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'neutral-cli-profile-source-')));await chmod(root,0o700);await writeFile(join(root,'package.json'),'{}');
  const manifest=join(root,'sources.json');await writeFile(manifest,JSON.stringify({apiVersion:'archimancy.localProtectedCredentialSources/v1alpha1',profile:'other',sources:[]}),{mode:0o600});
  const stop=vi.fn(async()=>{}),build=vi.fn(async()=>0);
  boundaries.daemon.mockResolvedValue({origin:'http://127.0.0.1:12346',sessionToken:'neutral-session',bridgeToken:'neutral-bridge',start:vi.fn(async()=>{}),stop});
  await expect(runLocalDevelopmentCommand(join(root,'app.ts'),{portal:false,profile:'local',protectedCredentialSources:manifest},
    {cwd:root,stdout(){},stderr(){}},{runBuild:build})).rejects.toThrow('LOCAL_DEVELOPMENT_PROTECTED_CREDENTIAL_MANIFEST_INVALID');
  expect(build).not.toHaveBeenCalled();expect(boundaries.open).not.toHaveBeenCalled();expect(stop).toHaveBeenCalledOnce();
});
