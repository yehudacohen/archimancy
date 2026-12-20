// typecast-file-boundary: Runtime deployment stubs return branded inert expressions/placeholders matching TypeKro contracts without importing typekro or @kubernetes/client-node.
import type { ApplicationDeploymentEmission } from './application-deployment-contract.js';

const CEL_EXPRESSION_BRAND = Symbol.for('TypeKro.CelExpression');
const KUBERNETES_REF_BRAND = Symbol.for('TypeKro.KubernetesRef');

function noDeploymentEmission(): never {
  throw new Error(
    'This declaration emits deployment resources, but no deployment emission is installed. '
      + 'Import the application from @archimancy/archimancy without the archimancy-runtime or archimancy-satellite export condition.',
  );
}

function expressionOf(value: unknown): string | undefined {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  if (Reflect.get(value, KUBERNETES_REF_BRAND) === true) {
    const resourceId = Reflect.get(value, 'resourceId');
    const fieldPath = Reflect.get(value, 'fieldPath');
    if (resourceId === '__schema__' && typeof fieldPath === 'string') return `schema.${fieldPath}`;
    if (typeof resourceId === 'string' && typeof fieldPath === 'string') return `${resourceId}.${fieldPath}`;
  }
  if (Reflect.get(value, CEL_EXPRESSION_BRAND) === true) {
    const expression = Reflect.get(value, 'expression');
    if (typeof expression === 'string') return expression;
  }
  return undefined;
}

function createInertCelExpression<T = unknown>(expression: string): T {
  const rendered = `\${${expression}}`;
  const target: Record<PropertyKey, unknown> = {
    [CEL_EXPRESSION_BRAND]: true,
    expression,
  };
  Object.defineProperties(target, {
    toString: { value: () => rendered, enumerable: false },
    toJSON: { value: () => rendered, enumerable: false },
    [Symbol.toPrimitive]: { value: () => rendered, enumerable: false },
  });
  return Object.freeze(target) as unknown as T;
}

function createInertKubernetesRef(resourceId: string, fieldPath: string): unknown {
  const rendered = `\${${resourceId === '__schema__' ? `schema.${fieldPath}` : `${resourceId}.${fieldPath}`}}`;
  const target: Record<PropertyKey, unknown> = {
    [KUBERNETES_REF_BRAND]: true,
    resourceId,
    fieldPath,
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop === KUBERNETES_REF_BRAND || prop === 'resourceId' || prop === 'fieldPath') return obj[prop];
      if (prop === 'then') return undefined;
      if (prop === 'toString' || prop === 'toJSON' || prop === Symbol.toPrimitive) return () => rendered;
      if (typeof prop === 'symbol') return undefined;
      return createInertKubernetesRef(resourceId, `${fieldPath}.${prop}`);
    },
  });
}

function createInertResource(input: unknown): unknown {
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const metadata = record.metadata && typeof record.metadata === 'object'
    ? record.metadata as Record<string, unknown>
    : {};
  const id = typeof record.id === 'string' && record.id
    ? record.id
    : typeof metadata.name === 'string' && metadata.name
      ? metadata.name
      : 'inert-resource';
  const resource: Record<string, unknown> = {
    id,
    apiVersion: typeof record.apiVersion === 'string' ? record.apiVersion : 'v1',
    kind: typeof record.kind === 'string' ? record.kind : 'Resource',
    metadata: { name: id, ...metadata },
    spec: record.spec && typeof record.spec === 'object' ? record.spec : {},
    status: createInertKubernetesRef(id, 'status'),
  };
  Object.defineProperties(resource, {
    withIncludeWhen: { value: () => resource, enumerable: false },
    withReadyWhen: { value: () => resource, enumerable: false },
    withDependencies: { value: () => resource, enumerable: false },
    toJSON: { value: () => ({ id, metadata: resource.metadata }), enumerable: false },
  });
  return resource;
}

const inertFactory = ((input: unknown) => createInertResource(input)) as never;

/**
 * Inert CEL expression builders under the `archimancy-runtime` export condition.
 * Preserves declarative `application.select(...)` / `applicationValueDefault(...)`
 * evaluation during runtime module import without importing `typekro`.
 */
