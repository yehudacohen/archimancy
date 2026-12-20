// Real bounded private publisher/retention storage, no compiler/Worker, Docker,
// SQL, child process or launch grant. This is the same factory used by the issuer.
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { captureLocalNativeOutputReuseOwner, createApiLocalNativeCompilerIssuer, withLocalNativeGenerationQualification } from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const policy = (maximumPins = 2) => ({ maximumGenerations: 2, maximumStoredBytes: 8192, maximumPins,
  inventory: { maximumEntries: 32, maximumBytes: 4096, maximumDepth: 4 } });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-generation-qualification-')));
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}

it('keeps real issuer output retention absent outside the private scope', async () => {
  const f = await fixture();
  const owner = await captureLocalNativeOutputReuseOwner('eligible-http-and-query').create(join(f.root, 'placement'));
  try { expect(owner.generations).toBeUndefined(); expect(owner.retentionObservation()).toBeUndefined(); }
  finally { await owner.close(); await f.close(); }
});

it('captures immutable bounds before awaiting or leaving the private qualification scope', async () => {
  const f = await fixture(), supplied = policy();
  const captured = withLocalNativeGenerationQualification(supplied, () => captureLocalNativeOutputReuseOwner('eligible-http-and-query'));
  supplied.maximumPins = 99; supplied.inventory.maximumBytes = 999999;
  await Promise.resolve();
  const owner = await captured.create(join(f.root, 'placement'));
  try {
    expect(owner.retentionObservation()).toMatchObject({ maximumPins: 2, maximumGenerations: 2, maximumStoredBytes: 8192 });
    if (!owner.generations) throw new Error('MISSING_QUALIFICATION_RETENTION');
    await owner.generations.allocate('a'.repeat(64));
    expect(owner.retentionObservation()).toMatchObject({ allocatedGenerations: 1, chargedBytes: 4096 });
  } finally { await owner.close(); await f.close(); }
});

it('isolates concurrent scopes and does not leak qualification into later issuers', async () => {
  const f = await fixture();
  const [one, two] = await Promise.all([2, 7].map(maximumPins => withLocalNativeGenerationQualification(policy(maximumPins), async () => {
    await Promise.resolve(); return captureLocalNativeOutputReuseOwner('eligible-http');
  })));
  if (!one || !two) throw new Error('MISSING_CONCURRENT_QUALIFICATION');
  const owners = await Promise.all([one.create(join(f.root, 'one')), two.create(join(f.root, 'two')),
    captureLocalNativeOutputReuseOwner('eligible-http').create(join(f.root, 'plain'))]);
  try {
    expect(owners[0].retentionObservation()?.maximumPins).toBe(2);
    expect(owners[1].retentionObservation()?.maximumPins).toBe(7);
    expect(owners[2].generations).toBeUndefined();
  } finally { await Promise.all(owners.map(owner => owner.close())); await f.close(); }
});

it('refuses invalid/accessor policy before callback execution or storage, with no implicit reuse opt-in', async () => {
  const f = await fixture(); let reads = 0, callbacks = 0;
  try {
    const accessor = { ...policy(), get maximumPins(): number { reads++; throw new Error('MUST_NOT_READ'); } };
    expect(() => withLocalNativeGenerationQualification(accessor, () => { callbacks++; })).toThrow('RETENTION_UNISSUED');
    expect(reads).toBe(0); expect(callbacks).toBe(0);
    expect(() => withLocalNativeGenerationQualification(policy(), () => captureLocalNativeOutputReuseOwner(undefined)))
      .toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_POLICY_INVALID');
    expect(await readdir(f.root)).toEqual([]);
    expect(() => withLocalNativeGenerationQualification({ ...policy(), maximumPins: -1 }, () => { callbacks++; }))
      .toThrow('RETENTION_UNISSUED');
    expect(callbacks).toBe(0);
  } finally { await f.close(); }
});

