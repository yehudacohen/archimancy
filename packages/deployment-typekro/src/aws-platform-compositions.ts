// typecast-file-boundary: TypeKro's Helm and issuer factories type their
// values with upstream chart shapes; the plan's JSON spec is validated by the
// ArkType schemas below before it reaches them.
import { type } from 'arktype';
import { createResource } from 'typekro';
import type { AlchemyResourceDeclaration } from 'typekro/alchemy';
import { certificate, certManagerHelmRelease, certManagerHelmRepository, clusterIssuer } from 'typekro/cert-manager';
import { envoyGatewayHelmRelease, envoyProxyHelmRepository } from 'typekro/envoy-ai-gateway';
import type { PlanOptions } from 'typekro/experimental/planning';
import { externalDnsHelmRelease, externalDnsHelmRepository } from 'typekro/external-dns';
import { gateway, gatewayClass } from 'typekro/gateway-api';
import { helmReleaseConditionSummary } from 'typekro/helm';
import { customResource, namespace, storageClass } from 'typekro/kubernetes';
import { celMap, celString } from './admission-cel.js';
import { awsLoadBalancerControllerComposition } from './aws-platform-load-balancer-controller.js';
import { externalSecretsControllerComposition, fluxInstallComposition, karpenterPoolComposition, karpenterSpotPoolComposition, metricsServerComposition } from './aws-platform-controllers.js';
import { natsEventLogComposition } from './aws-platform-event-log.js';
import { cnpgPostgresComposition } from './aws-platform-postgres.js';
import { rivetControlPlaneComposition } from './aws-platform-rivet.js';
import { workflowEngineComposition, workflowEngineSetupComposition, workflowEngineTenantsComposition } from './aws-platform-workflow-engine.js';
import { renderPlatformComposition } from './aws-platform-render.js';
import { externalSecretsConfinementComposition, platformSecretStoresComposition } from './aws-platform-secret-stores.js';
import { applicationEksProductTypeKroCompositions } from './eks-product-compositions.js';
import { observedResourceReadinessEvaluator, syncAttemptedReadinessEvaluator } from './readiness.js';

/**
 * One in-cluster platform composition the AWS platform plan can name. The
 * Alchemy target renders it against the cluster's connection output; values
 * of other plan resources reach it only through {@link output}.
 */
export interface ApplicationTypeKroPlatformComposition {
  render(input: ApplicationTypeKroPlatformCompositionInput): Promise<readonly AlchemyResourceDeclaration[]>;
}

export interface ApplicationTypeKroPlatformCompositionInput {
  /** The plan resource id; the rendered instance is named from it. */
  readonly resourceId: string;
  /** The plan's JSON spec. `output://<id>/<name>` strings are references. */
  readonly spec: unknown;
  /**
   * Maps an `output://<id>/<name>` reference to a TypeKro artifact output
   * that resolves from that plan resource at apply time; other values pass.
   */
  readonly output: (value: string) => string;
  /** Strict planning options declaring every artifact the spec references. */
  readonly plan: PlanOptions;
}

