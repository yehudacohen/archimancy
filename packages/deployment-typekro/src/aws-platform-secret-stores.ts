// typecast-file-boundary: TypeKro's resource factories type their inputs with
// upstream shapes; the plan's JSON spec is validated by the ArkType schemas
// below before it reaches them.
import { type } from 'arktype';
import { createResource } from 'typekro';
import { customResource, namespace } from 'typekro/kubernetes';
import { celList, celMap, celString } from './admission-cel.js';
import type { ApplicationTypeKroPlatformComposition } from './aws-platform-compositions.js';
import { renderPlatformComposition } from './aws-platform-render.js';
import { observedResourceReadinessEvaluator } from './readiness.js';

/** Inputs of {@link secretStoreRolePolicy}. */
export interface SecretStoreRolePolicyInput {
  readonly accountId: string;
  /** Every product reader role is `<tenantRolePrefix><product>-<environment>`. */
  readonly tenantRolePrefix: string;
  readonly productLabel: string;
  readonly environmentLabel: string;
  /** The platform's environment names; any other environment label is refused. */
  readonly environments: readonly string[];
  /** Platform namespaces and the reader role each one's stores must assume. */
  readonly platformNamespaces: readonly { readonly namespace: string; readonly roleName: string }[];
}

const externalSecretsKinds = ['secretstores', 'clustersecretstores'] as const;
// Generators that can assume an AWS role or fall back to the controller's own
// credentials. Nothing on the platform uses them.
const awsGeneratorKinds = ['clustergenerators', 'ecrauthorizationtokens', 'stssessiontokens'] as const;

/**
 * A ValidatingAdmissionPolicy and its binding that confine External Secrets
 * to one AWS role per namespace. Every SecretStore must use the AWS Secrets
 * Manager provider and assume exactly its namespace's reader role, with no
 * `auth` and no additional roles, so the controller's own credentials, which
 * may only assume reader roles, are never used to read a secret. A product
 * namespace's role is `<tenantRolePrefix><product>-<environment>` from its
 * labels, which must also spell the namespace's own name; a platform
 * namespace's role is fixed by name. A namespace with neither gets no store.
 * ClusterSecretStore, ClusterGenerator and the AWS credential generators are
 * refused. The API server evaluates it, so no webhook runs; a CEL error
 * denies (failurePolicy Fail).
 */
