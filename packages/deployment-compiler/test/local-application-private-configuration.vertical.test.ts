// An application-lifecycle (in-process) provider declares typed, non-secret config.env values on its private
// runtime. Real public authoring and selection, the Local refusal set and the workload lowering; no provider effects.
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { config } from '../../archimancy/src/index.js';
import { applicationInProcessImplementationDependencies, applicationLocalPrivateRuntimeRefusals,
  resolveApplicationLocalPrivateConfiguration } from '../src/implementation-contributions.js';
import { compileLocalRuntimeWorkloadContributions } from '../src/local-runtime-workload-contributions.js';
import { nativePrivateCredentialFixture } from './fixtures/native-private-credential-fixture.js';

const origin = 'https://return.example.invalid/';
function member(configuration: Parameters<typeof nativePrivateCredentialFixture>[0] extends infer O
  ? O extends { configuration?: infer C } ? C : never : never) {
  return nativePrivateCredentialFixture({ lifecycle: 'application', noDependency: true, noCredentials: true, configuration });
}
const typed = () => ({ origin: config.env.url('NEUTRAL_RETURN_ORIGIN'), bucket: config.env('NEUTRAL_BUCKET'),
  mailDirectory: config.env.optional('NEUTRAL_MAIL_DIRECTORY'), callback: config.env.url.optional('NEUTRAL_CALLBACK_URL') });
const values = { NEUTRAL_RETURN_ORIGIN: origin, NEUTRAL_BUCKET: 'neutral-bucket' };

function receivers(f: ReturnType<typeof member>) {
  const identity = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (!identity) throw new Error('Missing selected provider receiver');
  const artifacts: ApplicationRuntimeArtifact[] = [{ nodeId: identity.id, name: identity.id, role: 'http',
    source: '/private/inert/configuration-receiver.mjs', digest: `sha256:${'c'.repeat(64)}`, executionNodeIds: [identity.id],
    databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } }];
  return { identity, input: { graph: f.graph, plan: f.plan, requirements: f.compiled.artifact, requirementsDigest: f.compiled.digest,
    artifacts, executable: process.execPath, cwd: '/private/inert',
    ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 25460 + index })) } };
}

it('admits an application member that declares typed configuration as in-process and receives the resolved values', () => {
  const f = member(typed());
  expect(f.runtime.configuration?.map(slot => [slot.alias, slot.reference, slot.valueType, slot.required])).toEqual([
    ['origin', 'NEUTRAL_RETURN_ORIGIN', 'url', true], ['bucket', 'NEUTRAL_BUCKET', 'string', true],
    ['mailDirectory', 'NEUTRAL_MAIL_DIRECTORY', 'string', false], ['callback', 'NEUTRAL_CALLBACK_URL', 'url', false]]);
  expect(applicationInProcessImplementationDependencies(f.member, f.plan.dependencies)).toEqual([]);
  const proof = resolveApplicationLocalPrivateConfiguration(f.member, values);
  if (!proof) throw new Error('Missing resolved configuration proof');
  // The optional directory and URL are unset, so it has no slot and reaches the constructor as undefined.
  expect(proof.slots.map(slot => [slot.alias, slot.value])).toEqual([['origin', origin], ['bucket', 'neutral-bucket']]);
  expect(applicationLocalPrivateRuntimeRefusals(f.plan).has(f.member.id)).toBe(false);

  const { identity, input } = receivers(f);
  // Without the issued proof the constructing workload is refused, not started without its configuration.
  expect(() => compileLocalRuntimeWorkloadContributions(input)).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, privateConfiguration: [proof] });
  const reached = workloads.processes.find(entry => entry.artifact.nodeId === identity.id);
  expect(reached?.configuration?.map(row => [row.environmentName, row.value, row.valueType, row.delivery])).toEqual([
    ['NEUTRAL_BUCKET', 'neutral-bucket', 'string', 'privateFile'], ['NEUTRAL_RETURN_ORIGIN', origin, 'url', 'privateFile']]);

  const supplied = resolveApplicationLocalPrivateConfiguration(f.member, { ...values, NEUTRAL_MAIL_DIRECTORY: '/neutral/mail',
    NEUTRAL_CALLBACK_URL: 'https://callback.example.invalid/' });
  expect(supplied?.slots.map(slot => [slot.alias, slot.value])).toEqual([
    ['origin', origin], ['bucket', 'neutral-bucket'], ['mailDirectory', '/neutral/mail'], ['callback', 'https://callback.example.invalid/']]);
  // A set optional URL is still validated by its declared type.
  expect(() => resolveApplicationLocalPrivateConfiguration(f.member, { ...values, NEUTRAL_CALLBACK_URL: 'not-a-neutral-url' }))
    .toThrow(`${f.member.id} NEUTRAL_CALLBACK_URL`);
});

it('refuses a missing or mistyped required value by its reference name and never exposes the value', () => {
  const f = member(typed());
  expect(() => resolveApplicationLocalPrivateConfiguration(f.member, { NEUTRAL_BUCKET: 'neutral-bucket' }))
    .toThrow(`LOCAL_PRIVATE_CONFIGURATION_SOURCE_UNRESOLVED: ${f.member.id} NEUTRAL_RETURN_ORIGIN`);
  let error: unknown;
  try { resolveApplicationLocalPrivateConfiguration(f.member, { ...values, NEUTRAL_RETURN_ORIGIN: 'not-a-neutral-url' }); } catch (cause) { error = cause; }
  expect(String(error)).toContain(`${f.member.id} NEUTRAL_RETURN_ORIGIN`);
  expect(String(error)).not.toContain('not-a-neutral-url');
});

it('refuses a process-control or conflicting declaration by name in the Local refusal set', () => {
  const f = member({ origin: config.env.url('NODE_OPTIONS') });
  expect([...(applicationLocalPrivateRuntimeRefusals(f.plan).get(f.member.id) ?? [])].join(' '))
    .toContain('privateRuntime=configuration-projection-unsupported LOCAL_PRIVATE_CONFIGURATION_SLOT_INVALID');
});

it('leaves credential behaviour unchanged: a credential still needs its issued proof beside the configuration', () => {
  const f = nativePrivateCredentialFixture({ lifecycle: 'application', noDependency: true, environment: 'NEUTRAL_PROVIDER_TOKEN',
    configuration: typed() });
  expect(applicationLocalPrivateRuntimeRefusals(f.plan).get(f.member.id)).toEqual(['privateRuntime=credential-source-missing']);
  const proof = resolveApplicationLocalPrivateConfiguration(f.member, values);
  if (!proof) throw new Error('Missing resolved configuration proof');
  const { input } = receivers(f);
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, privateConfiguration: [proof] }))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
});