const fluxNamespace = 'flux-system';
const toleration = type({ key: 'string', operator: "'Equal' | 'Exists'", 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" });
const controllerSpec = {
  namespace: 'string',
  serviceAccount: 'string',
  chartVersion: 'string',
  region: 'string',
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
} as const;

const CertManagerDns01Spec = type({
  ...controllerSpec,
  recursiveNameservers: 'string[] > 0',
  acme: { server: 'string', email: 'string' },
  issuers: type({ name: 'string', zoneName: 'string', hostedZoneId: 'string' }).array().atLeastLength(1),
});

const ExternalDnsRoute53Spec = type({
  ...controllerSpec,
  policy: "'sync' | 'upsert-only'",
  txtOwnerId: 'string',
  recordTypes: 'string[] > 0',
  sources: 'string[] > 0',
  zones: type({ name: 'string', hostedZoneId: 'string' }).array().atLeastLength(1),
});

const EnvoyGatewaySpec = type({
  namespace: 'string',
  version: 'string',
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
  gatewayClassName: 'string',
  routeNamespaceLabel: 'string',
  'accessLogs?': type({
    host: 'string',
    signal: 'string',
    'method?': "'GET' | 'POST'",
    'paths?': 'string[]',
    'pathPrefixes?': 'string[]',
  }).array(),
  routeHostnames: {
    productLabel: 'string',
    environmentLabel: 'string',
    environments: type({ name: 'string', zone: 'string', gateway: "'internal' | 'public'" }).array().atLeastLength(1),
    'allowPublicTlsRoute?': 'boolean',
    'publicCustomHostnames?': type({
      product: 'string',
      environment: 'string',
      hostnames: 'string[] > 0',
    }).array(),
  },
  gateways: type({
    name: "'internal' | 'public'",
    listener: { name: 'string', protocol: "'HTTP' | 'HTTPS'", port: 'number.integer > 0' },
    certificates: type({ environment: 'string', dnsName: 'string', issuer: 'string', secretName: 'string' }).array(),
    'tlsListener?': {
      name: 'string',
      port: 'number.integer > 0',
      certificates: type({ secretName: 'string', dnsNames: 'string[] > 0', issuer: 'string' }).array().atLeastLength(1),
    },
    'httpRedirect?': 'boolean',
    'envoyProxy?': {
      name: 'string',
      'serviceType?': "'ClusterIP' | 'LoadBalancer'",
      'replicas?': 'number.integer >= 1',
      'resources?': {
        'requests?': { 'cpu?': 'string', 'memory?': 'string' },
        'limits?': { 'cpu?': 'string', 'memory?': 'string' },
      },
      'enableProxyProtocol?': 'boolean',
      'proxyProtocolListeners?': 'string[]',
    },
    'clientIpDetection?': {
      xForwardedFor: {
        trustedCidrs: 'string[] > 0',
      },
    },
    'extAuth?': {
      http: {
        serviceName: 'string',
        'namespace?': 'string',
        port: 'number.integer > 0',
        'path?': 'string',
        'headersToBackend?': 'string[] > 0',
      },
      'headersToExtAuth?': 'string[] > 0',
      'failOpen?': 'boolean',
      'listeners?': 'string[] > 0',
    },
    'tlsPassthroughListeners?': type({
      name: 'string',
      port: 'number.integer > 0',
      'hostname?': 'string',
      'allowedNamespaces?': "'All' | 'Same' | 'Selector'",
    }).array(),
  }).array().atLeastLength(1),
  /** Optional Envoy proxy Deployment replica count. Defaults to 2. */
  'replicas?': 'number.integer >= 1',
  /** Optional Envoy proxy container resource requests and limits. */
  'resources?': {
    'requests?': { 'cpu?': 'string', 'memory?': 'string' },
    'limits?': { 'cpu?': 'string', 'memory?': 'string' },
  },
  /**
   * Keeps issued certificates in the retained tier: each one is saved to its
   * retained Secrets Manager secret, keyed by environment, and restored from it
   * before its Certificate exists, so a recreate does not issue it again.
   */
  'certificateRetention?': {
    region: 'string',
    storeName: 'string',
    roleArn: 'string',
    remoteKeys: 'Record<string, string>',
  },
});

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

function renderDirect(
  input: ApplicationTypeKroPlatformCompositionInput,
  name: string,
  kind: string,
  targetNamespace: string,
  build: () => Parameters<typeof helmReleaseConditionSummary>[0],
): Promise<readonly AlchemyResourceDeclaration[]> {
  return renderPlatformComposition(input, name, kind, targetNamespace, () => helmReleaseConditionSummary(build()));
}

/**
 * cert-manager from its chart, with one ACME DNS-01 ClusterIssuer per zone.
 * Every component runs on the stable nodes. The issuers use the controller's ambient Pod Identity credentials, and the
 * DNS-01 self-check asks only the given public resolvers.
 */
export const certManagerDns01Composition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(CertManagerDns01Spec, input.spec, input.resourceId);
    const placement = { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector };
    return renderDirect(input, 'archimancy-platform-cert-manager', 'PlatformCertManager', spec.namespace, () => {
      const controllerNamespace = namespace({ id: 'certManagerNamespace', metadata: { name: spec.namespace } });
      const repository = certManagerHelmRepository({ id: 'certManagerHelmRepository', name: 'jetstack', namespace: fluxNamespace });
      const release = certManagerHelmRelease({
        id: 'certManagerHelmRelease',
        name: 'cert-manager',
        namespace: spec.namespace,
        repositoryName: 'jetstack',
        version: spec.chartVersion,
        values: {
          crds: { enabled: true },
          serviceAccount: { create: true, name: spec.serviceAccount },
          ...placement,
          webhook: placement,
          cainjector: placement,
          startupapicheck: placement,
          extraArgs: [
            '--dns01-recursive-nameservers-only',
            `--dns01-recursive-nameservers=${spec.recursiveNameservers.join(',')}`,
          ],
        } as never,
      });
      release.dependsOn(controllerNamespace);
      release.dependsOn(repository);
      for (const [index, issuer] of spec.issuers.entries()) {
        clusterIssuer({
          id: `clusterIssuer${index}`,
          name: issuer.name,
          spec: {
            acme: {
              server: spec.acme.server,
              email: spec.acme.email,
              privateKeySecretRef: { name: `${issuer.name}-account-key` },
              solvers: [{
                selector: { dnsZones: [issuer.zoneName] },
                dns01: { route53: { region: spec.region, hostedZoneID: input.output(issuer.hostedZoneId) } },
              }],
            },
          },
        }).dependsOn(release);
      }
      return release as never;
    });
  },
};

/**
 * external-dns from its chart on the stable nodes, limited by zone ID to the
 * given record zones, using the controller's ambient Pod Identity credentials.
 */
export const externalDnsRoute53Composition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(ExternalDnsRoute53Spec, input.spec, input.resourceId);
    return renderDirect(input, 'archimancy-platform-external-dns', 'PlatformExternalDns', spec.namespace, () => {
      const controllerNamespace = namespace({ id: 'externalDnsNamespace', metadata: { name: spec.namespace } });
      const repository = externalDnsHelmRepository({ id: 'externalDnsHelmRepository', name: 'external-dns', namespace: fluxNamespace });
      const release = externalDnsHelmRelease({
        id: 'externalDnsHelmRelease',
        name: 'external-dns',
        namespace: spec.namespace,
        repositoryName: 'external-dns',
        version: spec.chartVersion,
        values: {
          provider: { name: 'aws' },
          env: [{ name: 'AWS_DEFAULT_REGION', value: spec.region }],
          serviceAccount: { create: true, name: spec.serviceAccount },
          tolerations: spec.tolerations,
          nodeSelector: spec.nodeSelector,
          policy: spec.policy,
          registry: 'txt',
          txtOwnerId: spec.txtOwnerId,
          sources: spec.sources,
          managedRecordTypes: spec.recordTypes,
          domainFilters: spec.zones.map(({ name }) => name),
          // The chart has no zone ID value, and its extraArgs list must hold
          // unique items. A map entry with a list renders one
          // `--zone-id-filter=<id>` per zone; the IDs resolve at apply time.
          extraArgs: { 'zone-id-filter': spec.zones.map(({ hostedZoneId }) => input.output(hostedZoneId)) },
        } as never,
      });
      release.dependsOn(controllerNamespace);
      release.dependsOn(repository);
      return release as never;
    });
  },
};

