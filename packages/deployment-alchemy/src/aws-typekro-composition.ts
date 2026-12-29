// typecast-file-boundary: TypeKro's Alchemy declarations carry Alchemy
// Output values in props that its static prop types describe as resolved.
import type { ApplicationAwsDeploymentPlan, ApplicationAwsPlanResource } from "@archimancy/deployment-contract";
import {
  type ApplicationTypeKroDeclaration,
  type ApplicationTypeKroPlatformComposition,
  applicationTypeKroPlatformCompositions,
} from "@archimancy/deployment-typekro";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { type AlchemyArtifactBinding, KroResource, materializeAlchemyResources } from "typekro/alchemy";
import { artifactOutput, type DeclaredInputBinding, lowerPlanValue } from "typekro/experimental/planning";
import { applicationAwsPostgresTenantDatabasesComposition } from "./aws-postgres-tenant-setup.js";
import { applicationEksProductDatabaseSetupComposition } from "./eks-product-database-setup.js";
import { typeKroMaterializationComponents } from "./typekro-components.js";
import { withOrderingOnlyPrerequisites } from "./typekro-ordering.js";

type PlanOutputs = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

const outputReference = /^output:\/\/(.+)\/([^/]+)$/u;

/** The object handles of each materialized composition record. */
const compositionHandles = new WeakMap<object, readonly unknown[]>();

/**
 * The Kubernetes connection of an EKS cluster: its endpoint and CA from the
 * cluster's outputs, and a re-derived `aws eks get-token` credential, so no
 * token or key ever enters Alchemy state.
 */
export function applicationAwsEksConnection(
  plan: Pick<ApplicationAwsDeploymentPlan, "region">,
  cluster: Readonly<Record<string, unknown>>,
  /** The AWS CLI profile the token is issued under; the ambient default when omitted. */
  awsProfile?: string,
): unknown {
  return Output.map(
    Output.all(Output.asOutput(cluster.clusterName), Output.asOutput(cluster.endpoint), Output.asOutput(cluster.certificateAuthorityData)) as never,
    ([name, server, caData]: readonly [string, string, string]) => ({
      loadFromDefault: false,
      context: name,
      cluster: { name, server, caData },
      user: {
        name: `${name}-eks-token`,
        exec: {
          apiVersion: "client.authentication.k8s.io/v1beta1",
          command: "aws",
          args: ["eks", "get-token", "--cluster-name", name, "--region", plan.region, "--output", "json", ...(awsProfile ? ["--profile", awsProfile] : [])],
          interactiveMode: "Never",
        },
      },
    }),
  );
}

/** Every in-cluster composition an AWS plan may name, plus any a caller registers. */
export function applicationAwsTypeKroCompositions(
  registered: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = {},
): Readonly<Record<string, ApplicationTypeKroPlatformComposition>> {
  return {
    ...applicationTypeKroPlatformCompositions,
    'postgres-tenant-databases': applicationAwsPostgresTenantDatabasesComposition,
    'eks-product-database-roles': applicationEksProductDatabaseSetupComposition,
    ...registered,
  };
}

/**
 * Refuses a plan naming an in-cluster composition with no implementation,
 * before anything is applied (materialization refuses it again).
 */
export function assertApplicationAwsTypeKroCompositionsRegistered(
  plan: Pick<ApplicationAwsDeploymentPlan, "resources">,
  registered: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = {},
): void {
  const compositions = applicationAwsTypeKroCompositions(registered);
  const missing = plan.resources
    .filter(({ service }) => service === "typekro")
    .map(({ id, configuration }) => ({ id, composition: typeof configuration.composition === "string" ? configuration.composition : "" }))
    .filter(({ composition }) => !compositions[composition]);
  if (missing.length > 0) {
    throw new Error(
      `PLATFORM_COMPOSITION_UNREGISTERED: ${missing.map(({ id, composition }) => `${id} (${composition || "<none>"})`).join(", ")} `
      + `have no registered implementation. Registered: ${Object.keys(compositions).sort().join(", ")}.`,
    );
  }
}

/** How long a declaration that others wait for may take to become ready. */
const readinessTimeoutMs = 15 * 60_000;

/**
 * The compositions another plan resource waits for (`afterResourceIds` or
 * `output://<compositionId>/<output>` references). Their declarations complete
 * only once ready, so dependents never reach an operator whose webhook has no
 * endpoints yet or read a status output before the controller populates it.
 */
export function awaitedApplicationAwsTypeKroCompositions(
  plan: Pick<ApplicationAwsDeploymentPlan, "resources">,
): ReadonlySet<string> {
  const compositions = new Set(plan.resources.filter(({ service }) => service === "typekro").map(({ id }) => id));
  const awaited = new Set<string>();
  for (const resource of plan.resources) {
    const after = Array.isArray(resource.configuration.afterResourceIds) ? resource.configuration.afterResourceIds : [];
    for (const id of after) {
      if (typeof id === "string" && compositions.has(id)) awaited.add(id);
    }
    for (const leaf of stringLeaves(resource.configuration)) {
      const match = outputReference.exec(leaf);
      if (match?.[1] && compositions.has(match[1])) awaited.add(match[1]);
    }
  }
  return awaited;
}

