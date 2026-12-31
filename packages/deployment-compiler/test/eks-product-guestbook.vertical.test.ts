// typecast-file-boundary: the test inspects compiled Kubernetes objects after asserting their kinds.
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applicationQueryValidationArtifactProtocol, compileTypeKroComposition } from '@archimancy/compiler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';
import { neutralProductSpec } from './fixtures/eks-product-spec.js';

// GuestBook Start's own compile, bound to the product plan's bindings through
// its profile. Only the Vite server bundle is a fixture: its bytes don't
// affect placement or routing.
const example = resolve('examples/guestbook-start');
const manifestRoot = join(example, 'src', '.archimancy');
type K8sObject = {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  // biome-ignore lint/suspicious/noExplicitAny: compiled Kubernetes specs are read as untyped JSON after kind checks.
  readonly spec?: any;
};

let objects: readonly K8sObject[];
let out: string;
const { bindings } = compileApplicationEksProductPlan(neutralPlatformOutputs(), neutralProductSpec());

beforeAll(async () => {
  await expect(access(manifestRoot)).rejects.toThrow();
  const source = 'export {};\n';
  await mkdir(join(manifestRoot, 'web-artifacts'), { recursive: true });
  await mkdir(join(example, 'src', 'dist', 'server', 'server'), { recursive: true });
  await writeFile(join(example, 'src', 'dist', 'server', 'server', 'index.mjs'), source);
  await writeFile(join(manifestRoot, 'web-artifacts', 'server.json'), JSON.stringify({
    queryValidationProtocol: applicationQueryValidationArtifactProtocol,
    apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'application.ts', output: 'dist/server', target: 'server',
    digest: `sha256:${'c'.repeat(64)}`, entrypoint: 'server/index.mjs',
    artifacts: [{ path: 'server/index.mjs', bytes: source.length, digest: createHash('sha256').update(source).digest('hex') }],
  }));
  const previous = process.env.ARCHIMANCY_PLATFORM_BINDINGS;
  process.env.ARCHIMANCY_PLATFORM_BINDINGS = JSON.stringify(bindings);
  out = await mkdtemp(join(tmpdir(), 'archimancy-eks-guestbook-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: join(example, 'src', 'application.ts'),
      compositionName: 'app',
      outDir: out,
      runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: false,
        allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
      },
    });
    if (!result.ok) throw result.error;
    // Generated workloads (the web host among them) are templates of the application's ResourceGraphDefinition.
    const top = result.value.artifacts.resources as unknown as readonly (K8sObject & { readonly spec?: { readonly resources?: readonly { readonly template?: K8sObject }[] } })[];
    // The artifact list also carries each template's direct form; keep one object per kind and name.
    const templates = top.flatMap((object): K8sObject[] => object.kind === 'ResourceGraphDefinition'
      ? (object.spec?.resources ?? []).flatMap(({ template }: { readonly template?: K8sObject }) => template ? [template] : [])
      : []);
    const key = ({ kind, metadata }: K8sObject) => `${kind}/${metadata.name}`;
    const templated = new Set(templates.map(key));
    objects = [...templates, ...top.filter((object) => object.kind !== 'ResourceGraphDefinition' && !templated.has(key(object)))];
  } finally {
    if (previous === undefined) delete process.env.ARCHIMANCY_PLATFORM_BINDINGS;
    else process.env.ARCHIMANCY_PLATFORM_BINDINGS = previous;
  }
}, 180_000);

afterAll(async () => {
  await rm(manifestRoot, { recursive: true, force: true });
  await rm(join(example, 'src', 'dist'), { recursive: true, force: true });
  if (out) await rm(out, { recursive: true, force: true });
});

const leaves = (value: unknown): string[] => typeof value === 'string' ? [value]
  : Array.isArray(value) ? value.flatMap(leaves)
    : value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [];