/** A namespace-bound custom DNS hostname rule authorized on the shared `public` Gateway. */
export interface GatewayRouteHostnamePolicyPublicCustomHostname {
  /** Namespace product label value authorized to claim these hostnames. */
  readonly product: string;
  /** Namespace environment label value authorized to claim these hostnames. */
  readonly environment: string;
  /** Exact lowercase DNS hostnames (no wildcards) authorized for public `HTTPRoute` attachment. */
  readonly hostnames: readonly string[];
}

/** Inputs of {@link gatewayRouteHostnamePolicy}. */
export interface GatewayRouteHostnamePolicyInput {
  /** The namespace holding the shared Gateways. */
  readonly gatewayNamespace: string;
  /** Namespace label naming the Gateway that admits the namespace's routes. */
  readonly gatewayLabel: string;
  readonly productLabel: string;
  readonly environmentLabel: string;
  /** Optional namespace label admitting a product's declarative CDN hostname on its routes. */
  readonly cdnHostnameLabel?: string;
  /** Each environment's DNS zone and the Gateway that serves it. */
  readonly environments: readonly { readonly name: string; readonly zone: string; readonly gateway: string }[];
  /**
   * When `true`, allows `TLSRoute` resources in namespaces labeled for another
   * Gateway (such as split-horizon namespaces labeled `internal`) to attach to
   * the `public` Gateway while preserving hostname confinement.
   */
  readonly allowPublicTlsRoute?: boolean;
  /**
   * Optional tenant-bound custom DNS hostnames authorized for `HTTPRoute`
   * attachment on the `public` Gateway (and `TLSRoute` attachment when
   * `allowPublicTlsRoute` is `true`), including from split-horizon namespaces.
   * Each hostname may be bound to at most one `(product, environment)` pair.
   */
  readonly publicCustomHostnames?: readonly GatewayRouteHostnamePolicyPublicCustomHostname[];
}

/**
 * A ValidatingAdmissionPolicy and its binding that confine routes on the
 * shared Gateways. In every namespace a Gateway admits (it carries the
 * Gateway label), each HTTPRoute, GRPCRoute and TLSRoute must list
 * hostnames, all equal to `<product>.<environment zone>` from the namespace's
 * own labels, and may attach only to the Gateway serving that environment.
 * Opt-in `allowPublicTlsRoute` admits `TLSRoute` attachment to the `public`
 * Gateway, and opt-in `publicCustomHostnames` admits explicitly bound custom
 * domains on `public` `HTTPRoute` resources (and `public` `TLSRoute` resources
 * when `allowPublicTlsRoute` is `true`) without weakening private Gateway
 * isolation. A namespace without product and known environment labels, or
 * labelled for another environment's Gateway, can create no route at all. The
 * API server evaluates it, so no webhook runs; a CEL error denies
 * (failurePolicy Fail).
 */
