// typecast-file-boundary: the test reads rendered TypeKro Jobs as untyped Kubernetes JSON.
import { describe, expect, test } from 'vitest';
import { applicationEksProductTypeKroCompositions } from '@archimancy/deployment-typekro';
import { checkApplicationConsumerPlan } from '../src/consumer-plan-checks.js';
import { compileApplicationEksProductPlan, type ApplicationEksProductSetupJob } from '../src/eks-product-plan.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';
import { neutralIdentity, neutralIdentityPlatformOutputs, neutralProductSpec } from './fixtures/eks-product-spec.js';

const registration: ApplicationEksProductSetupJob = {
  id: 'register',
  image: { artifact: 'example/app:source' },
  command: ['bun', 'scripts/register.ts', '--manifest', 'docs/registrations.json'],
  env: { BASE_URL: 'https://guestbook.staging.example.test' },
  secretEnv: [
    { env: 'SESSION_KEY', from: { secret: 'session' }, key: 'cookie-secret' },
    { env: 'CLIENT_ID', from: { machineClient: 'operator' }, key: 'CLIENT_ID' },
    { env: 'CLIENT_SECRET', from: { machineClient: 'operator' }, key: 'CLIENT_SECRET' },
  ],
};
const link = { client: 'operator', revision: 1 };
const producer = (setupJobs: readonly ApplicationEksProductSetupJob[] = [registration]) => neutralProductSpec({
  identity: neutralIdentity,
  machineIdentity: { grants: [{ ...link, consumer: 'guestbook', role: 'operator', scopes: ['sources:write'] }], clients: [{ ...link, producer: 'guestbook' }] },
  setupJobs,
});
const outputs = () => neutralIdentityPlatformOutputs();
const setup = (jobs?: readonly ApplicationEksProductSetupJob[]) => compileApplicationEksProductPlan(outputs(), producer(jobs));
const resource = (plan: ReturnType<typeof setup>['plan']) => plan.resources.find(({ id }) => id === 'product.setup-jobs');
const render = async (jobs?: readonly ApplicationEksProductSetupJob[]) => {
  const configuration = resource(setup(jobs).plan)?.configuration as { composition: string; spec: unknown };
  const composition = applicationEksProductTypeKroCompositions[configuration.composition];
  if (!composition) throw new Error('setup jobs composition is not registered');
  const declarations = await composition.render({ resourceId: 'product.setup-jobs', spec: configuration.spec, output: value => value, plan: { strict: false } });
  return declarations.map(({ props }) => JSON.parse(JSON.stringify(props.resource)) as { kind: string; metadata: { name: string; namespace: string }; spec: any });
};

