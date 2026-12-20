import { expect, it } from 'vitest';
import { createApplicationRuntimeExecutionFiles, parseApplicationRuntimeExecutionFiles,
  type ApplicationRuntimeExecutionFile } from '../src/runtime-execution-files.js';
import { validateApplicationRuntimeArtifact, type ApplicationRuntimeArtifact } from '../src/runtime-artifact.js';
import { digestApplicationDeploymentValue } from '../src/serialization.js';

function files(): ApplicationRuntimeExecutionFile[] {
  return [
    { path: 'runtime.mjs', kind: 'entrypoint', bytes: 12, mode: 0o600, digest: `sha256:${'a'.repeat(64)}` },
    { path: 'Dockerfile', kind: 'dockerfile', bytes: 34, mode: 0o644, digest: `sha256:${'b'.repeat(64)}` },
    { path: '.dockerignore', kind: 'dockerignore', bytes: 56, mode: 0o644, digest: `sha256:${'c'.repeat(64)}` },
  ];
}
it('canonicalizes and freezes data without granting nominal emitter or execution authority', () => {
  const input = files(), value = createApplicationRuntimeExecutionFiles(input);
  expect(value).toEqual(createApplicationRuntimeExecutionFiles([...input].reverse()));
  expect(value.files.map(row => row.path)).toEqual(['.dockerignore', 'Dockerfile', 'runtime.mjs']);
  expect(parseApplicationRuntimeExecutionFiles(JSON.parse(JSON.stringify(value)))).toEqual(value);
  expect(Object.isFrozen(value.files[0])).toBe(true);
  input[0] = { ...input[0], path: 'other.mjs', kind: 'entrypoint', bytes: 0, mode: 0o600, digest: `sha256:${'d'.repeat(64)}` };
  expect(value.files.map(row => row.path)).not.toContain('other.mjs');
});
it.each([
  '../escape', '/absolute', 'nested/runtime.mjs', 'a\\b', 'C:runtime.mjs', '..', '.', 'bad\nname', '',
])('rejects a non-local file name before any path is selected: %j', path => {
  const input = files(), first = input[0]; if (!first) throw new Error('MISSING_FIXTURE');
  input[0] = { ...first, path };
  expect(() => createApplicationRuntimeExecutionFiles(input)).toThrow('RUNTIME_EXECUTION_FILES_INVALID');
});
it('rejects version/digest/shape/cardinality changes rather than dropping a present contract', () => {
  const contract = createApplicationRuntimeExecutionFiles(files());
  for (const value of [null, {}, { ...contract, apiVersion: 'future' }, { ...contract, coverage: 'complete-native-closure' },
    { ...contract, digest: `sha256:${'0'.repeat(64)}` }, { ...contract, extra: true },
    { ...contract, files: contract.files.slice(1) }, { ...contract, files: [...contract.files, contract.files[0]] },
    { ...contract, files: contract.files.map(row => ({ ...row, bytes: -1 })) },
    { ...contract, files: contract.files.map(row => ({ ...row, mode: 0o1000 })) },
    { ...contract, files: contract.files.map(row => ({ ...row, digest: 'not-a-digest' })) },
    { ...contract, files: contract.files.map(row => ({ ...row, kind: 'metadata' })) },
  ]) expect(parseApplicationRuntimeExecutionFiles(value)).toBeUndefined();
});
it('refuses accessors without invoking them and returns a fresh immutable data snapshot', () => {
  const contract = createApplicationRuntimeExecutionFiles(files()); let reads = 0;
  expect(parseApplicationRuntimeExecutionFiles({ ...contract, get files() { reads++; throw new Error('NOT_READ'); } })).toBeUndefined();
  const row = contract.files[0]; if (!row) throw new Error('MISSING_FIXTURE');
  expect(parseApplicationRuntimeExecutionFiles({ ...contract,
    files: [{ ...row, get path() { reads++; throw new Error('NOT_READ'); } }, ...contract.files.slice(1)] })).toBeUndefined();
  const array = [...contract.files]; Object.defineProperty(array, '0', { enumerable: true, get() { reads++; throw new Error('NOT_READ'); } });
  expect(parseApplicationRuntimeExecutionFiles({ ...contract, files: array })).toBeUndefined();
  expect(reads).toBe(0);
});
it('preserves legacy omission and makes an invalid present contract an artifact validation error', () => {
  const base: ApplicationRuntimeArtifact = { name: 'receiver', nodeId: 'gateway.receiver', role: 'reactive',
    source: '/owned/runtime.mjs', digest: `sha256:${'a'.repeat(64)}`, container: {
      image: 'neutral', imageName: 'neutral', tag: 'neutral', baseImage: 'neutral', contextPath: '/owned',
      dockerfilePath: '/owned/Dockerfile', entrypoint: '/app/runtime.mjs', command: ['node', '/app/runtime.mjs'], sourceDigest: `sha256:${'b'.repeat(64)}`,
    } };
  expect(validateApplicationRuntimeArtifact(base)).toEqual([]);
  const container = base.container; if (!container) throw new Error('MISSING_FIXTURE');
  const contract = createApplicationRuntimeExecutionFiles(files());
  expect(validateApplicationRuntimeArtifact({ ...base, container: { ...container, executionFiles: contract } })).toEqual([]);
  expect(validateApplicationRuntimeArtifact({ ...base, container: { ...container,
    executionFiles: { ...contract, digest: `sha256:${'0'.repeat(64)}` } } }))
    .toContain('container.executionFiles must be an exact supported emitted file contract');
});