export function secretStoreRolePolicy(input: SecretStoreRolePolicyInput): {
  readonly policy: { readonly apiVersion: string; readonly kind: string; readonly metadata: { readonly name: string }; readonly spec: Record<string, unknown> };
  readonly binding: { readonly apiVersion: string; readonly kind: string; readonly metadata: { readonly name: string }; readonly spec: Record<string, unknown> };
} {
  if (!/^\d{12}$/u.test(input.accountId)) throw new Error('SecretStore role policy needs a 12-digit account id.');
  if (input.environments.length === 0) throw new Error('SecretStore role policy needs at least one environment.');
  const roleArn = (roleName: string) => `arn:aws:iam::${input.accountId}:role/${roleName}`;
  const labels = 'namespaceObject.metadata.labels';
  const label = (name: string) => `${labels}[${celString(name)}]`;
  const namespaceName = 'namespaceObject.metadata.name';
  const aws = 'object.spec.provider.aws';
  const name = 'archimancy-secret-store-roles';
  return {
    policy: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingAdmissionPolicy',
      metadata: { name },
      spec: {
        failurePolicy: 'Fail',
        matchConstraints: {
          resourceRules: [
            { apiGroups: ['external-secrets.io'], apiVersions: ['*'], operations: ['CREATE', 'UPDATE'], resources: [...externalSecretsKinds] },
            { apiGroups: ['generators.external-secrets.io'], apiVersions: ['*'], operations: ['CREATE', 'UPDATE'], resources: [...awsGeneratorKinds] },
          ],
        },
        variables: [
          { name: 'platformRoles', expression: celMap(input.platformNamespaces.map(({ namespace: platformNamespace, roleName }) => [platformNamespace, roleArn(roleName)] as const)) },
          { name: 'environments', expression: celList(input.environments) },
          {
            name: 'tenant',
            // Conditionals, not && and ||, so no branch reads a missing key.
            expression: `has(${labels}) ? (${celString(input.productLabel)} in ${labels} ? (${celString(input.environmentLabel)} in ${labels} ? (${label(input.environmentLabel)} in variables.environments ? ${namespaceName} == ${label(input.productLabel)} + '-' + ${label(input.environmentLabel)} : false) : false) : false) : false`,
          },
          {
            name: 'role',
            expression: `${namespaceName} in variables.platformRoles ? variables.platformRoles[${namespaceName}] : (variables.tenant ? ${celString(roleArn(input.tenantRolePrefix))} + ${label(input.productLabel)} + '-' + ${label(input.environmentLabel)} : '')`,
          },
        ],
        validations: [
          {
            expression: `request.resource.resource == 'secretstores'`,
            messageExpression: `'External Secrets ' + request.resource.resource + ' are refused on this platform; use a SecretStore in the namespace that reads the secret.'`,
            reason: 'Forbidden',
          },
          {
            expression: `variables.role != ''`,
            messageExpression: `'Namespace ' + ${namespaceName} + ' has no secrets reader role: it needs ${input.productLabel} and a known ${input.environmentLabel} label that spell its name <product>-<environment>.'`,
            reason: 'Forbidden',
          },
          {
            expression: `has(object.spec.provider) ? (has(${aws}) ? (has(${aws}.service) ? ${aws}.service in ['SecretsManager', 'ParameterStore'] : false) : false) : false`,
            message: 'A SecretStore must use the AWS provider for Secrets Manager or Parameter Store.',
            reason: 'Forbidden',
          },
          {
            expression: `has(${aws}.role) ? ${aws}.role == variables.role : false`,
            messageExpression: `'SecretStores in namespace ' + ${namespaceName} + ' must assume exactly ' + variables.role + '.'`,
            reason: 'Forbidden',
          },
          {
            expression: `has(${aws}.auth) ? false : (has(${aws}.additionalRoles) ? size(${aws}.additionalRoles) == 0 : true)`,
            message: "A SecretStore may set no auth and no additional roles: the controller only assumes the namespace's reader role.",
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

const SecretStoreConfinementSpec = type({
  accountId: 'string',
  tenantRolePrefix: 'string',
  productLabel: 'string',
  environmentLabel: 'string',
  environments: 'string[] > 0',
  platformNamespaces: type({ namespace: 'string', roleName: 'string' }).array(),
});

const PlatformSecretStoresSpec = type({
  region: 'string',
  stores: type({
    namespace: 'string',
    storeName: 'string',
    roleArn: 'string',
    'service?': "'SecretsManager' | 'ParameterStore'",
  }).array().atLeastLength(1),
});

const ExternalSecretsResourceSpec = type({ '[string]': 'unknown' });

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

/**
 * The SecretStore role policy and its Deny binding, applied before the
 * External Secrets controller is installed, so no store ever exists unchecked.
 */
export const externalSecretsConfinementComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(SecretStoreConfinementSpec, input.spec, input.resourceId);
    const confinement = secretStoreRolePolicy(spec);
    return renderPlatformComposition(input, 'archimancy-platform-secret-store-roles', 'PlatformSecretStoreRoles', 'default', () => {
      // TypeKro has a factory only for the mutating policy kind; these have no status to wait on.
      const policy = createResource({ ...confinement.policy, id: 'secretStoreRolePolicy' } as never, { scope: 'cluster' })
        .withReadinessEvaluator(observedResourceReadinessEvaluator());
      const binding = createResource({ ...confinement.binding, id: 'secretStoreRolePolicyBinding' } as never, { scope: 'cluster' })
        .withReadinessEvaluator(observedResourceReadinessEvaluator());
      binding.dependsOn(policy);
      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};

/**
 * The platform's own SecretStores: one per platform namespace that reads
 * retained secrets, each assuming that namespace's reader role. The platform
 * components there (the workflow engine, the event log) project what they
 * need through ExternalSecrets on this store.
 */
export const platformSecretStoresComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(PlatformSecretStoresSpec, input.spec, input.resourceId);
    return renderPlatformComposition(input, 'archimancy-platform-secret-stores', 'PlatformSecretStores', 'default', () => {
      for (const [index, entry] of spec.stores.entries()) {
        const owned = namespace({ id: `platformSecretsNamespace${index}`, metadata: { name: entry.namespace } });
        customResource({ apiVersion: 'external-secrets.io/v1', kind: 'SecretStore', spec: ExternalSecretsResourceSpec }, {
          id: `platformSecretStore${index}`,
          metadata: { name: entry.storeName, namespace: entry.namespace },
          spec: { provider: { aws: { service: entry.service ?? 'SecretsManager', region: spec.region, role: input.output(entry.roleArn) } } },
        }).dependsOn(owned);
      }
      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};