describe('EKS product setup Jobs', () => {
  test('are one composition after the projected secrets, with secret references and never values', () => {
    const { plan } = setup();
    const planned = resource(plan);
    expect(planned).toMatchObject({ service: 'typekro', resourceType: 'composition',
      configuration: { composition: 'eks-product-setup-jobs', afterResourceIds: ['product.secrets'] } });
    expect(plan.edges).toContainEqual({ from: 'product.secrets', to: 'product.setup-jobs', relationship: 'requiresReady' });
    const [job] = (planned?.configuration.spec as { jobs: { secretEnv: { name: string; secret: string; key: string }[]; image: unknown }[] }).jobs;
    const clientSecret = setup().bindings.machineIdentity?.grants[0]?.clientId;
    expect(job?.secretEnv).toEqual([
      { name: 'SESSION_KEY', secret: 'guestbook-session', key: 'cookie-secret' },
      { name: 'CLIENT_ID', secret: clientSecret, key: 'CLIENT_ID' },
      { name: 'CLIENT_SECRET', secret: clientSecret, key: 'CLIENT_SECRET' },
    ]);
    expect(job?.image).toEqual({ artifact: 'example/app:source' });
    // The plan carries names and keys only; no field holds a value.
    expect(JSON.stringify(planned)).not.toMatch(/"value":"[^"]*(secret|password)/iu);
    expect(setup([]).plan.resources.some(({ id }) => id === 'product.setup-jobs')).toBe(false);
  });

  test('render as Jobs under their own ServiceAccount, with secretKeyRef variables only', async () => {
    const [account, job] = (await render()).sort((left) => left.kind === 'ServiceAccount' ? -1 : 1);
    expect(account).toMatchObject({ kind: 'ServiceAccount', metadata: { name: 'setup-register', namespace: 'guestbook-staging' } });
    const pod = job?.spec.template.spec;
    expect(pod).toMatchObject({ serviceAccountName: 'setup-register', automountServiceAccountToken: false, restartPolicy: 'Never' });
    expect(pod.serviceAccountName).not.toBe('default');
    const [container] = pod.containers;
    expect(container).toMatchObject({ command: ['bun', 'scripts/register.ts', '--manifest', 'docs/registrations.json'],
      resources: { requests: { cpu: '250m', memory: '512Mi' }, limits: { cpu: '250m', memory: '512Mi' } },
      securityContext: { allowPrivilegeEscalation: false, runAsNonRoot: true, capabilities: { drop: ['ALL'] } } });
    expect(container.env).toEqual(expect.arrayContaining([
      { name: 'BASE_URL', value: 'https://guestbook.staging.example.test' },
      { name: 'SESSION_KEY', valueFrom: { secretKeyRef: { name: 'guestbook-session', key: 'cookie-secret' } } },
    ]));
    expect(container.env.filter(({ valueFrom }: { valueFrom?: unknown }) => valueFrom === undefined).map(({ name }: { name: string }) => name)).toEqual(['BASE_URL']);
    expect(job?.spec).toMatchObject({ backoffLimit: 3, activeDeadlineSeconds: 900 });
  });

  test('re-run when the spec or revision changes and keep the same Job otherwise', async () => {
    const name = async (job: ApplicationEksProductSetupJob) => (await render([job])).find(({ kind }) => kind === 'Job')?.metadata.name;
    const first = await name(registration);
    expect(first).toMatch(/^setup-register-[0-9a-f]{8}$/u);
    expect(await name({ ...registration })).toBe(first);
    expect(await name({ ...registration, revision: '2' })).not.toBe(first);
    expect(await name({ ...registration, command: ['bun', 'scripts/register.ts', '--manifest', 'other.json'] })).not.toBe(first);
    expect(await name({ ...registration, image: { artifact: 'example/other:source' } })).not.toBe(first);
  });

  test('are refused when they read a secret or key the product does not hold', () => {
    const refused = (job: ApplicationEksProductSetupJob, message: string) => expect(() => setup([job])).toThrow(message);
    refused({ ...registration, secretEnv: [{ env: 'X', from: { secret: 'missing' }, key: 'cookie-secret' }] }, 'PRODUCT_SETUP_JOB_SECRET_UNDECLARED');
    refused({ ...registration, secretEnv: [{ env: 'X', from: { secret: 'session' }, key: 'other' }] }, 'PRODUCT_SETUP_JOB_SECRET_KEY_UNDECLARED');
    refused({ ...registration, secretEnv: [{ env: 'X', from: { machineClient: 'unknown' }, key: 'CLIENT_ID' }] }, 'PRODUCT_SETUP_JOB_MACHINE_CLIENT_UNRESOLVED');
    refused({ ...registration, secretEnv: [{ env: 'X', from: { machineClient: 'operator' }, key: 'TOKEN' }] }, 'PRODUCT_SETUP_JOB_SECRET_KEY_UNDECLARED');
    refused({ ...registration, env: { SESSION_KEY: 'x' } }, 'PRODUCT_SETUP_JOB_ENV_INVALID');
    refused({ ...registration, command: [] }, 'PRODUCT_SETUP_JOB_COMMAND_REQUIRED');
    refused({ ...registration, image: ' ' }, 'PRODUCT_SETUP_JOB_IMAGE_REQUIRED');
    refused({ ...registration, timeoutSeconds: 10 }, 'PRODUCT_SETUP_JOB_LIMITS_INVALID');
    expect(() => setup([registration, registration])).toThrow('declares setup job register twice');
  });

  test('count in the namespace quota and placement checks of the plan check', async () => {
    const facts = neutralPlatformOutputs();
    const objects = async (jobs: readonly ApplicationEksProductSetupJob[], quota: { cpu: string; memory: string }) => {
      const spec = { ...producer(jobs), quota };
      const { plan } = compileApplicationEksProductPlan(outputs(), spec);
      const rendered = [];
      for (const { configuration } of plan.resources.filter(({ service }) => service === 'typekro')) {
        const { composition, spec: compositionSpec } = configuration as { composition: string; spec: unknown };
        const found = applicationEksProductTypeKroCompositions[composition];
        for (const { props } of await found!.render({ resourceId: composition, spec: compositionSpec, output: value => value, plan: { strict: false } })) {
          rendered.push(JSON.parse(JSON.stringify(props.resource)));
        }
      }
      return rendered;
    };
    const check = (rendered: Awaited<ReturnType<typeof objects>>) => checkApplicationConsumerPlan({ namespace: 'guestbook-staging', objects: rendered, facts });
    expect(check(await objects([registration], { cpu: '4', memory: '8Gi' }))).toEqual([]);
    const exceeded = check(await objects([{ ...registration, resources: { cpu: '1', memory: '2Gi' } }], { cpu: '500m', memory: '1Gi' }));
    expect(exceeded.map(({ code }) => code)).toEqual(expect.arrayContaining(['CONSUMER_PLAN_QUOTA_EXCEEDED']));
    expect(exceeded.map(({ message }) => message).join('\n')).toContain('Job/setup-register');
    // Its ServiceAccount is declared in the namespace, so the placement check finds no missing account.
    expect(check(await objects([registration], { cpu: '4', memory: '8Gi' })).some(({ code }) => code === 'CONSUMER_PLAN_SERVICE_ACCOUNT_MISSING')).toBe(false);
  });
});