/**
 * Extract the live ALB/Ingress load balancer hostname from a materialized
 * TypeKro `KroResource` properties object (`deployedResource.status.loadBalancer.ingress[].hostname`).
 */
export function extractIngressLoadBalancerHostname(compositionId: string, value: unknown): string {
  const record = value && typeof value === "object"
    ? value as { readonly deployedResource?: unknown }
    : undefined;
  const deployed = record?.deployedResource && typeof record.deployedResource === "object"
    ? record.deployedResource as {
        readonly status?: {
          readonly loadBalancer?: {
            readonly ingress?: readonly { readonly hostname?: unknown }[];
          };
        };
      }
    : undefined;
  const entries = deployed?.status?.loadBalancer?.ingress;
  const hostname = Array.isArray(entries)
    ? entries
        .map((entry) => (typeof entry?.hostname === "string" ? entry.hostname.trim() : ""))
        .find((candidate) => candidate.length > 0)
    : undefined;
  if (!hostname) {
    throw new Error(`TypeKro composition ${compositionId} productPublicIngress has no status.loadBalancer.ingress[0].hostname.`);
  }
  return hostname;
}

/**
 * Renders one `typekro/composition` plan resource into TypeKro's Alchemy
 * resources. Output references in its spec become TypeKro artifact outputs
 * bound to the producing plan resources, every declaration reaches the
 * cluster through the connection output, and the whole composition waits
 * for the resources named in `afterResourceIds`.
 *
 * A dependency is a readiness gate: a declaration another declaration
 * depends on, and every declaration of a composition another composition
 * waits for (`awaited`), completes only when its readiness evaluator passes
 * (a HelmRelease when Flux reports it Ready, so its controllers and webhooks
 * serve). Declarations nothing waits for, such as a certificate that a DNS
 * delegation still holds back, are applied without blocking the deploy.
 */