export function gatewayRouteHostnamePolicy(input: GatewayRouteHostnamePolicyInput): {
  readonly policy: { readonly apiVersion: string; readonly kind: string; readonly metadata: { readonly name: string }; readonly spec: Record<string, unknown> };
  readonly binding: { readonly apiVersion: string; readonly kind: string; readonly metadata: { readonly name: string }; readonly spec: Record<string, unknown> };
} {
  if (input.environments.length === 0) throw new Error('Route hostname policy needs at least one environment.');
  const knownEnvironments = new Set(input.environments.map(({ name: environment }) => environment));
  const dnsHostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
  const publicHostMapEntries: [string, string][] = [];
  const seenPublicHostOwners = new Map<string, string>();
  for (const rule of input.publicCustomHostnames ?? []) {
    if (!knownEnvironments.has(rule.environment)) {
      throw new Error(`Route hostname policy publicCustomHostnames environment "${rule.environment}" is not declared in environments.`);
    }
    const owner = `${rule.product}/${rule.environment}`;
    celString(rule.product);
    celString(rule.environment);
    celString(owner);
    if (rule.hostnames.length === 0) {
      throw new Error(`Route hostname policy publicCustomHostnames rule for "${owner}" must list at least one hostname.`);
    }
    for (const hostname of rule.hostnames) {
      if (!dnsHostnamePattern.test(hostname)) {
        throw new Error(`Route hostname policy publicCustomHostnames hostname "${hostname}" must be a valid non-wildcard lowercase DNS hostname.`);
      }
      const existingOwner = seenPublicHostOwners.get(hostname);
      if (existingOwner !== undefined) {
        throw new Error(`Route hostname policy publicCustomHostnames hostname "${hostname}" is already bound to "${existingOwner}" (cannot also bind to "${owner}").`);
      }
      seenPublicHostOwners.set(hostname, owner);
      publicHostMapEntries.push([hostname, owner]);
    }
  }
  const hasPublicCustom = publicHostMapEntries.length > 0;
  const allowPublicTls = input.allowPublicTlsRoute === true;
  const labels = 'namespaceObject.metadata.labels';
  const label = (name: string) => `${labels}[${celString(name)}]`;
  const cdnHostnameLabel = input.cdnHostnameLabel ?? 'archimancy.com/cdn-hostname';
  const name = 'archimancy-gateway-route-hostnames';
  const publicParentMatch = (kind: string) =>
    `(has(object.kind) ? object.kind == ${celString(kind)} : false) && (has(object.spec.parentRefs) ? size(object.spec.parentRefs) > 0 && object.spec.parentRefs.all(p, has(p.namespace) ? p.group == 'gateway.networking.k8s.io' && p.kind == 'Gateway' && p.namespace == ${celString(input.gatewayNamespace)} && p.name == 'public' : false) : false)`;
  const publicCustomKindExpr = allowPublicTls
    ? '(variables.isPublicHttpRoute || variables.isPublicTlsRoute)'
    : 'variables.isPublicHttpRoute';
  const hostnamesExpression = hasPublicCustom
    ? `has(object.spec.hostnames) ? size(object.spec.hostnames) > 0 && object.spec.hostnames.all(h, h == variables.hostname || (variables.cdnHostname != '' && h == variables.cdnHostname) || (${publicCustomKindExpr} && (h in variables.publicHostnames ? variables.publicHostnames[h] == variables.tenantKey : false))) : false`
    : "has(object.spec.hostnames) ? size(object.spec.hostnames) > 0 && object.spec.hostnames.all(h, h == variables.hostname || (variables.cdnHostname != '' && h == variables.cdnHostname)) : false";
  const parentRefsBase = `has(object.spec.parentRefs) ? object.spec.parentRefs.all(p, has(p.namespace) ? p.group == 'gateway.networking.k8s.io' && p.kind == 'Gateway' && p.namespace == ${celString(input.gatewayNamespace)} && p.name == variables.gateway : false) : true`;
  const parentRefsExpression = allowPublicTls && hasPublicCustom
    ? `variables.isPublicTlsRoute || variables.allPublicCustomHosts || (${parentRefsBase})`
    : allowPublicTls
      ? `variables.isPublicTlsRoute || (${parentRefsBase})`
      : hasPublicCustom
        ? `variables.allPublicCustomHosts || (${parentRefsBase})`
        : parentRefsBase;
  return {
    policy: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingAdmissionPolicy',
      metadata: { name },
      spec: {
        failurePolicy: 'Fail',
        matchConstraints: {
          namespaceSelector: { matchExpressions: [{ key: input.gatewayLabel, operator: 'Exists' }] },
          resourceRules: [{
            apiGroups: ['gateway.networking.k8s.io'],
            apiVersions: ['*'],
            operations: ['CREATE', 'UPDATE'],
            resources: ['httproutes', 'grpcroutes', 'tlsroutes'],
          }],
        },
        variables: [
          { name: 'zones', expression: celMap(input.environments.map(({ name: environment, zone }) => [environment, zone] as const)) },
          { name: 'gateways', expression: celMap(input.environments.map(({ name: environment, gateway }) => [environment, gateway] as const)) },
          {
            name: 'known',
            // Conditionals, not && and ||, so no branch reads a missing key.
            expression: `${celString(input.productLabel)} in ${labels} ? (${celString(input.environmentLabel)} in ${labels} ? ${label(input.environmentLabel)} in variables.zones : false) : false`,
          },
          { name: 'hostname', expression: `variables.known ? ${label(input.productLabel)} + '.' + variables.zones[${label(input.environmentLabel)}] : ''` },
          { name: 'cdnHostname', expression: `${celString(cdnHostnameLabel)} in ${labels} ? ${label(cdnHostnameLabel)} : ''` },
          { name: 'gateway', expression: `variables.known ? variables.gateways[${label(input.environmentLabel)}] : ''` },
          ...(allowPublicTls ? [{ name: 'isPublicTlsRoute', expression: publicParentMatch('TLSRoute') }] : []),
          ...(hasPublicCustom
            ? [
                { name: 'publicHostnames', expression: celMap(publicHostMapEntries) },
                { name: 'tenantKey', expression: `variables.known ? ${label(input.productLabel)} + '/' + ${label(input.environmentLabel)} : ''` },
                { name: 'isPublicHttpRoute', expression: publicParentMatch('HTTPRoute') },
                {
                  name: 'allPublicCustomHosts',
                  expression: `${publicCustomKindExpr} && (has(object.spec.hostnames) ? size(object.spec.hostnames) > 0 && object.spec.hostnames.all(h, h in variables.publicHostnames ? variables.publicHostnames[h] == variables.tenantKey : false) : false)`,
                },
              ]
            : []),
        ],
        validations: [
          {
            expression: 'variables.known',
            message: `A namespace admitted by a shared Gateway must carry ${input.productLabel} and a known ${input.environmentLabel} label.`,
            reason: 'Forbidden',
          },
          {
            expression: `${label(input.gatewayLabel)} == variables.gateway`,
            messageExpression: `'Namespace ' + namespaceObject.metadata.name + ' is labelled for the ' + ${label(input.gatewayLabel)} + ' Gateway, which does not serve its environment.'`,
            reason: 'Forbidden',
          },
          {
            expression: hostnamesExpression,
            messageExpression: `'Routes in namespace ' + namespaceObject.metadata.name + ' must list hostnames, and may claim only ' + variables.hostname + (variables.cdnHostname != '' ? ' or ' + variables.cdnHostname : '') + '.'`,
            reason: 'Forbidden',
          },
          {
            // The CRD defaults a parent reference's group and kind before admission.
            expression: parentRefsExpression,
            messageExpression: `'Routes in namespace ' + namespaceObject.metadata.name + ' may attach only to the ' + variables.gateway + ' Gateway in ${input.gatewayNamespace}.'`,
            reason: 'Forbidden',
          },
        ],
      },
    },
    binding: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingAdmissionPolicyBinding',
      metadata: { name },
      spec: { policyName: name, validationActions: ['Deny'] },
    },
  };
}

