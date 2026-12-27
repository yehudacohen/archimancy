// typecast-file-boundary: provider configuration is inspected as normalized graph JSON before runtime projection.
import type { ApplicationGraph, JsonObject } from '@archimancy/core';
import { readApplicationEksProductMachineGrants } from '@archimancy/deployment-contract';
import { applicationGraphInterpolate, applicationGraphStringValue } from './application-installation-values.js';
import { selectedApplicationProfileAuthority } from './application-profile-authority.js';

/** Project the selected TypeKro Ory connection; installation ownership stays in its provider. */
export function applicationIdentityEnvironment(graph: ApplicationGraph): readonly { readonly name: string; readonly value: string }[] {
  const providers = graph.nodes.filter(node => node.kind === 'provider'
    && node.interface === 'IdentityProvider' && !node.config?.qualification);
  if (providers.length === 0) return [];
  if (providers.length !== 1) throw new Error('Identity runtime connection requires one unqualified IdentityProvider.');
  const provider = providers[0];
  if (provider?.kind !== 'provider') return [];
  const runtimeEnvironment = object(provider.config?.runtimeEnvironment);
  const kratosNames = ['ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'ARCHIMANCY_ORY_KRATOS_ISSUER'];
  const hydraNames = ['ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', 'ARCHIMANCY_ORY_HYDRA_ADMIN_URL'];
  const hasHydra = hydraNames.some(name => Object.hasOwn(runtimeEnvironment, name));
  if (hasHydra || kratosNames.some(name => Object.hasOwn(runtimeEnvironment, name))) {
    if (provider.config?.identityInfrastructure !== undefined) {
      throw new Error('Ory runtime connection cannot combine explicit environment endpoints with identity infrastructure.');
    }
    const endpoints = (hasHydra ? [...kratosNames, ...hydraNames] : kratosNames)
      .map(name => {
        const value = applicationGraphStringValue(runtimeEnvironment[name]);
        if (!value?.trim()) throw new Error(`Ory runtime connection requires an explicit ${name} from its selected typed configuration.`);
        const inCluster = name === 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL' || name.endsWith('_ADMIN_URL');
        validateOryRuntimeUrl(value, name, inCluster ? graph.metadata.namespace : undefined);
        return { name, value };
      });
    const flowFlagNames = ['ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', 'ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED'] as const;
    const flowFlags = flowFlagNames.flatMap((name) => {
      if (!Object.hasOwn(runtimeEnvironment, name)) return [];
      const value = applicationGraphStringValue(runtimeEnvironment[name]);
      if (value !== 'true' && value !== 'false') {
        throw new Error(`Ory runtime connection requires ${name} to be "true" or "false".`);
      }
      return [{ name, value }];
    });
    const grantName = 'ARCHIMANCY_ORY_MACHINE_GRANTS';
    if (!Object.hasOwn(runtimeEnvironment, grantName)) return [...endpoints, ...flowFlags];
    const grants = applicationGraphStringValue(runtimeEnvironment[grantName]);
    if (!hasHydra || !grants) throw new Error('PRODUCT_MACHINE_GRANTS_INVALID: machine grants require the selected Hydra connection.');
    readApplicationEksProductMachineGrants(grants);
    return [...endpoints, { name: grantName, value: grants }, ...flowFlags];
  }
  let infrastructure = object(provider.config?.identityInfrastructure);
  if (infrastructure.kind === 'application-provider-selection') {
    const profile = selectedApplicationProfileAuthority(graph);
    if (!profile) throw new Error('Ory runtime connection requires the selected application profile.');
    const cases = object(infrastructure.cases);
    infrastructure = object(Object.hasOwn(cases, profile) ? cases[profile] : infrastructure.default);
  }
  if (infrastructure.kind !== 'ory') return [];
  const spec = object(infrastructure.spec);
  const name = applicationGraphStringValue(spec.name);
  const namespace = applicationGraphStringValue(spec.namespace);
  if (!name?.trim() || !namespace?.trim()) throw new Error('Ory runtime connection requires typed installation name and namespace.');
  const kratos = object(spec.kratos);
  const sources = object(object(spec.dependencySources).kratos);
  const source = object(object(sources.publicBaseUrl).url);
  const issuer = applicationGraphStringValue(source.url ?? kratos.publicBaseUrl);
  if (!issuer?.trim()) throw new Error('Ory runtime connection requires an explicit Kratos issuer (spec.kratos.publicBaseUrl or its typed dependency source).');
  validateOryRuntimeUrl(issuer, 'issuer');
  return [
    { name: 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', value: applicationGraphInterpolate('http://', name, '-kratos-public.', namespace, '.svc:4433') },
    { name: 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', value: applicationGraphInterpolate('http://', name, '-kratos-admin.', namespace, '.svc:4434') },
    { name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: issuer },
  ];
}

function validateOryRuntimeUrl(value: string, label: string, namespace?: string): void {
  const standaloneExpression = /^\$\{[^{}]+\}$/u.test(value) && Boolean(value.slice(2, -1).trim());
  if (value.includes('${') && !standaloneExpression) {
    throw new Error(`Ory runtime ${label} cannot mix a literal URL with unresolved expressions.`);
  }
  if (!standaloneExpression) {
    let parsed: URL;
    try { parsed = new URL(value); }
    catch { throw new Error(`Ory runtime ${label} must be an absolute URL or a standalone TypeKro expression.`); }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    const [service, ...domain] = parsed.hostname.split('.');
    const clusterLocal = namespace && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(service ?? '')
      && [`${namespace}.svc`, `${namespace}.svc.cluster.local`].includes(domain.join('.'));
    if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (loopback || clusterLocal)))
      || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error(`Ory runtime ${label} requires HTTPS outside loopback or its selected Kubernetes service and cannot contain credentials, query or fragment.`);
    }
  }
}

function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}