export function materializeApplicationAwsTypeKroComposition(
  resource: ApplicationAwsPlanResource,
  outputs: PlanOutputs,
  registered: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = {},
  awaited = false,
  additionalPrerequisites: readonly unknown[] = [],
): Effect.Effect<Readonly<Record<string, unknown>>, unknown, never> {
  return Effect.gen(function* () {
    const config = resource.configuration;
    const compositions = applicationAwsTypeKroCompositions(registered);
    const compositionId = typeof config.composition === "string" ? config.composition : "";
    const composition = compositions[compositionId];
    if (!composition) {
      return yield* Effect.fail(new Error(
        `TypeKro composition ${resource.id} names ${compositionId || "<none>"}, which has no registered implementation. `
        + `Registered: ${Object.keys(compositions).sort().join(", ")}.`,
      ));
    }
    const produced = (id: string, name: string): unknown => {
      const value = outputs[id]?.[name];
      if (value === undefined) throw new Error(`TypeKro composition ${resource.id} references ${id}/${name}, which is not materialized.`);
      return value;
    };
    const connection = typeof config.connection === "string" ? outputReference.exec(config.connection) : null;
    if (!connection?.[1] || connection[2] !== "connection") throw new Error(`TypeKro composition ${resource.id} has no cluster connection output.`);
    const kubeConfigOptions = produced(connection[1], "connection");

    const requirements = new Map<string, Set<string>>();
    for (const value of stringLeaves(config.spec)) {
      const match = outputReference.exec(value);
      if (!match?.[1] || !match[2]) continue;
      produced(match[1], match[2]);
      requirements.set(match[1], (requirements.get(match[1]) ?? new Set()).add(match[2]));
    }
    const inputs: Record<string, DeclaredInputBinding> = {};
    const artifacts: Record<string, AlchemyArtifactBinding> = {};
    const staticOutputs = new Map<string, string>();
    for (const [id, names] of [...requirements].sort(([left], [right]) => left.localeCompare(right))) {
      const sorted = [...names].sort();
      const producer = producingResource(resource.id, id, outputs[id]);
      if (producer.kind === "static") {
        for (const name of sorted) {
          const value = produced(id, name);
          if (!isStaticOutputPrimitive(value)) {
            throw new Error(
              `TypeKro composition ${resource.id} references ${id}/${name}, which is neither an Alchemy output nor a static primitive value.`,
            );
          }
          staticOutputs.set(`output://${id}/${name}`, String(value));
        }
        continue;
      }
      inputs[id] = { kind: "artifact", requirement: { id, kind: "archimancy-aws-resource", descriptor: lowerPlanValue({ resourceId: id }, { strict: true }).value, outputs: sorted } };
      artifacts[id] = {
        resource: producer.resource as never,
        outputs: Object.fromEntries(sorted.map((name) => [name, produced(id, name)])),
      };
    }
    const rendered = yield* Effect.promise(() => composition.render({
      resourceId: resource.id,
      spec: config.spec,
      output: (value) => {
        const match = outputReference.exec(value);
        if (!match?.[1] || !match[2]) return value;
        const staticValue = staticOutputs.get(value);
        if (staticValue !== undefined) return staticValue;
        return artifactOutput(match[1], match[2]);
      },
      plan: { strict: true, ...(Object.keys(inputs).length > 0 ? { inputs } : {}) },
    }));

    // Declaration ids are scoped by the plan resource, so two compositions
    // never share an Alchemy logical id and each one keeps its tier. The tier
    // owns removal: TypeKro marks singleton-owned objects `retain`, but a
    // composition is disposable, so every object it renders is destroyed with it.
    const scoped = (id: string) => `${resource.id}.${id}`;
    const dependedOn = new Set(rendered.flatMap(({ dependsOn, schedulingDependsOn }) => [...dependsOn, ...(schedulingDependsOn ?? [])]));
    const declarations: ApplicationTypeKroDeclaration[] = rendered.map((declaration) => {
      const { retain: _singletonRetain, ...props } = declaration.props as typeof declaration.props & { readonly retain?: boolean };
      const rawResource = props.resource as { readonly apiVersion?: unknown; readonly kind?: unknown } | undefined;
      const isJob = rawResource?.apiVersion === "batch/v1" && rawResource.kind === "Job";
      const gate = awaited || dependedOn.has(declaration.id) || isJob;
      return {
        ...declaration,
        id: scoped(declaration.id),
        dependsOn: declaration.dependsOn.map(scoped),
        ...(declaration.schedulingDependsOn ? { schedulingDependsOn: declaration.schedulingDependsOn.map(scoped) } : {}),
        props: {
          ...props,
          kubeConfigOptions: kubeConfigOptions as never,
          ...(gate ? { options: { ...props.options, waitForReady: true, timeout: Math.max(props.options?.timeout ?? 0, readinessTimeoutMs) } } : {}),
        },
      };
    });
    const after = Array.isArray(config.afterResourceIds)
      ? config.afterResourceIds.flatMap((id) => {
          const prerequisite = typeof id === "string" ? outputs[id] : undefined;
          if (!prerequisite) throw new Error(`TypeKro composition ${resource.id} must wait for ${String(id)}, which is not materialized.`);
          // Another composition is a record of its objects: wait for every one.
          return compositionHandles.get(prerequisite) ?? [prerequisite];
        })
      : [];
    const resources: Record<string, unknown> = {};
    for (const component of typeKroMaterializationComponents(declarations)) {
      const prerequisites = [...after, ...additionalPrerequisites, ...component.orderingOnlyDeclarationIds.map((id) => resources[id])];
      Object.assign(resources, yield* materializeAlchemyResources(
        KroResource,
        withOrderingOnlyPrerequisites(component.declarations, prerequisites),
        { artifacts },
      ));
    }
    const handles = Object.values(resources);
    const primaryIngressDeclaration = declarations.find(
      (declaration) => (declaration.props as { readonly resourceId?: unknown }).resourceId === "productPublicIngress",
    );
    const primaryIngressHandle = primaryIngressDeclaration ? resources[primaryIngressDeclaration.id] : undefined;
    const record = {
      ...resources,
      ...(primaryIngressHandle !== undefined
        ? {
            loadBalancerHostname: Output.map(
              Output.of(primaryIngressHandle as never),
              (value: unknown) => extractIngressLoadBalancerHostname(resource.id, value),
            ),
          }
        : {}),
      ready: handles.length > 0 ? Output.map(Output.all(...handles.map((handle) => Output.of(handle as never))) as never, () => true) : true,
    };
    compositionHandles.set(record, handles);
    return record;
  }) as never;
}

/**
 * The Alchemy resource behind a plan resource's outputs. TypeKro binds an
 * artifact to a real Alchemy resource; a native resource's outputs are often a
 * plain record of that resource's Outputs (a zone, a cluster with its
 * connection), so the resource is found through them: the upstream whose
 * logical id is the plan id, or the only upstream.
 */
function isStaticOutputPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean";
}

function producingResource(
  compositionId: string,
  id: string,
  produced: unknown,
): { readonly kind: "resource"; readonly resource: unknown } | { readonly kind: "static" } {
  if (produced && typeof produced === "object" && typeof Reflect.get(produced, "Type") === "string") {
    return { kind: "resource", resource: produced };
  }
  const upstream = Object.values(Output.upstreamAny(produced ?? {})) as readonly { readonly LogicalId?: string }[];
  const match = upstream.find((candidate) => candidate.LogicalId === id) ?? (upstream.length === 1 ? upstream[0] : undefined);
  if (match) return { kind: "resource", resource: match };
  // External reference resources (such as route53/hosted-zone-reference) resolve
  // to verified plain-value objects with no backing Alchemy resource.
  if (upstream.length === 0 && produced && typeof produced === "object" && !Array.isArray(produced)) {
    return { kind: "static" };
  }
  throw new Error(`TypeKro composition ${compositionId} references ${id}, whose outputs name no single Alchemy resource.`);
}

function stringLeaves(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringLeaves);
  return [];
}