const envoyGatewayController = 'gateway.envoyproxy.io/gatewayclass-controller';
const envoyProxyName = 'platform-proxy';
const EnvoyProxyResourceSpec = type({ '[string]': 'unknown' });
const ExternalSecretsResourceSpec = type({ '[string]': 'unknown' });
const tlsKeys = ['tls.crt', 'tls.key'] as const;

/**
 * Envoy Gateway from its chart, installed in the gateway namespace so its
 * Envoy proxies run there too, and the platform's Gateways. One EnvoyProxy,
 * referenced by the GatewayClass, gives every proxy a ClusterIP service on the
 * stable nodes, so no load balancer is created. Each Gateway admits routes
 * only from namespaces labelled with its name. An HTTPS listener terminates
 * TLS with one wildcard certificate per environment, issued by that
 * environment's DNS-01 issuer.
 */
export const envoyGatewayComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(EnvoyGatewaySpec, input.spec, input.resourceId);
    const placement = { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector };
    for (const entry of spec.gateways) {
      if ((entry.listener.protocol === 'HTTPS') !== (entry.certificates.length > 0)) {
        throw new Error(`Platform composition ${input.resourceId} gateway ${entry.name} needs certificates exactly when its listener is HTTPS.`);
      }
      if (entry.httpRedirect === true && (!entry.tlsListener || entry.listener.protocol !== 'HTTP')) {
        throw new Error(`Platform composition ${input.resourceId} gateway ${entry.name} httpRedirect requires an HTTP listener and a tlsListener.`);
      }
      if (entry.name === 'internal' && entry.envoyProxy?.serviceType === 'LoadBalancer') {
        throw new Error(`Platform composition ${input.resourceId} gateway internal envoyProxy.serviceType cannot be "LoadBalancer".`);
      }
    }
    const buildEnvoyProxySpec = (override?: {
      serviceType?: 'ClusterIP' | 'LoadBalancer';
      replicas?: number;
      resources?: { requests?: { cpu?: string; memory?: string }; limits?: { cpu?: string; memory?: string } };
    }) => {
      const resources = override?.resources ?? spec.resources;
      return {
        ...(spec.accessLogs?.length ? { telemetry: { accessLog: { settings: spec.accessLogs.map((entry) => {
          const { host, signal, method, paths, pathPrefixes } = entry;
          const match = `request.host in ${JSON.stringify([host, `${host}:80`, `${host}:443`])}`;
          const pathMatches = [
            ...(paths?.length ? [`request.url_path in ${JSON.stringify(paths)}`] : []),
            ...(pathPrefixes ?? []).map((prefix) => `request.url_path.startsWith(${JSON.stringify(prefix)})`),
          ];
          return {
            type: 'Route',
            matches: [`(${match})${method ? ` && request.method == ${JSON.stringify(method)}` : ''}${pathMatches.length ? ` && (${pathMatches.join(' || ')})` : ''}`],
            format: { type: 'JSON', json: { event: 'archimancy.gateway.access', host, signal, status: '%RESPONSE_CODE%', durationMs: '%DURATION%' } },
            sinks: [{ type: 'File', file: { path: '/dev/stdout' } }],
          };
        }) } } } : {}),
        provider: {
          type: 'Kubernetes',
          kubernetes: {
            envoyService: { type: override?.serviceType ?? 'ClusterIP' },
            envoyDeployment: {
              replicas: override?.replicas ?? spec.replicas ?? 2,
              pod: placement,
              ...(resources ? { container: { resources } } : {}),
            },
          },
        },
      };
    };
    return renderDirect(input, 'archimancy-platform-envoy-gateway', 'PlatformEnvoyGateway', spec.namespace, () => {
      const gatewayNamespace = namespace({ id: 'gatewayNamespace', metadata: { name: spec.namespace } });
      const repository = envoyProxyHelmRepository({ id: 'envoyGatewayHelmRepository', name: 'envoyproxy-helm', namespace: fluxNamespace });
      const release = envoyGatewayHelmRelease({
        id: 'envoyGatewayHelmRelease',
        name: 'envoy-gateway',
        namespace: spec.namespace,
        version: spec.version,
        repositoryName: 'envoyproxy-helm',
        repositoryNamespace: fluxNamespace,
        // The certgen Job creates the control plane's certificates before the
        // controller starts, so it runs on the stable nodes too.
        values: { deployment: { pod: placement }, certgen: { job: placement } } as never,
      });
      release.dependsOn(gatewayNamespace);
      release.dependsOn(repository);
      const proxy = customResource({ apiVersion: 'gateway.envoyproxy.io/v1alpha1', kind: 'EnvoyProxy', spec: EnvoyProxyResourceSpec }, {
        id: 'envoyProxy',
        metadata: { name: envoyProxyName, namespace: spec.namespace },
        spec: buildEnvoyProxySpec(),
      });
      proxy.dependsOn(release);
      const gatewayClassResource = gatewayClass({
        id: 'gatewayClass',
        name: spec.gatewayClassName,
        spec: {
          controllerName: envoyGatewayController,
          parametersRef: { group: 'gateway.envoyproxy.io', kind: 'EnvoyProxy', name: envoyProxyName, namespace: spec.namespace },
        },
      } as never);
      gatewayClassResource.dependsOn(proxy);
      // Routes are confined before any Gateway exists to admit them.
      const confinement = gatewayRouteHostnamePolicy({
        gatewayNamespace: spec.namespace,
        gatewayLabel: spec.routeNamespaceLabel,
        productLabel: spec.routeHostnames.productLabel,
        environmentLabel: spec.routeHostnames.environmentLabel,
        environments: spec.routeHostnames.environments,
        ...(spec.routeHostnames.allowPublicTlsRoute !== undefined ? { allowPublicTlsRoute: spec.routeHostnames.allowPublicTlsRoute } : {}),
        ...(spec.routeHostnames.publicCustomHostnames !== undefined ? { publicCustomHostnames: spec.routeHostnames.publicCustomHostnames } : {}),
      });
      // TypeKro has a factory only for the mutating policy kind; these have no status to wait on.
      const policy = createResource({ ...confinement.policy, id: 'routeHostnamePolicy' } as never, { scope: 'cluster' })
        .withReadinessEvaluator(observedResourceReadinessEvaluator());
      const binding = createResource({ ...confinement.binding, id: 'routeHostnamePolicyBinding' } as never, { scope: 'cluster' })
        .withReadinessEvaluator(observedResourceReadinessEvaluator());
      binding.dependsOn(policy);
      const retention = spec.certificateRetention;
      const retainedStore = retention && customResource({ apiVersion: 'external-secrets.io/v1', kind: 'SecretStore', spec: ExternalSecretsResourceSpec }, {
        id: 'retainedCertificateStore',
        metadata: { name: retention.storeName, namespace: spec.namespace },
        spec: { provider: { aws: { service: 'SecretsManager', region: retention.region, role: input.output(retention.roleArn) } } },
      });
      retainedStore?.dependsOn(gatewayNamespace);
      for (const entry of spec.gateways) {
        // A Gateway waits for its certificates: a dependency is a readiness
        // gate, so the deploy finishes only once each HTTPS listener has its
        // issued certificate, and an issuance failure stops it by name.
        const certificates = entry.certificates.map((wildcard) => {
          const suffix = wildcard.environment.replace(/[^a-z0-9]/gu, '');
          const remoteKey = retention?.remoteKeys[wildcard.environment];
          if (retention && !remoteKey) throw new Error(`Platform composition ${input.resourceId} keeps certificates but names no retained secret for ${wildcard.environment}.`);
          // Restore first: once the saved certificate is in the Secret,
          // cert-manager finds it valid for the Certificate and issues nothing.
          // The Secret carries the issuer annotations cert-manager compares. It
          // is created once and then left to cert-manager, which renews it. A
          // first apply has nothing saved yet: the restore reports that, and
          // cert-manager issues as usual.
          const restore = retainedStore && remoteKey
            ? customResource({ apiVersion: 'external-secrets.io/v1', kind: 'ExternalSecret', spec: ExternalSecretsResourceSpec }, {
                id: `wildcardRestore${suffix}`,
                metadata: { name: `${wildcard.secretName}-restore`, namespace: spec.namespace },
                spec: {
                  refreshPolicy: 'CreatedOnce',
                  refreshInterval: '1m',
                  secretStoreRef: { kind: 'SecretStore', name: retention.storeName },
                  target: {
                    name: wildcard.secretName,
                    creationPolicy: 'Orphan',
                    deletionPolicy: 'Retain',
                    template: {
                      type: 'kubernetes.io/tls',
                      metadata: {
                        annotations: {
                          'cert-manager.io/certificate-name': wildcard.secretName,
                          'cert-manager.io/issuer-name': wildcard.issuer,
                          'cert-manager.io/issuer-kind': 'ClusterIssuer',
                          'cert-manager.io/issuer-group': 'cert-manager.io',
                          'cert-manager.io/alt-names': wildcard.dnsName,
                        },
                      },
                    },
                  },
                  data: tlsKeys.map((key) => ({ secretKey: key, remoteRef: { key: remoteKey, property: key } })),
                },
              }).withReadinessEvaluator(syncAttemptedReadinessEvaluator())
            : undefined;
          restore?.dependsOn(retainedStore as never);
          const issued = certificate({
            id: `wildcardCertificate${wildcard.environment.replace(/[^a-z0-9]/gu, '')}`,
            name: wildcard.secretName,
            namespace: spec.namespace,
            spec: {
              secretName: wildcard.secretName,
              issuerRef: { name: wildcard.issuer, kind: 'ClusterIssuer' },
              dnsNames: [wildcard.dnsName],
            },
          });
          issued.dependsOn(gatewayNamespace);
          if (restore) issued.dependsOn(restore);
          if (retainedStore && remoteKey) {
            // Save every issued certificate, renewals included. The saved
            // secret outlives the cluster: deleting this object keeps it.
            customResource({ apiVersion: 'external-secrets.io/v1alpha1', kind: 'PushSecret', spec: ExternalSecretsResourceSpec }, {
              id: `wildcardSave${suffix}`,
              metadata: { name: `${wildcard.secretName}-save`, namespace: spec.namespace },
              spec: {
                refreshInterval: '1h',
                updatePolicy: 'Replace',
                deletionPolicy: 'None',
                secretStoreRefs: [{ kind: 'SecretStore', name: retention.storeName }],
                selector: { secret: { name: wildcard.secretName } },
                data: tlsKeys.map((key) => ({ match: { secretKey: key, remoteRef: { remoteKey, property: key } } })),
              },
            }).withReadinessEvaluator(observedResourceReadinessEvaluator()).dependsOn(issued);
          }
          return issued;
        });
        const tlsListenerCertificates = (entry.tlsListener?.certificates ?? []).map((tlsCert, index) => {
          const issued = certificate({
            id: `${entry.name}TlsCertificate${index}`,
            name: tlsCert.secretName,
            namespace: spec.namespace,
            spec: {
              secretName: tlsCert.secretName,
              issuerRef: { name: tlsCert.issuer, kind: 'ClusterIssuer' },
              dnsNames: [...tlsCert.dnsNames],
            },
          });
          issued.dependsOn(gatewayNamespace);
          return issued;
        });
        const dedicatedProxy = entry.envoyProxy
          ? customResource({ apiVersion: 'gateway.envoyproxy.io/v1alpha1', kind: 'EnvoyProxy', spec: EnvoyProxyResourceSpec }, {
              id: `${entry.name}EnvoyProxy`,
              metadata: { name: entry.envoyProxy.name, namespace: spec.namespace },
              spec: buildEnvoyProxySpec(entry.envoyProxy),
            })
          : undefined;
        dedicatedProxy?.dependsOn(release);
        const allowSplitHorizonPublicHttp = entry.name === 'public'
          && (spec.routeHostnames.publicCustomHostnames?.length ?? 0) > 0;
        const httpAllowedNamespaces = entry.httpRedirect === true
          ? { from: 'Same' }
          : allowSplitHorizonPublicHttp
            ? { from: 'Selector', selector: { matchExpressions: [{ key: spec.routeNamespaceLabel, operator: 'In', values: ['public', 'internal'] }] } }
            : { from: 'Selector', selector: { matchLabels: { [spec.routeNamespaceLabel]: entry.name } } };
        const httpsAllowedNamespaces = allowSplitHorizonPublicHttp
          ? { from: 'Selector', selector: { matchExpressions: [{ key: spec.routeNamespaceLabel, operator: 'In', values: ['public', 'internal'] }] } }
          : { from: 'Selector', selector: { matchLabels: { [spec.routeNamespaceLabel]: entry.name } } };
        const shared = gateway({
          id: `${entry.name}Gateway`,
          name: entry.name,
          namespace: spec.namespace,
          spec: {
            gatewayClassName: spec.gatewayClassName,
            ...(entry.envoyProxy
              ? { infrastructure: { parametersRef: { group: 'gateway.envoyproxy.io', kind: 'EnvoyProxy', name: entry.envoyProxy.name } } }
              : {}),
            listeners: [
              {
                name: entry.listener.name,
                protocol: entry.listener.protocol,
                port: entry.listener.port,
                ...(entry.certificates.length > 0
                  ? { tls: { mode: 'Terminate', certificateRefs: entry.certificates.map(({ secretName }) => ({ kind: 'Secret', name: secretName })) } }
                  : {}),
                allowedRoutes: {
                  namespaces: httpAllowedNamespaces,
                },
              },
              ...(entry.tlsListener
                ? [{
                    name: entry.tlsListener.name,
                    protocol: 'HTTPS',
                    port: entry.tlsListener.port,
                    tls: { mode: 'Terminate', certificateRefs: entry.tlsListener.certificates.map(({ secretName }) => ({ kind: 'Secret', name: secretName })) },
                    allowedRoutes: {
                      namespaces: httpsAllowedNamespaces,
                    },
                  }]
                : []),
              ...(entry.tlsPassthroughListeners ?? []).map((tlsListener) => ({
                name: tlsListener.name,
                protocol: 'TLS',
                port: tlsListener.port,
                ...(tlsListener.hostname ? { hostname: tlsListener.hostname } : {}),
                tls: { mode: 'Passthrough' },
                allowedRoutes: {
                  kinds: [{ group: 'gateway.networking.k8s.io', kind: 'TLSRoute' }],
                  namespaces: tlsListener.allowedNamespaces === 'All'
                    ? { from: 'All' }
                    : tlsListener.allowedNamespaces === 'Same'
                      ? { from: 'Same' }
                      : { from: 'Selector', selector: { matchLabels: { [spec.routeNamespaceLabel]: entry.name } } },
                },
              })),
            ],
          },
        } as never);
        shared.dependsOn(gatewayClassResource);
        shared.dependsOn(binding);
        if (dedicatedProxy) shared.dependsOn(dedicatedProxy);
        for (const issued of certificates) shared.dependsOn(issued);
        for (const issued of tlsListenerCertificates) shared.dependsOn(issued);
        if (entry.httpRedirect === true && entry.tlsListener) {
          customResource({ apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', spec: EnvoyProxyResourceSpec }, {
            id: `${entry.name}HttpRedirect`,
            metadata: { name: `${entry.name}-http-redirect`, namespace: spec.namespace },
            spec: {
              parentRefs: [{ group: 'gateway.networking.k8s.io', kind: 'Gateway', name: entry.name, sectionName: entry.listener.name }],
              rules: [{
                filters: [{
                  type: 'RequestRedirect',
                  requestRedirect: { scheme: 'https', statusCode: 301 },
                }],
              }],
            },
          }).dependsOn(shared);
        }
        if (entry.envoyProxy?.enableProxyProtocol === true || entry.clientIpDetection) {
          const httpListeners = [
            entry.listener.name,
            ...(entry.tlsListener ? [entry.tlsListener.name] : []),
          ];
          const targetRefs = entry.envoyProxy?.proxyProtocolListeners?.length
            ? entry.envoyProxy.proxyProtocolListeners.map((sectionName) => ({
                group: 'gateway.networking.k8s.io',
                kind: 'Gateway',
                name: entry.name,
                sectionName,
              }))
            : entry.clientIpDetection
            ? httpListeners.map((sectionName) => ({
                group: 'gateway.networking.k8s.io',
                kind: 'Gateway',
                name: entry.name,
                sectionName,
              }))
            : [{ group: 'gateway.networking.k8s.io', kind: 'Gateway', name: entry.name }];
          customResource({ apiVersion: 'gateway.envoyproxy.io/v1alpha1', kind: 'ClientTrafficPolicy', spec: EnvoyProxyResourceSpec }, {
            id: `${entry.name}ProxyProtocol`,
            metadata: { name: `${entry.name}-proxy-protocol`, namespace: spec.namespace },
            spec: {
              targetRefs,
              ...(entry.envoyProxy?.enableProxyProtocol === true ? { proxyProtocol: { optional: false } } : {}),
              ...(entry.clientIpDetection
                ? {
                    clientIPDetection: {
                      xForwardedFor: {
                        trustedCIDRs: [...entry.clientIpDetection.xForwardedFor.trustedCidrs],
                      },
                    },
                  }
                : {}),
            },
          }).dependsOn(shared);
        }
        if (entry.extAuth) {
          const extAuth = entry.extAuth;
          const targetRefs = extAuth.listeners?.length
            ? extAuth.listeners.map((sectionName) => ({
                group: 'gateway.networking.k8s.io',
                kind: 'Gateway',
                name: entry.name,
                sectionName,
              }))
            : [{ group: 'gateway.networking.k8s.io', kind: 'Gateway', name: entry.name }];
          const backendNamespace = extAuth.http.namespace;
          const crossNamespace = Boolean(backendNamespace && backendNamespace !== spec.namespace);
          if (crossNamespace && backendNamespace) {
            customResource({ apiVersion: 'gateway.networking.k8s.io/v1beta1', kind: 'ReferenceGrant', spec: EnvoyProxyResourceSpec }, {
              id: `${entry.name}ExtAuthReferenceGrant`,
              metadata: { name: `${entry.name}-ext-auth`, namespace: backendNamespace },
              spec: {
                from: [{
                  group: 'gateway.envoyproxy.io',
                  kind: 'SecurityPolicy',
                  namespace: spec.namespace,
                }],
                to: [{
                  group: '',
                  kind: 'Service',
                  name: extAuth.http.serviceName,
                }],
              },
            }).dependsOn(release);
          }
          customResource({ apiVersion: 'gateway.envoyproxy.io/v1alpha1', kind: 'SecurityPolicy', spec: EnvoyProxyResourceSpec }, {
            id: `${entry.name}ExtAuth`,
            metadata: { name: `${entry.name}-ext-auth`, namespace: spec.namespace },
            spec: {
              targetRefs,
              extAuth: {
                failOpen: extAuth.failOpen === true,
                ...(extAuth.headersToExtAuth?.length ? { headersToExtAuth: [...extAuth.headersToExtAuth] } : {}),
                http: {
                  backendRefs: [{
                    name: extAuth.http.serviceName,
                    ...(crossNamespace && backendNamespace ? { namespace: backendNamespace } : {}),
                    port: extAuth.http.port,
                  }],
                  ...(extAuth.http.path !== undefined ? { path: extAuth.http.path } : {}),
                  ...(extAuth.http.headersToBackend?.length ? { headersToBackend: [...extAuth.http.headersToBackend] } : {}),
                },
              },
            },
          }).dependsOn(shared);
        }
      }
      return release as never;
    });
  },
};