it('keeps v1 bytes stable and carries bounded nested modules only in explicit v2 data',()=>{
  const legacy=createApplicationRuntimeExecutionFiles(files());expect(legacy.apiVersion).toBe('archimancy.runtimeExecutionFiles/v1alpha1');
  const base=files(),entry=base[0],docker=base[1],ignore=base[2];if(!entry||!docker||!ignore)throw Error('FIXTURE');
  const shared=[{...entry,path:'alpha/runtime.mjs'},{...entry,kind:'module',path:'chunks/a.mjs'},
    {...entry,kind:'module',path:'chunks/b.mjs'},{...docker,path:'alpha/Dockerfile'},{...ignore,path:'alpha/Dockerfile.dockerignore'}];
  // Deliberately construct DATA, not an emitter/publisher/execution token.
  const value=Reflect.apply(createApplicationRuntimeExecutionFiles,undefined,[shared]);
  expect(value.apiVersion).toBe('archimancy.runtimeExecutionFiles/v2alpha1');
  expect(parseApplicationRuntimeExecutionFiles(JSON.parse(JSON.stringify(value)))).toEqual(value);
  expect(parseApplicationRuntimeExecutionFiles({...value,apiVersion:legacy.apiVersion})).toBeUndefined();
  const legacyAsShared = { apiVersion: value.apiVersion, coverage: legacy.coverage, files: legacy.files };
  const sharedAsLegacy = { apiVersion: legacy.apiVersion, coverage: value.coverage, files: value.files };
  for (const body of [legacyAsShared, sharedAsLegacy]) {
    expect(parseApplicationRuntimeExecutionFiles({ ...body, digest: digestApplicationDeploymentValue(body) })).toBeUndefined();
  }
  expect(value.files.filter((row:ApplicationRuntimeExecutionFile)=>row.kind==='module')).toHaveLength(2);
  for(const path of ['../a.mjs','chunks/../a.mjs','/a.mjs','chunks/.env/a.mjs','bad name.mjs','chunks/a.json']) {
    expect(()=>Reflect.apply(createApplicationRuntimeExecutionFiles,undefined,[[...shared.slice(0,1),{...shared[1],path},...shared.slice(2)]]))
      .toThrow('RUNTIME_EXECUTION_FILES_INVALID');
  }
  // A grouped family build splits shared and lazy code into many chunks; the table stays bounded at 1,024 files.
  const extra=(count:number)=>[...shared,...Array.from({length:count},(_,n)=>({...entry,kind:'module',path:'chunks/extra'+n+'.mjs'}))];
  expect(Reflect.apply(createApplicationRuntimeExecutionFiles,undefined,[extra(1019)]).files).toHaveLength(1024);
  expect(()=>Reflect.apply(createApplicationRuntimeExecutionFiles,undefined,[extra(1020)])).toThrow('RUNTIME_EXECUTION_FILES_INVALID');
});
