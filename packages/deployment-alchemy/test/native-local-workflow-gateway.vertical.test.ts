import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { nativeWorkflowGatewayFixture } from '../../deployment-compiler/test/fixtures/native-workflow-gateway.js';
import { createApplicationLocalHatchetArtifacts, readApplicationLocalHatchetArtifacts,
  isApplicationLocalHatchetCredentialCapability, type ApplicationLocalHatchetArtifactInput } from '../src/local-hatchet-artifacts.js';
import { applicationLocalHatchetResourceProps } from '../src/local-hatchet-resources.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { applicationProcessReadiness } from '../src/application-process-resource.js';

/** Synthetic private artifact bytes only. No JWT/server authentication is qualified. */
async function syntheticBootstrap(input: ApplicationLocalHatchetArtifactInput) {
  const artifacts = await createApplicationLocalHatchetArtifacts(input, async () => {});
  const server = JSON.parse(await readFile(artifacts.serverConfigFile, 'utf8'));
  server.auth.cookie.secrets = 'fixture-cookie-hash fixture-cookie-block';
  server.encryption.masterKeyset = 'fixture-master-keyset';
  server.encryption.jwt = { privateJWTKeyset: 'fixture-private-keyset', publicJWTKeyset: 'fixture-public-keyset' };
  await writeFile(artifacts.serverConfigFile, JSON.stringify(server));
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3590 })).toString('base64url');
  const token = `e30.${payload}.fixture`;
  await writeFile(artifacts.workerTokenFile, token);
  await writeFile(artifacts.bootstrapStateFile, 'complete\n');
  const capability = await readApplicationLocalHatchetArtifacts(input, async () => {});
  expect(isApplicationLocalHatchetCredentialCapability(capability)).toBe(true);
  return { capability, token };
}

