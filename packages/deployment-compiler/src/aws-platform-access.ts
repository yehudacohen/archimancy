import { applicationAwsPlatformConventions, type ApplicationAwsPlatformSpec, compileApplicationAwsPlatformPlan } from './aws-platform-plan.js';

/** Default local port for {@link applicationAwsPlatformInternalAccess}. */
export const applicationAwsPlatformDefaultAccessPort = 8443;

export interface ApplicationAwsPlatformInternalAccessOptions {
  /** A split-horizon environment; defaults to `staging` when declared, else the first split-horizon one. */
  readonly environment?: string;
  /** The local port the internal Gateway's HTTPS listener is forwarded to. */
  readonly localPort?: number;
  /**
   * Products whose `<product>.<environment zone>` hostnames the hosts line
   * names. Defaults to the products with a tenant database in the environment.
   */
  readonly products?: readonly string[];
  /** Where the temporary kubeconfig is written. */
  readonly kubeconfig: string;
}

/**
 * How a person reaches a non-prod environment without a tunnel: a
 * `kubectl port-forward` through the cluster's IAM-authenticated API to the
 * internal Gateway's HTTPS listener, and one hosts-file line that points the
 * environment's product hostnames at the forwarded port. The wildcard
 * certificate is the real one, so the browser trusts it. The commands are
 * argument lists for the AWS CLI and kubectl; nothing here calls a cloud API
 * or edits the hosts file.
 */
export interface ApplicationAwsPlatformInternalAccess {
  readonly environment: string;
  readonly localPort: number;
  readonly hostnames: readonly string[];
  /** The line to add to the hosts file, once; the person adds it themselves. */
  readonly hostsLine: string;
  readonly urls: readonly string[];
  /** Writes a kubeconfig that authenticates with the platform's AWS profile. */
  readonly kubeconfigCommand: readonly string[];
  /** Prints the internal Gateway's Envoy Service name (Envoy Gateway names it with a hash). */
  readonly serviceLookupCommand: readonly string[];
  /** The port-forward, given the Service name the lookup printed. */
  readonly portForwardCommand: (service: string) => readonly string[];
}

export function applicationAwsPlatformInternalAccess(spec: ApplicationAwsPlatformSpec, options: ApplicationAwsPlatformInternalAccessOptions): ApplicationAwsPlatformInternalAccess {
  if (!spec.awsProfile) throw new Error('PLATFORM_AWS_PROFILE_MISSING: the platform spec sets no awsProfile, which the kubeconfig authenticates with.');
  const internal = spec.environments.filter(({ dns }) => dns === 'split-horizon').map(({ name }) => name);
  const environment = options.environment ?? (internal.includes('staging') ? 'staging' : internal[0]);
  if (!environment || !internal.includes(environment)) {
    throw new Error(`PLATFORM_ACCESS_NOT_INTERNAL: ${options.environment ?? 'no environment'} is not served by the internal Gateway (internal environments: ${internal.join(', ') || 'none'}).`);
  }
  const localPort = options.localPort ?? applicationAwsPlatformDefaultAccessPort;
  if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) throw new Error(`Local port ${localPort} must be an unprivileged port (1024-65535).`);
  const products = [...new Set(options.products
    ?? (spec.inCluster?.postgres?.databases ?? []).filter((database) => database.environment === environment).map(({ product }) => product))];
  if (products.length === 0) throw new Error(`PLATFORM_ACCESS_NO_PRODUCTS: name the products to reach in ${environment}; none has a database there.`);
  for (const product of products) {
    if (!/^[a-z][a-z0-9-]{0,62}$/u.test(product)) throw new Error(`Product ${product} must be a lowercase DNS label.`);
  }
  const zone = `${environment}.${spec.parentDomain.trim().toLowerCase().replace(/\.$/u, '')}`;
  const hostnames = products.map((product) => `${product}.${zone}`);
  const cluster = compileApplicationAwsPlatformPlan(spec).resources.find(({ id }) => id === 'cluster')?.physicalName;
  if (!cluster) throw new Error('The platform plan declares no cluster.');
  const namespace = applicationAwsPlatformConventions.gatewayNamespace;
  const kubectl = ['kubectl', '--kubeconfig', options.kubeconfig, '--namespace', namespace];
  return {
    environment,
    localPort,
    hostnames,
    hostsLine: `127.0.0.1 ${hostnames.join(' ')}`,
    urls: hostnames.map((hostname) => `https://${hostname}:${localPort}/`),
    kubeconfigCommand: ['aws', 'eks', 'update-kubeconfig', '--name', cluster, '--kubeconfig', options.kubeconfig, '--profile', spec.awsProfile, '--region', spec.region],
    serviceLookupCommand: [...kubectl, 'get', 'service',
      '--selector', `gateway.envoyproxy.io/owning-gateway-namespace=${namespace},gateway.envoyproxy.io/owning-gateway-name=internal`,
      '--output', 'jsonpath={.items[0].metadata.name}'],
    portForwardCommand: (service) => {
      if (!/^[a-z0-9]([a-z0-9-]{0,251}[a-z0-9])?$/u.test(service)) throw new Error(`PLATFORM_ACCESS_NO_GATEWAY: the internal Gateway has no Envoy Service (lookup printed ${JSON.stringify(service)}).`);
      return [...kubectl, 'port-forward', `service/${service}`, `${localPort}:443`];
    },
  };
}