describe('GuestBook Start compiled onto the EKS product profile', () => {
  test('one HTTPRoute on the internal gateway listener for exactly the bound hostname, and no Ingress, certificate or NodePort', () => {
    const routes = objects.filter(({ kind }) => kind === 'HTTPRoute');
    const service = objects.find(({ kind, metadata }) => kind === 'Service' && metadata.name === 'guestbook-start-web');
    expect(service?.spec.ports).toEqual([{ name: 'http', port: 3000, targetPort: 'http' }]);
    expect(routes).toHaveLength(1);
    expect(routes[0]?.metadata).toMatchObject({ name: 'web-route', namespace: 'guestbook-staging' });
    expect(routes[0]?.spec).toEqual({
      parentRefs: [{ name: 'internal', namespace: 'platform-gateway', sectionName: 'https' }],
      hostnames: ['guestbook.staging.example.test'],
      rules: [{
        matches: [{ path: { type: 'PathPrefix', value: '/' } }],
        filters: [{ type: 'RequestHeaderModifier', requestHeaderModifier: { set: [
          { name: 'x-forwarded-host', value: 'guestbook.staging.example.test' },
          { name: 'x-forwarded-proto', value: 'https' },
        ] } }],
        backendRefs: [{ name: service?.metadata.name, port: 3000 }],
      }],
    });
    expect(objects.filter(({ kind }) => ['Ingress', 'Certificate'].includes(kind))).toEqual([]);
    expect(objects.filter(({ kind, spec }) => kind === 'Service' && spec?.type && spec.type !== 'ClusterIP')).toEqual([]);
  });

  test('every namespaced object is in the product namespace, and the bound hostname is the only platform name', () => {
    // CustomResourceDefinitions are cluster-scoped.
    const namespaces = new Set(objects.filter(({ kind }) => kind !== 'CustomResourceDefinition').map(({ metadata }) => metadata.namespace).filter(Boolean));
    expect([...namespaces]).toEqual(['guestbook-staging']);
    expect([...new Set(leaves(objects).filter((value) => /example\.test\.?$/u.test(value)))]).toEqual(['guestbook.staging.example.test']);
  });

  test('instantiates no database of its own: its variants bind the platform database, so no installation profile creates a local Cluster', () => {
    expect(objects.filter(({ kind }) => ['Cluster', 'ClickHouseInstallation'].includes(kind))).toEqual([]);
  });

  test('a processor on the platform\'s credentialed stream creates its own durable consumer: the controller holds no credentials, so no Consumer resource is emitted', () => {
    expect(objects.filter(({ kind }) => kind === 'Consumer')).toEqual([]);
    const processors = objects.filter(({ kind, spec }) => kind === 'Deployment'
      && JSON.stringify(spec).includes('ARCHIMANCY_NATS_CREDENTIALS'));
    for (const processor of processors) expect(JSON.stringify(processor.spec), processor.metadata.name).toContain('ARCHIMANCY_NATS_CONSUMER_FILTER_SUBJECTS');
  });

  test('the stateless web host uses soft preferred zone affinity with no hard zone or capacity-class nodeSelector and does not tolerate the stable pool', () => {
    const host = objects.find(({ kind, metadata }) => kind === 'Deployment' && metadata.name === 'guestbook-start-web');
    const pod = host?.spec.template.spec;
    expect(pod.tolerations).toBeUndefined();
    expect(pod.nodeSelector).toBeUndefined();
    expect(JSON.stringify(pod.affinity)).not.toContain('requiredDuringSchedulingIgnoredDuringExecution');
    expect(pod.affinity).toMatchObject({
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            preference: {
              matchExpressions: [
                { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] },
              ],
            },
          },
        ],
      },
    });
    expect(pod.topologySpreadConstraints).toEqual(['kubernetes.io/hostname', 'karpenter.sh/capacity-type'].map((topologyKey) => ({
      maxSkew: 1, topologyKey, whenUnsatisfiable: 'ScheduleAnyway', labelSelector: { matchLabels: host?.spec.selector.matchLabels },
    })));
  });
});