it('hydrates SDK credentials only into the selected worker and private caller credentials into its exact HTTP caller', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-gateway-env-private-')));
  await chmod(directory, 0o700);
  try {
  const input = nativeWorkflowGatewayFixture(join(directory, 'engine'));
  const compiled = compileLocalRuntimeWorkloadContributions(input);
  const selected = input.requirements.contributions.find(value => value.implementation.identity.provider.export === 'WorkflowEngine.hatchet');
  const allocation = input.hatchetAllocations?.[0], images = input.hatchetImages;
  if (!selected || !allocation || !images) throw new Error('Missing selected Hatchet artifact fixture');
  const resource = applicationLocalHatchetResourceProps(selected.contribution, selected.implementation, allocation, images);
  const { capability, token } = await syntheticBootstrap(resource.artifacts);
  const environment = createLocalApplicationEnvironment(new Map(), new Map(), new Map([[selected.implementation.id, capability]]));
  environment.select(compiled);
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const gateway = compiled.workflowGateways![0]!;
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const worker = compiled.processes.find(process => process.nodeId === gateway.workloadIdentity)!;
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const caller = compiled.processes.find(process => process.nodeId === gateway.callers[0]!.workloadIdentity)!;
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const authority = compiled.processes.find(process => process.nodeId === compiled.localResourceAuthority!.workloadIdentity)!;
  const workerValues = await environment.resolve(worker.props), callerValues = await environment.resolve(caller.props), authorityValues = await environment.resolve(authority.props);
  expect(caller.artifact.role).toBe('http');
  expect(compiled.workflows).toEqual([{ workloadIdentity: worker.nodeId, implementationId: selected.implementation.id,
    readinessNodeId: resource.readinessNodeId, artifactDirectory: allocation.artifactDirectory }]);
  expect(workerValues.HATCHET_CLIENT_TOKEN).toBe(token);
  expect(workerValues.HATCHET_CLIENT_HOST_PORT).toBe(`127.0.0.1:${allocation.grpcPort}`);
  expect(workerValues.HATCHET_CLIENT_API_URL).toBe(`http://127.0.0.1:${allocation.apiPort}`);
  expect(workerValues.HATCHET_CLIENT_TLS_STRATEGY).toBe('none');
  expect(workerValues.ARCHIMANCY_WORKFLOW_TOKEN_FILE).toBe(capability.artifacts.workerTokenFile);
  expect(worker.props.sensitiveEnvironmentNames).toContain('HATCHET_CLIENT_TOKEN');
  for (const values of [callerValues, authorityValues]) {
    expect(values).not.toHaveProperty('HATCHET_CLIENT_TOKEN');
    expect(values).not.toHaveProperty('ARCHIMANCY_WORKFLOW_TOKEN_FILE');
    expect(Object.keys(values).some(name => name.startsWith('HATCHET_CLIENT_'))).toBe(false);
  }
  expect(caller.props.environmentNames).not.toContain('HATCHET_CLIENT_TOKEN');
  const unready = createLocalApplicationEnvironment(new Map());
  unready.select(compiled);
  await expect(unready.resolve(worker.props)).rejects.toThrow('LOCAL_APPLICATION_ENVIRONMENT_WORKFLOW_UNREADY');
  expect(await unready.resolve(caller.props)).not.toHaveProperty('HATCHET_CLIENT_TOKEN');
  expect(JSON.stringify(compiled)).not.toContain(token);
  expect(JSON.stringify(worker.props)).not.toContain(token);
  expect(JSON.stringify(capability)).not.toContain(token);
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const admitted = JSON.parse(workerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLERS!);
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  expect(admitted).toEqual([{ caller: gateway.callers[0]!.identity, token: callerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN }]);
  expect(callerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN).toHaveLength(43);
  expect(workerValues.ARCHIMANCY_INTERNAL_OPERATION_SECRET).toBe(callerValues.ARCHIMANCY_INTERNAL_OPERATION_SECRET);
  expect(workerValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN).toBe(authorityValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN);
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  expect(authorityValues.ARCHIMANCY_LOCAL_RESOURCE_STATE_PATH).toBe(compiled.localResourceAuthority!.statePath);
  expect(callerValues).not.toHaveProperty('ARCHIMANCY_LOCAL_RESOURCE_TOKEN');
  expect(authorityValues).not.toHaveProperty('ARCHIMANCY_LOCAL_WORKFLOW_CALLERS');
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  expect(JSON.parse(callerValues.ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS!)).toEqual({ [gateway.endpoint]: gateway.localEndpoint });
  expect(JSON.stringify(compiled)).not.toContain(callerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN);
  expect(JSON.stringify(worker.props)).not.toContain(workerValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN);
  const current = vi.fn(async () => undefined);
  const fetchImplementation = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () => new Response('{}', { status: 200 }));
  expect(await applicationProcessReadiness(worker.props, workerValues, Date.now() + 5000, current, fetchImplementation)).toBe(true);
  expect(fetchImplementation).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:24342/healthz', expect.objectContaining({ redirect: 'error', headers: { authorization: `Bearer ${workerValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN}` } }));
  expect(fetchImplementation).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:24343/readyz', expect.objectContaining({ headers: { authorization: `Bearer ${callerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN}` } }));
  fetchImplementation.mockClear(); fetchImplementation.mockResolvedValue(new Response('{}', { status: 401 }));
  expect(await applicationProcessReadiness(authority.props, authorityValues, Date.now() + 5000, current, fetchImplementation)).toBe(false);
  expect(fetchImplementation).toHaveBeenCalledTimes(1);
  expect(fetchImplementation).toHaveBeenCalledWith(authority.props.healthUrl, expect.objectContaining({ headers: { authorization: `Bearer ${authorityValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN}` } }));
  fetchImplementation.mockClear();
  const readinessCalls: { readonly url: string; readonly authorization: string | null }[] = [];
  fetchImplementation.mockImplementation(async (url, init) => {
    const authorization = new Headers(init?.headers).get('authorization');
    readinessCalls.push({ url, authorization });
    const expected = url.endsWith('/healthz') ? `Bearer ${authorityValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN}`
      : url.endsWith('/readyz') ? `Bearer ${callerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN}` : undefined;
    return new Response('{}', { status: expected && authorization !== expected ? 401 : 200 });
  });
  // Exercise every compiler-issued readiness contract with its exact private
  // environment. Protected authority/gateway probes must retain their bearer.
  for (const process of compiled.processes) {
    expect(await applicationProcessReadiness(process.props, await environment.resolve(process.props), Date.now() + 5000,
      current, fetchImplementation)).toBe(true);
  }
  expect(readinessCalls.some(call => call.url === authority.props.healthUrl && call.authorization === `Bearer ${authorityValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN}`)).toBe(true);
  expect(readinessCalls.some(call => call.url.endsWith('/readyz') && call.authorization === `Bearer ${callerValues.ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN}`)).toBe(true);
  const updated = compileLocalRuntimeWorkloadContributions({ ...input,
    // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
    artifacts: input.artifacts.map(artifact => ({ ...artifact, source: '/private/inert/source-update.mjs', digest: `sha256:${'d'.repeat(64)}` as const })) });
  environment.select(updated);
  for (const process of updated.processes) {
    expect(await applicationProcessReadiness(process.props, await environment.resolve(process.props), Date.now() + 5000,
      current, fetchImplementation)).toBe(true);
  }
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const updatedAuthority = updated.processes.find(process => process.nodeId === updated.localResourceAuthority!.workloadIdentity)!;
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const updatedWorker = updated.processes.find(process => process.nodeId === updated.workflowGateways![0]!.workloadIdentity)!;
  expect((await environment.resolve(updatedAuthority.props)).ARCHIMANCY_LOCAL_RESOURCE_TOKEN).toBe(authorityValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN);
  expect(updatedWorker.props.configurationDigest).not.toBe(worker.props.configurationDigest);
  const wrongAuthority = { ...(await environment.resolve(updatedAuthority.props)), ARCHIMANCY_LOCAL_RESOURCE_TOKEN: 'inert-wrong-private-token' };
  expect(await applicationProcessReadiness(updatedAuthority.props, wrongAuthority, Date.now() + 5000, current, fetchImplementation)).toBe(false);
  expect(JSON.stringify(updated)).not.toContain(authorityValues.ARCHIMANCY_LOCAL_RESOURCE_TOKEN);
  const lost = vi.fn(async () => { throw new Error('fence-lost'); });
  await expect(applicationProcessReadiness(worker.props, workerValues, Date.now() + 5000, lost, fetchImplementation)).rejects.toThrow('fence-lost');
  await expect(applicationProcessReadiness(updatedAuthority.props, await environment.resolve(updatedAuthority.props), Date.now() + 5000, lost, fetchImplementation)).rejects.toThrow('fence-lost');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
