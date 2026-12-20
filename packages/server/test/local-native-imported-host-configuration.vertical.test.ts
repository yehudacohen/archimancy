// Real public controller, selected proofs, Vite-built captured bytes and Node child.
// Compilation/admission only: no Docker, PostgreSQL or original consumer grant.
import { execFile } from 'node:child_process';
import { inertHostRuntimeEnvironment } from '../../deployment-alchemy/test/fixtures/inert-host-runtime-environment.js';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build as viteBuild } from 'vite';
import { expect, it, vi } from 'vitest';
import { archimancyVite } from '@archimancy/vite';
import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { resolveApplicationLocalPrivateConfiguration } from '../../deployment-compiler/src/local-private-configuration.js';
import { managedPrivateProviderEffects } from '../../compiler/src/application-workflows/contracts.js';
import { generatedWorkflowPrivateProviderRuntime, writeWorkflowPrivateProviderModules } from '../../compiler/src/application-workflows/source.js';
import { privateProviderBranchVariable, privateProviderConstructorModuleFile, privateProviderRuntimeVariable,
  privateProviderValidatorModuleFile } from '../../compiler/src/application-workflows/provider-private-runtime.js';

type RuntimeInput = Parameters<typeof import('@archimancy/compiler').compileApiLocalApplicationRuntime>[0];
type Workloads = Awaited<ReturnType<typeof import('@archimancy/compiler').compileApiLocalApplicationRuntime>>;
const captured = vi.hoisted((): { input?: RuntimeInput; workloads?: Workloads } => ({}));
vi.mock('@archimancy/compiler', async importOriginal => {
  const original = await importOriginal<typeof import('@archimancy/compiler')>();
  return { ...original, async compileApiLocalApplicationRuntime(input: RuntimeInput) {
    const workloads = await original.compileApiLocalApplicationRuntime(input);
    captured.input = input; captured.workloads = workloads; return workloads;
  } };
});
const exec = promisify(execFile);
const authored = `import { app, ApplicationHost, config, Database, defineApplicationCapabilityImplementation,
defineApplicationProviderRuntime, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
export const application = app('neutral-imported-host');
const Primary = TransactionalDatabase.named('primary');
const db = Database.postgres.local({ context:'inert-host-daemon', image:'registry.invalid/postgres@sha256:${'d'.repeat(64)}',
 physical:{port:24437,containerName:'neutral-imported-host-db',volumeName:'neutral-imported-host-data'} });
const binding=application.provide(Primary,db);
application.model('Record',{spec:type({id:'string'}),database:binding});
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing genuine identity guard');
const runtime = defineApplicationProviderRuntime(IdentityProvider,{implementation:'neutral-imported-host',validate:accepts,
 configuration:{issuer:config.env.url('NEUTRAL_HOST_ISSUER'),attempts:config.env.integer('NEUTRAL_HOST_ATTEMPTS'),enabled:config.env.boolean('NEUTRAL_HOST_ENABLED')},
 construct: async input => ({kind:'identity-provider',authenticate:async()=>undefined,authenticateOptional:async()=>undefined,
 handle:async()=>new Response(),ready:async()=>{},configurationSnapshot:()=>input.configuration})});
const identity=defineApplicationCapabilityImplementation(IdentityProvider,{provider:{package:'@neutral/host',export:'identity',version:'1'},
 configuration:{kind:'neutral-imported-host'},runtimeAdapter:'@archimancy/identity/server',readiness:'neutral.ready.v1',migration:'neutral.migration.v1',lifecycle:'external',maturity:'beta',value:runtime});
const host=ApplicationHost.managed({name:'neutral-imported-host',port:24438});
application.provide(ApplicationHost,host);
application.profile('local',p=>{p.provide(Primary,db);p.provide(IdentityProvider,identity);p.provide(ApplicationHost,host);});
application.http('api').post('ping','/ping',{input:type({}),output:type({ok:'boolean'})},async()=>({ok:true}));
export const composition=application.composition;
`;

