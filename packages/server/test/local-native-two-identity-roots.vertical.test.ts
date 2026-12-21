// Real public controller/compiler; admission only, no Docker, SQL or identity requests.
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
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
const fixedCapacityProbeSupported = process.platform !== 'linux' || process.getuid?.() === 0;
it.runIf(fixedCapacityProbeSupported)('projects each genuine public callback root with its supplied database through native controller admission', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-two-roots-')));
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  try {
    controller = await openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral-two-identity-roots',
      entrypoint: resolve('packages/server/test/fixtures/local-native-two-identity-roots.ts'), compositionName: 'composition', profile: 'local',
      configurationEnvironment: { NEUTRAL_IDENTITY_ISSUER: 'https://issuer.invalid', NEUTRAL_IDENTITY_PUBLIC: 'https://public.invalid',
        NEUTRAL_IDENTITY_ADMIN: 'https://admin.invalid' }, environment: 'retained', apiOwner: 'neutral-two-roots-api',
      stateRoot: join(root,'state'), privateArtifactRoot: join(root,'artifacts'), releasedSnapshotRoot: join(root,'released'),
      genericSupervisorRecordPaths: [join(root,'legacy.json')] });
    expect(await controller.admit()).toMatchObject({ phase: 'blocked', code: 'V071_SOURCE_RECEIPT_MISSING' });
    const input = captured.input, workloads = captured.workloads;
    if (!input || !workloads) throw new Error('Missing real native compilation');
    const identities = input.plan.implementations.filter(member => member.identity.capability.interface === 'IdentityProvider@v1alpha1');
    expect(identities).toHaveLength(2);
    for (const member of identities) {
      expect(member.callbackRuntime).toBeDefined();
      expect(input.externalConfiguration?.find(value => value.implementationId === member.id)?.environment).toEqual(expect.arrayContaining([
        {name:'ARCHIMANCY_ORY_KRATOS_ISSUER',value:'https://issuer.invalid'},
        {name:'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL',value:'https://public.invalid'},
        {name:'ARCHIMANCY_ORY_KRATOS_ADMIN_URL',value:'https://admin.invalid'},
      ]));
    }
    const publisher = workloads.processes.find(process => process.artifact.role === 'lakehouse');
    if (!publisher) throw new Error('Missing genuinely compiled lakehouse publisher');
    expect(publisher.artifact.databaseConsumerNodeIds).toEqual([]);
    expect(publisher.artifact.executionNodeIds?.length).toBeGreaterThan(0);
    expect(workloads.connections.some(connection => connection.workloadIdentity === publisher.nodeId)).toBe(false);
    expect(workloads.processes.length).toBeGreaterThan(0);
    for (const process of workloads.processes) {
      const values = process.configuration?.filter(entry => entry.environmentName === 'ARCHIMANCY_ORY_KRATOS_ISSUER') ?? [];
      if (values.length) expect(values.every(entry => entry.value === 'https://issuer.invalid')).toBe(true);
    }
  } finally { await controller?.close(); await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50}); }
}, 120_000);