export const Cel: ApplicationDeploymentEmission['Cel'] = {
  expr: ((expression: string) => createInertCelExpression(expression)) as ApplicationDeploymentEmission['Cel']['expr'],
  default: ((value: unknown, fallback: unknown) => {
    if (value === null || value === undefined) return fallback;
    const expr = expressionOf(value);
    if (expr !== undefined) {
      const fallbackExpr = expressionOf(fallback) ?? JSON.stringify(fallback);
      return createInertCelExpression(`${expr} != null ? ${expr} : ${fallbackExpr}`);
    }
    return value;
  }) as ApplicationDeploymentEmission['Cel']['default'],
};

/**
 * Inert composition builder under `archimancy-runtime`: runs the composition
 * callback with an inert `spec` proxy so `applicationGraphFor(app.composition)`
 * remains available at runtime, while refusing actual deployment emission
 * (`toYaml`, `factory`, `deploy`) with `noDeploymentEmission()`.
 */
export const typeKro: ApplicationDeploymentEmission['composition'] = {
  kubernetesComposition: ((definition: unknown, compositionFn: (spec: unknown) => unknown) => {
    const spec = createInertKubernetesRef('__schema__', 'spec');
    compositionFn(spec);
    return {
      name: definition && typeof definition === 'object' ? Reflect.get(definition, 'name') : undefined,
      toYaml: () => noDeploymentEmission(),
      toResourceGraphDefinition: () => noDeploymentEmission(),
      factory: () => noDeploymentEmission(),
      deploy: () => noDeploymentEmission(),
    };
  }) as unknown as ApplicationDeploymentEmission['composition']['kubernetesComposition'],
};

export const externalRef: ApplicationDeploymentEmission['externalRef'] = inertFactory;
export const singleton: ApplicationDeploymentEmission['singleton'] = inertFactory;

type Kubernetes = ApplicationDeploymentEmission['kubernetes'];
export const clusterRole: Kubernetes['clusterRole'] = inertFactory;
export const clusterRoleBinding: Kubernetes['clusterRoleBinding'] = inertFactory;
export const configMap: Kubernetes['configMap'] = inertFactory;
export const cronJob: Kubernetes['cronJob'] = inertFactory;
export const deployment: Kubernetes['deployment'] = inertFactory;
export const ingress: Kubernetes['ingress'] = inertFactory;
export const job: Kubernetes['job'] = inertFactory;
export const networkPolicy: Kubernetes['networkPolicy'] = inertFactory;
export const role: Kubernetes['role'] = inertFactory;
export const roleBinding: Kubernetes['roleBinding'] = inertFactory;
export const secret: Kubernetes['secret'] = inertFactory;
export const service: Kubernetes['service'] = inertFactory;
export const serviceAccount: Kubernetes['serviceAccount'] = inertFactory;

export const cluster: ApplicationDeploymentEmission['cnpg']['cluster'] = inertFactory;
export const scheduledBackup: ApplicationDeploymentEmission['cnpg']['scheduledBackup'] = inertFactory;
export const valkey: ApplicationDeploymentEmission['valkey']['valkey'] = inertFactory;
export const certificate: ApplicationDeploymentEmission['certManager']['certificate'] = inertFactory;
export const httpRoute: ApplicationDeploymentEmission['gatewayApi']['httpRoute'] = inertFactory;

const clickhouse: ApplicationDeploymentEmission['clickhouse'] = {
  clickHouseInstallation: inertFactory,
  clickhouseHelmRepositoryBootstrap: inertFactory,
  clickhouseOperatorBootstrap: inertFactory,
  DEFAULT_CLICKHOUSE_REPO_NAME: 'altinity',
  DEFAULT_CLICKHOUSE_REPO_URL: 'https://helm.altinity.com',
};

/**
 * Under the `archimancy-runtime` export condition, declarative authoring
 * factories return inert placeholders with zero TypeKro/Kubernetes imports,
 * while actual cluster transport (`installationTransport`) and YAML/RGD
 * emission still fail closed.
 */
export function applicationDeploymentEmission(): ApplicationDeploymentEmission {
  return {
    Cel,
    externalRef,
    singleton,
    composition: typeKro,
    kubernetes: { clusterRole, clusterRoleBinding, configMap, cronJob, deployment, ingress, job, networkPolicy, role, roleBinding, secret, service, serviceAccount },
    cnpg: { cluster, scheduledBackup },
    valkey: { valkey },
    certManager: { certificate },
    gatewayApi: { httpRoute },
    clickhouse,
    async installationTransport() {
      return noDeploymentEmission();
    },
  };
}