it('delivers selected typed scalar inputs from the public controller to an imported real Vite host reader', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-host-private-input-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-host-private-input-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  try {
    await writeFile(entrypoint, authored);
    const values = { NEUTRAL_HOST_ISSUER: 'HTTPS://ISSUER.INVALID', NEUTRAL_HOST_ATTEMPTS: '0', NEUTRAL_HOST_ENABLED: 'false' };
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile:'local', configuration:values, isolation:'worker' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const graph = discovered.value.graph;
    const provider = graph.nodes.find(node=>node.kind==='provider' && node.interface==='IdentityProvider');
    if (!provider) throw new Error('Missing genuine private receiver');
    const effects = managedPrivateProviderEffects(graph, new Map(graph.nodes.map(node=>[node.id,node])), [{handler:{id:'neutral.host',providerBindings:[{
      identifier:'identity',provider:{interface:'IdentityProvider',nodeId:provider.id},projection:'binding',privateRuntime:true,operation:{member:'authenticate'},
    }]}}], 'default', {id:'neutral.host'});
    if (!effects || effects.providers.length!==1) throw new Error('Missing genuine single selected private constructor');
    const selected = effects.providers[0]; if (!selected) throw new Error('Missing selected identity');
    const privateRoot = join(sourceRoot,'server-private'); await mkdir(privateRoot);
    await writeWorkflowPrivateProviderModules(privateRoot,{privateProviderEffects:effects});
    const construct = privateProviderBranchVariable(provider.id,'local','construct'), validate = privateProviderBranchVariable(provider.id,'local','validate');
    const runtime = generatedWorkflowPrivateProviderRuntime({privateProviderEffects:effects,worker:{deployment:{taskSlots:1}}},null);
    const server = join(privateRoot,'server.ts');
    await writeFile(server, `import { createConstructor as ${construct} } from './${privateProviderConstructorModuleFile(provider.id,'local')}';
import { createValidator as ${validate} } from './${privateProviderValidatorModuleFile(provider.id,'local')}';
function requiredEnv(name){const value=process.env[name];if(!value)throw new Error('Missing required '+name);return value;}
${runtime}
console.log(JSON.stringify(${privateProviderRuntimeVariable(provider.id)}.configurationSnapshot()));`);
    await viteBuild({root:sourceRoot,configFile:false,envFile:false,envDir:false,logLevel:'silent',
      plugins:[archimancyVite({application:entrypoint,compositionName:'composition',profile:'local',configuration:values,
        serverArtifact:{outputDirectory:'.output',entrypoint:'server/index.mjs'}})],
      ssr:{noExternal:[/^@archimancy\//]}, build:{ssr:server,outDir:'.output/server',rollupOptions:{output:{entryFileNames:'index.mjs'}}},
    });
    const before = await readFile(join(sourceRoot,'.output/server/index.mjs'));
    controller = await openApiLocalNativeOperationController({application:'neutral-imported-host',operationId:'development',entrypoint,compositionName:'composition',profile:'local',
      environment:'retained',stateRoot:join(root,'state'),privateArtifactRoot:join(root,'artifacts'),releasedSnapshotRoot:join(root,'released'),
      configurationEnvironment:values,apiOwner:'neutral-imported-host-api',genericSupervisorRecordPaths:[join(root,'legacy.json')]});
    expect(await controller.admit()).toMatchObject({phase:'blocked',code:'V071_SOURCE_RECEIPT_MISSING'});
    const execution = captured.input, workloads = captured.workloads;
    const host = workloads?.processes.find(p=>p.props.environmentNames.includes('HOST'));
    if (!host || !workloads || !execution) throw new Error('Missing genuinely controller-issued imported host');
    expect(host.artifact.privateConfigurationDelivery).toBe('environment');
    const proofs = execution.plan.implementations.flatMap(member => {
      const proof = resolveApplicationLocalPrivateConfiguration(member, values); return proof ? [proof] : [];
    });
    const nonHost = { ...host.artifact, nodeId: provider.id, privateConfigurationDelivery: 'environment' as const };
    expect(() => compileLocalRuntimeWorkloadContributions({graph:execution.graph,plan:execution.plan,
      requirements:execution.requirements,requirementsDigest:execution.requirementsDigest,
      privateConfiguration:proofs,artifacts:[nonHost],ports:[{artifactId:'http:'+provider.id,port:24439}],executable:process.execPath,cwd:root}))
      .toThrow('LOCAL_APPLICATION_HOST_PRIVATE_CONFIGURATION_DELIVERY_INVALID');

    const refs = ['NEUTRAL_HOST_ISSUER','NEUTRAL_HOST_ATTEMPTS','NEUTRAL_HOST_ENABLED'];
    expect(host.props.environmentNames).toEqual(expect.arrayContaining(refs));
    expect(host.props.sensitiveEnvironmentNames).toEqual(expect.arrayContaining(refs));
    expect(host.configuration?.filter(entry=>refs.includes(entry.environmentName)).map(entry=>entry.delivery)).toEqual([undefined,undefined,undefined]);
    const environment = inertHostRuntimeEnvironment(workloads); environment.select(workloads);
    const env = await environment.resolve(host.props);
    expect(env.NEUTRAL_HOST_ISSUER).toBe(values.NEUTRAL_HOST_ISSUER);
    expect(Object.values(environment.redactedValues(host.props))).toEqual(expect.arrayContaining(['HTTPS://ISSUER.INVALID','https://issuer.invalid/']));
    const result = await exec(process.execPath,[host.artifact.source],{env,timeout:10_000});
    expect(JSON.parse(result.stdout.trim())).toEqual({issuer:'https://issuer.invalid/',attempts:0,enabled:false});
    expect(await readFile(join(sourceRoot,'.output/server/index.mjs'))).toEqual(before);
    const missing = {...env}; delete missing.NEUTRAL_HOST_ISSUER;
    await expect(exec(process.execPath,[host.artifact.source],{env:missing,timeout:10_000})).rejects.toThrow('Missing provider-private configuration NEUTRAL_HOST_ISSUER');
  } finally {await controller?.close();await rm(sourceRoot,{recursive:true,force:true});await rm(root,{recursive:true,force:true});}
},120_000);
