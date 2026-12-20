import {expect,it} from 'vitest';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,writeFile,readFile,lstat,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import {generatedContainerDockerfile,generatedNativeRuntimeInstallationDirectory} from '../src/application-containers/build-identity.js';
import {captureGeneratedRuntimeModuleClosure,assertGeneratedRuntimeModuleClosureCurrent} from '../src/application-containers/module-closure.js';
import {emitGeneratedApplicationContainer} from '../src/application-containers/index.js';
import {assertGeneratedRuntimeExecutionFilesCurrent} from '../src/application-containers/execution-files.js';
const execFileAsync = promisify(execFile);
const image='node:22-alpine@sha256:'+'1'.repeat(64);
it('uses one physical shared module with separate exact image file closures and dependency-bound identities',async()=>{
  const root=await mkdtemp(join(tmpdir(),'neutral-shared-runtime-'));
  try{
    for(const name of ['alpha','beta','chunks'])await mkdir(join(root,name),{mode:0o700});
    const common=join(root,'chunks/common.mjs');await writeFile(common,'export const value=1;',{mode:0o600});
    const before=await lstat(common);
    const artifacts=[];
    for(const name of ['alpha','beta']){
      const source=join(root,name,'runtime.mjs');await writeFile(source,"export {value} from '../chunks/common.mjs';",{mode:0o600});
      const closure=await captureGeneratedRuntimeModuleClosure(root,source,[source,common]);
      expect(Object.isFrozen(closure.files)).toBe(true);
      const original = JSON.stringify(closure.files), originalDigest = closure.digest;
      for (const row of closure.files) {
        expect(Object.isFrozen(row)).toBe(true);
        for (const [key, value] of Object.entries({ path: 'different.mjs', kind: 'entrypoint', bytes: 0, mode: 0o644, digest: 'sha256:' + '0'.repeat(64) })) {
          expect(Reflect.set(row, key, value)).toBe(false);
        }
      }
      expect(JSON.stringify(closure.files)).toBe(original); expect(closure.digest).toBe(originalDigest);
      await assertGeneratedRuntimeModuleClosureCurrent(closure);
      const artifact=await emitGeneratedApplicationContainer({graphName:'neutral',workloadName:name,role:'queryGateway',artifactDir:join(root,name),
        sourcePath:source,sourceDigest:closure.digest,entrypoint:'/app/runtime.mjs',baseImage:image,moduleClosure:closure});
      artifacts.push({artifact,closure});
      expect(artifact.contextPath).toBe(root);expect(artifact.entrypoint).toBe('/app/runtime.mjs');expect(artifact.command).toEqual(['node','/app/runtime.mjs']);
      expect(artifact.executionFiles?.apiVersion).toBe('archimancy.runtimeExecutionFiles/v2alpha1');
      expect(artifact.executionFiles?.files.map(row=>row.path)).toEqual([name+'/Dockerfile',name+'/Dockerfile.dockerignore',name+'/runtime.mjs','chunks/common.mjs'].sort());
      // The chunk keeps its position relative to the entry, so '../chunks/common.mjs' resolves in the image.
      expect(await readFile(artifact.dockerfilePath,'utf8')).toContain('COPY --chown=1000:1000 chunks/ /chunks/');
      const ignore=await readFile(artifact.dockerfilePath+'.dockerignore','utf8');expect(ignore).not.toContain(name==='alpha'?'beta':'alpha');
      expect(ignore.split('\n')).toEqual(['**','!'+name+'/',name+'/**','!chunks/','chunks/**','!'+name+'/runtime.mjs','!chunks/common.mjs','!'+name+'/Dockerfile','!'+name+'/Dockerfile.dockerignore','']);
      if(!artifact.executionFiles)throw Error('MISSING_CLOSURE');await assertGeneratedRuntimeExecutionFilesCurrent(root,root,artifact.executionFiles);
    }
    // Actual sibling emitter output must share its build prefix through the
    // dependency COPY. An entry-first regression makes these prefixes differ.
    const prefixes=[];
    for(const name of ['alpha','beta']){
      const dockerfile=await readFile(join(root,name,'Dockerfile'),'utf8');
      const entryCopy='COPY --chown=1000:1000 '+name+'/runtime.mjs /app/runtime.mjs';
      const entryIndex=dockerfile.indexOf(entryCopy),moduleIndex=dockerfile.indexOf('COPY --chown=1000:1000 chunks/ /chunks/');
      expect(moduleIndex).toBeGreaterThanOrEqual(0);expect(entryIndex).toBeGreaterThan(moduleIndex);
      prefixes.push(dockerfile.slice(0,entryIndex));
    }
    expect(prefixes[0]).toBe(prefixes[1]);
    const after=await lstat(common);expect([after.dev,after.ino,after.nlink]).toEqual([before.dev,before.ino,1]);
    const old=artifacts[0];if(!old)throw Error('FIXTURE');
    await writeFile(common,'export const value=2;');
    await expect(assertGeneratedRuntimeModuleClosureCurrent(old.closure)).rejects.toThrow();
    const next=await captureGeneratedRuntimeModuleClosure(root,old.closure.entrypoint,[old.closure.entrypoint,common]);expect(next.digest).not.toBe(old.closure.digest);
    await expect(emitGeneratedApplicationContainer({graphName:'neutral',workloadName:'copy',role:'queryGateway',artifactDir:join(root,'alpha'),sourcePath:next.entrypoint,
      sourceDigest:next.digest,entrypoint:'/app/runtime.mjs',baseImage:image,moduleClosure:{...next}})).rejects.toThrow('GENERATED_RUNTIME_MODULE_CLOSURE_INVALID');
  }finally{await rm(root,{recursive:true,force:true});}
});
it('rejects linked parents and malformed paths before reading a module',async()=>{
  const root=await mkdtemp(join(tmpdir(),'neutral-module-link-'));
  try{
    await mkdir(join(root,'owned'));await writeFile(join(root,'owned/runtime.mjs'),'export {};',{mode:0o600});
    await symlink(join(root,'owned'),join(root,'link'));
    await expect(captureGeneratedRuntimeModuleClosure(root,join(root,'link/runtime.mjs'),[join(root,'link/runtime.mjs')])).rejects.toThrow();
    await expect(captureGeneratedRuntimeModuleClosure(root,join(root,'owned/runtime.mjs'),[join(root,'owned/runtime.mjs'),join(root,'../escape.mjs')])).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
});

it('captures a family reached through an aliased ancestor and names the module a link or escape breaks', async () => {
  const real=await mkdtemp(join(tmpdir(),'neutral-shared-alias-real-'));
  const alias=join(await mkdtemp(join(tmpdir(),'neutral-shared-alias-')),'family');
  try{
    await symlink(real,alias);
    for(const name of ['alpha','shared'])await mkdir(join(real,name),{mode:0o700});
    await writeFile(join(real,'shared/common.mjs'),'export const value=1;',{mode:0o600});
    const source=join(alias,'alpha/runtime.mjs');await writeFile(source,"export {value} from '../shared/common.mjs';",{mode:0o600});
    // The output directory is spelled through the alias, as a temporary directory under /var or /tmp is on macOS.
    const closure=await captureGeneratedRuntimeModuleClosure(alias,source,[source,join(alias,'shared/common.mjs')]);
    expect(closure.root).toBe(alias);expect(closure.files.map(row=>row.path).sort()).toEqual(['alpha/runtime.mjs','shared/common.mjs']);
    const artifact=await emitGeneratedApplicationContainer({graphName:'neutral',workloadName:'alpha',role:'queryGateway',artifactDir:join(alias,'alpha'),
      sourcePath:source,sourceDigest:closure.digest,entrypoint:'/app/runtime.mjs',baseImage:image,moduleClosure:closure});
    expect(artifact.contextPath).toBe(alias);
    if(!artifact.executionFiles)throw Error('MISSING_CLOSURE');await assertGeneratedRuntimeExecutionFilesCurrent(alias,alias,artifact.executionFiles);
    // A link inside the family and a module outside it are refused by name.
    const outside=join(await mkdtemp(join(tmpdir(),'neutral-shared-outside-')),'other.mjs');await writeFile(outside,'export {};',{mode:0o600});
    await symlink(outside,join(real,'shared/linked.mjs'));
    await expect(captureGeneratedRuntimeModuleClosure(alias,source,[source,join(alias,'shared/linked.mjs')]))
      .rejects.toThrow('GENERATED_RUNTIME_MODULE_CLOSURE_INVALID: check=module-path module=shared/linked.mjs');
    await expect(captureGeneratedRuntimeModuleClosure(alias,source,[source,outside]))
      .rejects.toThrow('GENERATED_RUNTIME_MODULE_CLOSURE_INVALID: check=outside-root module=other.mjs');
    await expect(captureGeneratedRuntimeModuleClosure(alias,source,[join(alias,'shared/common.mjs')]))
      .rejects.toThrow('GENERATED_RUNTIME_MODULE_CLOSURE_INVALID: check=entrypoint module=alpha/runtime.mjs');
  }finally{await rm(real,{recursive:true,force:true});await rm(dirname(alias),{recursive:true,force:true});}
});

it('places retained native node_modules at the common ancestor so shared chunks resolve @archimancy-native packages in Node ESM', async () => {
  const nativeInstallation = {
    manifest: '{"name":"archimancy-native-runtime","private":true}',
    lockfile: '{"lockfileVersion":1}',
    files: [],
    needsBuildTools: false,
  };
  // Standalone workload without out-of-tree shared chunks keeps /app/node_modules/.
  expect(generatedNativeRuntimeInstallationDirectory('runtime.mjs', [], '/app')).toBe('/app');
  const standaloneDockerfile = generatedContainerDockerfile({
    baseImage: image,
    sourceFile: 'runtime.mjs',
    destinationFile: 'runtime.mjs',
    destinationDirectory: '/app',
    command: ['node', '/app/runtime.mjs'],
    nativeInstallation,
  });
  expect(standaloneDockerfile).toContain(
    'COPY --from=archimancy-native-dependencies --chown=1000:1000 /archimancy-native/node_modules/ /app/node_modules/',
  );

  // Shared-chunk workload (entry in /app, shared chunks in /shared/<hash>) installs node_modules at /.
  expect(
    generatedNativeRuntimeInstallationDirectory('billing/http.mjs', ['shared/5b193289fa33/chunk-ABC123.mjs'], '/app'),
  ).toBe('/');
  const sharedDockerfile = generatedContainerDockerfile({
    baseImage: image,
    sourceFile: 'billing/http.mjs',
    destinationFile: 'http.mjs',
    destinationDirectory: '/app',
    command: ['node', '/app/http.mjs'],
    moduleFiles: ['shared/5b193289fa33/chunk-ABC123.mjs'],
    nativeInstallation,
  });
  expect(sharedDockerfile).toContain(
    'COPY --from=archimancy-native-dependencies --chown=1000:1000 /archimancy-native/node_modules/ /node_modules/',
  );
  expect(sharedDockerfile).not.toContain('/archimancy-native/node_modules/ /app/node_modules/');
  expect(sharedDockerfile).not.toContain('//node_modules/');
  expect(sharedDockerfile).toContain('COPY --chown=1000:1000 shared/5b193289fa33/ /shared/5b193289fa33/');

  // Prove actual Node ESM resolution from the sibling shared/<hash>/ chunk directory.
  const sandbox = await mkdtemp(join(tmpdir(), 'neutral-shared-esm-resolution-'));
  try {
    await mkdir(join(sandbox, 'app'), { recursive: true });
    await mkdir(join(sandbox, 'shared/5b193289fa33'), { recursive: true });
    await mkdir(join(sandbox, 'node_modules/@archimancy-native/pkg-neutral'), { recursive: true });
    await writeFile(
      join(sandbox, 'node_modules/@archimancy-native/pkg-neutral/package.json'),
      JSON.stringify({ name: '@archimancy-native/pkg-neutral', type: 'module', exports: './index.mjs' }),
    );
    await writeFile(
      join(sandbox, 'node_modules/@archimancy-native/pkg-neutral/index.mjs'),
      "export const marker = 'native-resolved-from-ancestor';\n",
    );
    await writeFile(
      join(sandbox, 'shared/5b193289fa33/chunk-ABC123.mjs'),
      "export { marker } from '@archimancy-native/pkg-neutral';\n",
    );
    await writeFile(
      join(sandbox, 'app/http.mjs'),
      "import { marker } from '../shared/5b193289fa33/chunk-ABC123.mjs';\nprocess.stdout.write(marker);\n",
    );
    const { stdout } = await execFileAsync(process.execPath, [join(sandbox, 'app/http.mjs')]);
    expect(stdout).toBe('native-resolved-from-ancestor');
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
