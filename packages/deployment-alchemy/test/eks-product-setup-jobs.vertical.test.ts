// typecast-file-boundary: the offline test reads Alchemy's compiled stack records, TypeKro's encoded execution records and a minimal artifact node.
// Once-per-deploy setup Jobs on the EKS product profile: the plan's composition renders as Jobs with secret
// references, deployment artifacts bind to their built image and name the Job by their source digest, and the
// deployment backend materializes the composition itself, after the workloads.
import type { ApplicationArtifactDeploymentNode, ApplicationAwsPlanResource } from '@archimancy/deployment-contract';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { compileApplicationEksProductPlan, type ApplicationEksProductSetupJob } from '../../deployment-compiler/src/eks-product-plan.js';
import { neutralIdentity, neutralIdentityPlatformOutputs, neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { bindEksProductSetupJobArtifacts } from '../src/eks-product-setup-jobs.js';
import { compileStack, removeStackRoots, rendered } from './fixtures/offline-typekro-stack.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-product-plan', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));
afterEach(removeStackRoots);

const job = (overrides: Partial<ApplicationEksProductSetupJob> = {}): ApplicationEksProductSetupJob => ({
  id: 'register', image: 'registry.example.test/guestbook/app@sha256:' + '1'.repeat(64), command: ['bun', 'scripts/register.ts'],
  secretEnv: [{ env: 'CLIENT_SECRET', from: { machineClient: 'operator' }, key: 'CLIENT_SECRET' }], ...overrides,
});
const plan = (jobs: readonly ApplicationEksProductSetupJob[]) => compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), neutralProductSpec({
  identity: neutralIdentity,
  machineIdentity: { grants: [{ client: 'operator', revision: 1, consumer: 'guestbook', role: 'operator', scopes: ['sources:write'] }], clients: [{ client: 'operator', revision: 1, producer: 'guestbook' }] },
  setupJobs: jobs,
})).plan;
const jobs = async (declared: readonly ApplicationEksProductSetupJob[]) =>
  (await compileStack(plan(declared), {})).filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered).filter(({ kind, metadata }) => kind === 'Job' && String(metadata.name).startsWith('setup-'));

describe('EKS product setup Jobs', () => {
  test('an offline stack declares the Job in the product namespace with secret references and its own account', async () => {
    const [setup] = await jobs([job()]);
    expect(setup?.metadata.namespace).toBe('guestbook-staging');
    expect(setup?.spec.template.spec.serviceAccountName).toBe('setup-register');
    const [container] = setup?.spec.template.spec.containers ?? [];
    expect(container.image).toContain('@sha256:');
    expect(container.env).toEqual([{ name: 'CLIENT_SECRET', valueFrom: { secretKeyRef: { name: expect.stringMatching(/^machine-[0-9a-f]{32}$/u), key: 'CLIENT_SECRET' } } }]);
    expect(JSON.stringify(container.env)).not.toContain('"value"');
  });

  test('a changed revision is a new Job and an unchanged declaration is the same Job', async () => {
    const names = async (declared: ApplicationEksProductSetupJob) => (await jobs([declared])).map(({ metadata }) => metadata.name);
    const first = await names(job());
    expect(first).toHaveLength(1);
    expect(await names(job())).toEqual(first);
    expect(await names(job({ revision: 'next' }))).not.toEqual(first);
  });
});

const artifact = (id: string, logicalReference: string, sourceDigest: string) => ({ id, kind: 'artifact', spec: { artifactType: 'container', sourceDescriptor: { logicalReference, sourceDigest } } }) as unknown as ApplicationArtifactDeploymentNode;

describe('setup Job artifact binding', () => {
  const declared = (image: Record<string, string>): ApplicationAwsPlanResource => ({ ...plan([job({ image: { artifact: 'example/app:source' } })]).resources.find(({ id }) => id === 'product.setup-jobs')!,
    configuration: { composition: 'eks-product-setup-jobs', spec: { namespace: 'guestbook-staging', jobs: [{ id: 'register', image }] } } });

  test('binds a logical image reference to the built output and its source digest', () => {
    const bound = bindEksProductSetupJobArtifacts(declared({ artifact: 'example/app:source' }), [artifact('artifact.app', 'example/app:source', 'sha256:abc'), artifact('artifact.other', 'example/other:source', 'sha256:def')]);
    expect((bound.configuration.spec as { jobs: { image: unknown }[] }).jobs[0]?.image).toEqual({ output: 'output://artifact.app/immutableReference', identity: 'sha256:abc' });
  });

  test('leaves a pinned reference alone and refuses an artifact the compile does not build', () => {
    const pinned = declared({ reference: 'registry.example.test/app@sha256:' + '2'.repeat(64) });
    expect(bindEksProductSetupJobArtifacts(pinned, [])).toEqual(pinned);
    expect(() => bindEksProductSetupJobArtifacts(declared({ artifact: 'example/missing:source' }), [artifact('artifact.app', 'example/app:source', 'sha256:abc')]))
      .toThrow('PRODUCT_SETUP_JOB_ARTIFACT_UNKNOWN');
  });
});