it('keeps a zero-capacity qualification refusal inside the existing clean-fallback policy', async () => {
  const f = await fixture();
  const captured = withLocalNativeGenerationQualification({ ...policy(), maximumGenerations: 0 },
    () => captureLocalNativeOutputReuseOwner('eligible-http-and-query'));
  const owner = await captured.create(join(f.root, 'placement'));
  try {
    if (!owner.generations) throw new Error('MISSING_QUALIFICATION_RETENTION');
    await expect(owner.generations.allocate('a'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    expect(owner.retentionObservation()).toMatchObject({ allocatedGenerations: 0, generationCountRefusals: 1 });
    expect(await readdir(f.root)).toEqual(['placement']);
  } finally { await owner.close(); await f.close(); }
});

it('captures through the real issuer constructor before any source discovery or storage write', async () => {
  const f = await fixture();
  const input: Parameters<typeof createApiLocalNativeCompilerIssuer>[0] = { application: 'neutral-generation-api', operationId: 'development', entrypoint: join(f.root, 'unread.ts'),
    compositionName: 'composition', profile: 'local', privateArtifactRoot: join(f.root, 'artifacts'),
    releasedSnapshotRoot: join(f.root, 'unread-snapshot'), configurationEnvironment: {}, environment: 'fresh',
    genericSupervisorRecordPaths: [join(f.root, 'unread-supervisor.json')] };
  try {
    // Would not throw if the actual issuer stopped capturing the private scope.
    expect(() => withLocalNativeGenerationQualification(policy(), () => createApiLocalNativeCompilerIssuer(input)))
      .toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_POLICY_INVALID');
    const issuer = withLocalNativeGenerationQualification(policy(), () => createApiLocalNativeCompilerIssuer({
      ...input, localRuntimeOutputReuse: 'eligible-http-and-query',
    }));
    await issuer.close();
    expect(await readdir(f.root)).toEqual([]);
  } finally { await f.close(); }
});

it('refuses missing reuse opt-in before controller storage or source discovery', async () => {
  const f = await fixture();
  const input: Parameters<typeof openApiLocalNativeOperationController>[0] = { application: 'neutral-generation-controller', operationId: 'development', entrypoint: join(f.root, 'unread.ts'),
    compositionName: 'composition', profile: 'local', privateArtifactRoot: join(f.root, 'artifacts'), stateRoot: join(f.root, 'state'),
    releasedSnapshotRoot: join(f.root, 'unread-snapshot'), configurationEnvironment: {}, environment: 'fresh',
    apiOwner: 'neutral-qualification-owner', genericSupervisorRecordPaths: [join(f.root, 'unread-supervisor.json')] };
  try {
    await expect(withLocalNativeGenerationQualification(policy(), () => openApiLocalNativeOperationController(input)))
      .rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_POLICY_INVALID');
    expect(await readdir(f.root)).toEqual([]);
  } finally { await f.close(); }
});

it('captures normal explicit host capacity without private scope and keeps DEV defaults unchanged', async () => {
  const f = await fixture(), supplied = policy(3);
  const explicit = captureLocalNativeOutputReuseOwner('eligible-http-and-query', 'root-query-body', supplied);
  supplied.maximumPins = 99; supplied.inventory.maximumBytes = 999999;
  const owner = await explicit.create(join(f.root, 'explicit'));
  const compatibility = await captureLocalNativeOutputReuseOwner('eligible-http-and-query', 'root-query-body').create(join(f.root, 'defaults'));
  try {
    expect(owner.retentionObservation()).toMatchObject({ maximumPins: 3, maximumGenerations: 2, maximumStoredBytes: 8192 });
    if (!owner.generations) throw new Error('MISSING_EXPLICIT_HOST_STORAGE');
    await owner.generations.allocate('a'.repeat(64));
    expect(owner.retentionObservation()?.chargedBytes).toBe(4096);
    expect(compatibility.retentionObservation()).toMatchObject({ maximumPins: 16, maximumGenerations: 8, maximumStoredBytes: 8 * 1024 * 1024 * 1024 });
  } finally { await owner.close(); await compatibility.close(); await f.close(); }
});

it('rejects conflicting capacity sources and missing reuse instead of silently increasing bounds', () => {
  expect(() => withLocalNativeGenerationQualification(policy(), () =>
    captureLocalNativeOutputReuseOwner('eligible-http-and-query', 'root-query-body', policy()))).toThrow('LOCAL_RUNTIME_GENERATION_POLICY_SOURCE_CONFLICT');
  expect(() => captureLocalNativeOutputReuseOwner(undefined, undefined, policy())).toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_POLICY_INVALID');
});


function normalPolicyInput(root: string): Parameters<typeof openApiLocalNativeOperationController>[0] {
  return { application: 'neutral-normal-generation-policy', operationId: 'development',
    entrypoint: join(root, 'unread.ts'), compositionName: 'composition', profile: 'local', privateArtifactRoot: join(root, 'artifacts'), stateRoot: join(root, 'state'),
    releasedSnapshotRoot: join(root, 'unread-snapshot'), configurationEnvironment: {}, environment: 'fresh', apiOwner: 'neutral-owner',
    genericSupervisorRecordPaths: [join(root, 'unread-supervisor.json')], localRuntimeOutputReuse: 'eligible-http-and-query', localDevQueryRefresh: 'root-query-body' };
}
async function rejectNormalPolicy(role: 'controller' | 'issuer', kind: 'accessor' | 'inventory' | 'proxy') {
  const f = await fixture(); let reads = 0;
  try {
    const supplied = kind === 'accessor' ? { ...policy(), get maximumPins(): number { reads++; throw new Error('PRIVATE_SENTINEL'); } }
      : kind === 'inventory' ? { ...policy(), inventory: { ...policy().inventory, maximumBytes: -1 } }
      : new Proxy(policy(), { ownKeys() { reads++; throw new Error('PRIVATE_SENTINEL'); } });
    const expected = kind === 'inventory' ? 'LOCAL_RUNTIME_GENERATION_INVENTORY_INVALID' : 'LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED';
    const input = { ...normalPolicyInput(f.root), localRuntimeGenerationRetentionHostPolicy: supplied };
    if (role === 'controller') await expect(openApiLocalNativeOperationController(input)).rejects.toThrow(expected);
    else expect(() => createApiLocalNativeCompilerIssuer(input)).toThrow(expected);
    expect(reads).toBe(0); expect(await readdir(f.root)).toEqual([]);
  } finally { await f.close(); }
}
it('normal controller rejects capacity accessors before writes', () => rejectNormalPolicy('controller', 'accessor'));
it('normal issuer rejects capacity accessors before writes', () => rejectNormalPolicy('issuer', 'accessor'));
it('normal controller retains exact nested inventory refusal before writes', () => rejectNormalPolicy('controller', 'inventory'));
it('normal issuer retains exact nested inventory refusal before writes', () => rejectNormalPolicy('issuer', 'inventory'));
it('normal controller rejects capacity proxy hooks before writes', () => rejectNormalPolicy('controller', 'proxy'));
it('normal issuer rejects capacity proxy hooks before writes', () => rejectNormalPolicy('issuer', 'proxy'));
it('normal controller rejects conflicting qualification policy before writes', async () => {
  const f = await fixture();
  try {
    await expect(withLocalNativeGenerationQualification(policy(), () => openApiLocalNativeOperationController({
      ...normalPolicyInput(f.root), localRuntimeGenerationRetentionHostPolicy: policy(),
    }))).rejects.toThrow('LOCAL_RUNTIME_GENERATION_POLICY_SOURCE_CONFLICT');
    expect(await readdir(f.root)).toEqual([]);
  } finally { await f.close(); }
});
it('normal issuer accepts valid explicit host capacity and closes without opening storage', async () => {
  const f = await fixture();
  try {
    const issuer = createApiLocalNativeCompilerIssuer({ ...normalPolicyInput(f.root), localRuntimeGenerationRetentionHostPolicy: policy() });
    await issuer.close(); expect(await readdir(f.root)).toEqual([]);
  } finally { await f.close(); }
});

it('gives the required query-body tier retention room for an application output larger than 256 MiB', async () => {
  const f = await fixture();
  const owner = await captureLocalNativeOutputReuseOwner('eligible-http-and-query', 'root-query-body').create(join(f.root, 'placement'));
  try {
    if (!owner.generations) throw new Error('MISSING_DEV_QUERY_RETENTION');
    await owner.generations.allocate('a'.repeat(64));
    // Allocation reserves one inventory bound; a first boot must not be refused for an output this size.
    expect(owner.retentionObservation()?.chargedBytes).toBeGreaterThan(300 * 1024 * 1024);
    await owner.generations.allocate('b'.repeat(64));
    expect(owner.retentionObservation()).toMatchObject({ allocatedGenerations: 2, storedBytesRefusals: 0, generationCountRefusals: 0 });
  } finally { await owner.close(); await f.close(); }
});