const DefaultStorageClassSpec = type({ name: 'string' });

/**
 * The cluster's default StorageClass: encrypted gp3 EBS volumes through the
 * EBS CSI driver add-on, created where the pod lands. EKS itself creates only
 * the in-tree gp2 class and marks no class default, so a claim that names no
 * class would never bind.
 */
export const defaultStorageClassComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(DefaultStorageClassSpec, input.spec, input.resourceId);
    return renderPlatformComposition(input, 'archimancy-platform-storage-class', 'PlatformStorageClass', 'default', () => {
      storageClass({
        id: 'defaultStorageClass',
        metadata: { name: spec.name, annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } },
        provisioner: 'ebs.csi.aws.com',
        parameters: { type: 'gp3', encrypted: 'true' },
        reclaimPolicy: 'Delete',
        volumeBindingMode: 'WaitForFirstConsumer',
        allowVolumeExpansion: true,
      });
      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};

/** The compositions every AWS platform and product target can apply. */
export const applicationTypeKroPlatformCompositions: Readonly<Record<string, ApplicationTypeKroPlatformComposition>> = {
  'flux-install': fluxInstallComposition(),
  'karpenter-spot-pool': karpenterSpotPoolComposition,
  'karpenter-pool': karpenterPoolComposition,
  'metrics-server': metricsServerComposition,
  'external-secrets': externalSecretsControllerComposition,
  'cert-manager-dns01': certManagerDns01Composition,
  'external-dns-route53': externalDnsRoute53Composition,
  'envoy-gateway': envoyGatewayComposition,
  'aws-load-balancer-controller': awsLoadBalancerControllerComposition,
  'cnpg-postgres': cnpgPostgresComposition,
  'nats-event-log': natsEventLogComposition,
  'rivet-control-plane': rivetControlPlaneComposition,
  'workflow-engine-setup': workflowEngineSetupComposition,
  'hatchet-workflow-engine': workflowEngineComposition,
  'workflow-engine-product-tenants': workflowEngineTenantsComposition,
  'default-storage-class': defaultStorageClassComposition,
  'external-secrets-confinement': externalSecretsConfinementComposition,
  'platform-secret-stores': platformSecretStoresComposition,
  ...applicationEksProductTypeKroCompositions,
};
