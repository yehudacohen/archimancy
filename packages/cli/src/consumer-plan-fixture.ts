// typecast-file-boundary: fixture files, compiled bundle JSON and rendered TypeKro objects are JSON values; each
// field is checked before use, and the replay works only on a private copy of the fixture.
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { applicationDeploymentCompilerVersion, emitApplicationDeploymentGraph } from '@archimancy/compiler';
import { type ApplicationAwsPlatformOutputs, readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import {
  type ApplicationConsumerPlanFinding,
  type ApplicationConsumerPlanObject,
  type ApplicationEksProductSpec,
  applicationEksProductTenantNamespace,
  checkApplicationConsumerPlan,
  compileApplicationEksProductPlan,
} from '@archimancy/deployment-compiler';
import { applicationAwsTypeKroCompositions } from '@archimancy/deployment-alchemy';
import type { StagedApplicationInstance } from './application-deployment-instance-files.js';
import { readGeneratedApplicationGraph } from './application-deployment-registry.js';
import { resolveApplicationInstallationValues } from './application-installation-values.js';

/**
 * A product's recorded plan inputs: its compiled application (the compiler's JSON outputs, no code bundles), the
 * selected product profile after its compile, its peers, its installation instance and the platform outputs it was
 * planned against. The product records it from its own plan-only deploy; the framework replays it with its current
 * code against current or recorded cluster facts, in minutes and with no cloud call.
 */
export interface ApplicationConsumerPlanFixture {
  readonly apiVersion: typeof fixtureApiVersion;
  readonly product: string;
  readonly environment: string;
  readonly profile: string;
  readonly recordedAt: string;
  readonly compilerVersion: string;
  /** The product's project root when recorded; the replayed emission uses it only as its declared workspace root. */
  readonly projectRoot: string;
  /** The compiled bundle's folder when recorded; its absolute paths are rewritten to the replay's private copy. */
  readonly compileRoot: string;
  readonly bundle: string;
  readonly instance: { readonly name: string; readonly namespace: string; readonly spec: Readonly<Record<string, unknown>> };
  readonly spec: ApplicationEksProductSpec;
  readonly peers: readonly ApplicationEksProductSpec[];
  /** The product's machine-credential history at record time (revisions already reserved by earlier applies). */
  readonly machineHistory: MachineHistory;
}
type MachineHistory = Parameters<typeof compileApplicationEksProductPlan>[3];

const fixtureApiVersion = 'archimancy.consumerPlanFixture/v1alpha1';
const fixtureFile = 'fixture.json';
const factsFile = 'platform-outputs.json';
const compileFolder = 'compile';
// Code bundles are images' contents, not plan inputs; the replay reads only the compiler's JSON and text outputs.
const codeExtensions = new Set(['.mjs', '.js', '.cjs', '.map', '.ts', '.mts', '.cts', '.node', '.wasm']);

/** Writes a fixture directory (replacing any earlier one at `out` only after the new one is complete). */
export async function recordApplicationConsumerPlanFixture(input: {
  readonly out: string;
  readonly bundlePath: string;
  readonly projectRoot: string;
  readonly profile: string;
  readonly instance: Pick<StagedApplicationInstance, 'name' | 'namespace' | 'spec'>;
  readonly spec: ApplicationEksProductSpec;
  readonly peers: readonly ApplicationEksProductSpec[];
  readonly machineHistory: MachineHistory;
  readonly platformOutputs: string;
}): Promise<void> {
  const staged = `${input.out}.${process.pid}.recording`;
  await rm(staged, { recursive: true, force: true });
  await mkdir(staged, { recursive: true, mode: 0o700 });
  const compileRoot = dirname(input.bundlePath);
  await cp(compileRoot, join(staged, compileFolder), {
    recursive: true,
    filter: source => !source.split('/').includes('node_modules') && !codeExtensions.has(extname(source)),
  });
  readApplicationAwsPlatformOutputs(await readFile(input.platformOutputs, 'utf8'));
  await cp(input.platformOutputs, join(staged, factsFile));
  const fixture: ApplicationConsumerPlanFixture = {
    apiVersion: fixtureApiVersion, product: input.spec.product, environment: input.spec.environment, profile: input.profile,
    recordedAt: new Date().toISOString(), compilerVersion: applicationDeploymentCompilerVersion,
    projectRoot: input.projectRoot, compileRoot, bundle: basename(input.bundlePath),
    instance: { name: input.instance.name, namespace: input.instance.namespace, spec: input.instance.spec },
    spec: input.spec, peers: input.peers, machineHistory: input.machineHistory,
  };
  await writeFile(join(staged, fixtureFile), `${JSON.stringify(fixture, null, 2)}\n`, { mode: 0o600 });
  await rm(input.out, { recursive: true, force: true });
  await rename(staged, input.out);
}

export async function readApplicationConsumerPlanFixture(directory: string): Promise<ApplicationConsumerPlanFixture> {
  const value: unknown = JSON.parse(await readFile(join(directory, fixtureFile), 'utf8'));
  const fixture = value as ApplicationConsumerPlanFixture;
  if (!value || typeof value !== 'object' || fixture.apiVersion !== fixtureApiVersion
    || typeof fixture.compileRoot !== 'string' || typeof fixture.bundle !== 'string' || typeof fixture.projectRoot !== 'string'
    || !fixture.instance || typeof fixture.instance.namespace !== 'string' || !fixture.spec || !Array.isArray(fixture.peers)) {
    throw new Error(`CONSUMER_PLAN_FIXTURE_INVALID: ${join(directory, fixtureFile)} is not a ${fixtureApiVersion} fixture.`);
  }
  return fixture;
}

export interface ApplicationConsumerPlanReplay {
  readonly fixture: ApplicationConsumerPlanFixture;
  readonly namespace?: string;
  readonly findings: readonly ApplicationConsumerPlanFinding[];
  readonly objects: number;
  readonly elapsedMs: number;
}

/**
 * Replays a fixture with this framework's code: the product plan from the facts, the plan's tenant compositions,
 * and the application's deployment emission, then the placement, quota and Kubernetes API checks. The fixture is
 * copied first, so neither it nor anything it was recorded from is written.
 */
export async function replayApplicationConsumerPlanFixture(directory: string, options: {
  /** Cluster facts to check against; defaults to the outputs recorded with the fixture. */
  readonly facts?: ApplicationAwsPlatformOutputs;
} = {}): Promise<ApplicationConsumerPlanReplay> {
  const began = performance.now();
  const fixture = await readApplicationConsumerPlanFixture(directory);
  const facts = options.facts ?? readApplicationAwsPlatformOutputs(await readFile(join(directory, factsFile), 'utf8'));
  const scratch = await mkdtemp(join(tmpdir(), 'archimancy-consumer-plan-'));
  const finish = (findings: readonly ApplicationConsumerPlanFinding[], objects = 0, namespace?: string): ApplicationConsumerPlanReplay =>
    ({ fixture, ...(namespace ? { namespace } : {}), findings, objects, elapsedMs: Math.round(performance.now() - began) });
  try {
    let product: ReturnType<typeof compileApplicationEksProductPlan>;
    try { product = compileApplicationEksProductPlan(facts, fixture.spec, fixture.peers, fixture.machineHistory ?? []); }
    catch (cause) { return finish([graphFinding('CONSUMER_PLAN_PRODUCT_PLAN_REFUSED', cause)]); }
    const namespace = applicationEksProductTenantNamespace(product.plan);
    const productObjects: ApplicationConsumerPlanObject[] = [];
    for (const resource of product.plan.resources) {
      if (resource.service !== 'typekro' || resource.resourceType !== 'composition') continue;
      const configuration = resource.configuration as { readonly composition?: string; readonly spec?: unknown };
      const composition = configuration.composition ? applicationAwsTypeKroCompositions()[configuration.composition] : undefined;
      if (!composition) return finish([{ check: 'graph', code: 'CONSUMER_PLAN_COMPOSITION_UNKNOWN', object: resource.id,
        message: `Plan resource ${resource.id} names composition ${String(configuration.composition)}, which this framework does not provide.` }]);
      try {
        const rendered = await composition.render({ resourceId: resource.id, spec: configuration.spec, output: value => value, plan: { strict: false } });
        for (const declaration of rendered) productObjects.push(kubernetesObject(declaration.props.resource));
      } catch (cause) { return finish([graphFinding('CONSUMER_PLAN_COMPOSITION_REFUSED', cause, resource.id)]); }
    }
    const copy = join(scratch, compileFolder);
    await cp(join(directory, compileFolder), copy, { recursive: true });
    await rebaseRecordedPaths(copy, fixture.compileRoot, copy);
    const bundlePath = join(copy, fixture.bundle);
    const output = join(scratch, 'emitted');
    await mkdir(output);
    let applicationObjects: ApplicationConsumerPlanObject[];
    try {
      const source = await readGeneratedApplicationGraph(bundlePath, fixture.projectRoot);
      const graph = resolveApplicationInstallationValues(source, fixture.instance.spec, { preserveUnknownReferences: true });
      const bundle = JSON.parse(await readFile(bundlePath, 'utf8')) as { readonly spec?: { readonly applicationGraph?: { readonly digest?: string } } };
      const emitted = await emitApplicationDeploymentGraph({
        bundlePath, outputDirectory: output, projectRoot: fixture.projectRoot, graph,
        sourceGraphDigest: String(bundle.spec?.applicationGraph?.digest), compilerVersion: applicationDeploymentCompilerVersion,
        context: 'consumer-plan-check', controlPlaneNamespace: fixture.instance.namespace, instance: fixture.instance.name,
        profile: fixture.profile, strategy: 'direct', installationSpec: fixture.instance.spec, externallyOwnedNamespaces: [namespace],
      });
      applicationObjects = emitted.resources.flatMap(entry => {
        const include = (entry as { readonly includeWhen?: readonly unknown[] }).includeWhen;
        if (Array.isArray(include) && include.some(value => value === false || value === 'false')) return [];
        const template = (entry as { readonly template?: unknown }).template;
        return template && typeof template === 'object' && typeof Reflect.get(template, 'kind') === 'string'
          ? [template as ApplicationConsumerPlanObject] : [];
      });
    } catch (cause) { return finish([graphFinding('CONSUMER_PLAN_DEPLOYMENT_GRAPH_REFUSED', cause)], 0, namespace); }
    const objects = [...productObjects, ...applicationObjects];
    return finish(checkApplicationConsumerPlan({ namespace, objects, facts }), objects.length, namespace);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** A rendered TypeKro resource as plain Kubernetes JSON. */
function kubernetesObject(resource: unknown): ApplicationConsumerPlanObject {
  const value: unknown = JSON.parse(JSON.stringify(resource));
  if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'kind') !== 'string') {
    throw new Error('CONSUMER_PLAN_RENDERED_OBJECT_INVALID: a product composition rendered an object without a kind.');
  }
  return value as ApplicationConsumerPlanObject;
}

/** The refused step's own code (`[CODE]` or a leading `CODE:`) and its first line. */
function graphFinding(fallback: string, cause: unknown, object?: string): ApplicationConsumerPlanFinding {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = /\[([A-Z][A-Z0-9_]{2,127})\]/u.exec(message)?.[1] ?? /^([A-Z][A-Z0-9_]{2,127})\b/u.exec(message)?.[1] ?? fallback;
  return { check: 'graph', code, ...(object ? { object } : {}), message: message.split('\n')[0]?.slice(0, 2000) ?? fallback };
}

/** Rewrites the recorded compile folder's absolute paths in the copy's JSON files to the copy itself. */
async function rebaseRecordedPaths(root: string, recorded: string, replacement: string): Promise<void> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || extname(entry.name) !== '.json') continue;
    const path = join(entry.parentPath, entry.name);
    const text = await readFile(path, 'utf8');
    if (text.includes(recorded)) await writeFile(path, text.split(recorded).join(replacement));
  }
}
