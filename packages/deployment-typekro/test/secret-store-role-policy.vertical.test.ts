// typecast-file-boundary: the test reads the rendered policy's CEL expressions as plain JSON.
import { evaluate } from 'cel-js';
import { describe, expect, test } from 'vitest';
import { secretStoreRolePolicy } from '../src/aws-platform-secret-stores.js';

// A neutral platform with two environments and one platform namespace.
const { policy, binding } = secretStoreRolePolicy({
  accountId: '123456789012',
  tenantRolePrefix: 'example-platform-tenant-',
  productLabel: 'archimancy.com/product',
  environmentLabel: 'archimancy.com/environment',
  environments: ['staging', 'prod'],
  platformNamespaces: [{ namespace: 'platform-hatchet', roleName: 'example-platform-secrets-workflow-engine' }],
});

interface Validation { readonly expression: string; readonly message?: string; readonly messageExpression?: string }
const spec = policy.spec as { variables: { name: string; expression: string }[]; validations: Validation[] };

const role = (name: string) => `arn:aws:iam::123456789012:role/${name}`;
const tenantNamespace = (product: string, environment: string, name = `${product}-${environment}`) => ({
  metadata: { name, labels: { 'archimancy.com/product': product, 'archimancy.com/environment': environment, 'kubernetes.io/metadata.name': name } },
});
const store = (aws: Record<string, unknown> | undefined, provider?: Record<string, unknown>) => ({
  apiVersion: 'external-secrets.io/v1',
  kind: 'SecretStore',
  spec: { provider: provider ?? (aws ? { aws: { service: 'SecretsManager', region: 'us-east-1', ...aws } } : {}) },
});
const secretStores = { resource: { group: 'external-secrets.io', version: 'v1', resource: 'secretstores' } };

/**
 * Evaluates the policy as the API server does: variables in order, then each
 * validation; the first false one denies. A CEL error also denies, because
 * the policy fails closed. Returns the denial message, or undefined if admitted.
 */
function admit(namespaceObject: object | null, object: object, request: object = secretStores): string | undefined {
  const variables: Record<string, unknown> = {};
  const context = () => ({ object, namespaceObject, request, variables });
  for (const variable of spec.variables) {
    try {
      variables[variable.name] = evaluate(variable.expression, context());
    } catch {
      // A variable that cannot be computed is an error only where it is read.
    }
  }
  for (const validation of spec.validations) {
    let allowed: unknown;
    try {
      allowed = evaluate(validation.expression, context());
    } catch (error) {
      return `error: ${(error as Error).message}`;
    }
    if (allowed !== true) {
      return validation.messageExpression ? String(evaluate(validation.messageExpression, context())) : validation.message;
    }
  }
  return undefined;
}

describe('the SecretStore role policy', () => {
  test('matches every External Secrets store and AWS generator in every namespace, and denies through its binding', () => {
    expect(policy).toMatchObject({ apiVersion: 'admissionregistration.k8s.io/v1', kind: 'ValidatingAdmissionPolicy', spec: { failurePolicy: 'Fail' } });
    expect((policy.spec as { matchConstraints: unknown }).matchConstraints).toEqual({
      resourceRules: [
        { apiGroups: ['external-secrets.io'], apiVersions: ['*'], operations: ['CREATE', 'UPDATE'], resources: ['secretstores', 'clustersecretstores'] },
        { apiGroups: ['generators.external-secrets.io'], apiVersions: ['*'], operations: ['CREATE', 'UPDATE'], resources: ['clustergenerators', 'ecrauthorizationtokens', 'stssessiontokens'] },
      ],
    });
    expect(binding.spec).toEqual({ policyName: policy.metadata.name, validationActions: ['Deny'] });
  });

  test('admits a store assuming exactly its own namespace\'s reader role', () => {
    expect(admit(tenantNamespace('alpha', 'staging'), store({ role: role('example-platform-tenant-alpha-staging') }))).toBeUndefined();
    expect(admit(tenantNamespace('beta', 'prod'), store({ role: role('example-platform-tenant-beta-prod') }))).toBeUndefined();
    expect(admit({ metadata: { name: 'platform-hatchet' } }, store({ role: role('example-platform-secrets-workflow-engine') }))).toBeUndefined();
  });

  test('refuses another tenant\'s role, a platform role, the controller\'s own role and a role in another account', () => {
    const alpha = tenantNamespace('alpha', 'staging');
    const refusal = 'SecretStores in namespace alpha-staging must assume exactly arn:aws:iam::123456789012:role/example-platform-tenant-alpha-staging.';
    for (const other of [
      role('example-platform-tenant-beta-staging'),
      role('example-platform-tenant-alpha-prod'),
      role('example-platform-secrets-workflow-engine'),
      role('example-platform-external-secrets'),
      'arn:aws:iam::210987654321:role/example-platform-tenant-alpha-staging',
    ]) {
      expect({ other, denied: admit(alpha, store({ role: other })) }).toEqual({ other, denied: refusal });
    }
    // A platform namespace may not assume a tenant role either.
    expect(admit({ metadata: { name: 'platform-hatchet' } }, store({ role: role('example-platform-tenant-alpha-staging') })))
      .toBe('SecretStores in namespace platform-hatchet must assume exactly arn:aws:iam::123456789012:role/example-platform-secrets-workflow-engine.');
  });

  test('refuses a store with no role, any auth, or a chain of additional roles', () => {
    const alpha = tenantNamespace('alpha', 'staging');
    const own = role('example-platform-tenant-alpha-staging');
    // No role: the controller would read with its own Pod Identity credentials.
    expect(admit(alpha, store({}))).toBe(`SecretStores in namespace alpha-staging must assume exactly ${own}.`);
    const noAuth = "A SecretStore may set no auth and no additional roles: the controller only assumes the namespace's reader role.";
    expect(admit(alpha, store({ role: own, auth: { secretRef: { accessKeyIDSecretRef: { name: 'keys', key: 'id' } } } }))).toBe(noAuth);
    expect(admit(alpha, store({ role: own, auth: { jwt: { serviceAccountRef: { name: 'default' } } } }))).toBe(noAuth);
    expect(admit(alpha, store({ role: own, auth: {} }))).toBe(noAuth);
    expect(admit(alpha, store({ role: own, additionalRoles: [role('example-platform-tenant-beta-staging')] }))).toBe(noAuth);
    expect(admit(alpha, store({ role: own, additionalRoles: [] }))).toBeUndefined();
  });

  test('admits Parameter Store with the namespace\'s exact reader role and still refuses bad roles, auth, or additionalRoles', () => {
    const alpha = tenantNamespace('alpha', 'staging');
    const own = role('example-platform-tenant-alpha-staging');
    expect(admit(alpha, store({ role: own, service: 'ParameterStore' }))).toBeUndefined();
    expect(admit({ metadata: { name: 'platform-hatchet' } }, store({ role: role('example-platform-secrets-workflow-engine'), service: 'ParameterStore' }))).toBeUndefined();
    expect(admit(alpha, store({ role: role('example-platform-tenant-beta-staging'), service: 'ParameterStore' })))
      .toBe(`SecretStores in namespace alpha-staging must assume exactly ${own}.`);
    const noAuth = "A SecretStore may set no auth and no additional roles: the controller only assumes the namespace's reader role.";
    expect(admit(alpha, store({ role: own, service: 'ParameterStore', auth: {} }))).toBe(noAuth);
    expect(admit(alpha, store({ role: own, service: 'ParameterStore', additionalRoles: [role('example-platform-tenant-beta-staging')] }))).toBe(noAuth);
  });

  test('refuses another provider or unsupported AWS service', () => {
    const alpha = tenantNamespace('alpha', 'staging');
    const refusal = 'A SecretStore must use the AWS provider for Secrets Manager or Parameter Store.';
    expect(admit(alpha, store(undefined, { vault: { server: 'https://vault.example.test' } }))).toBe(refusal);
    expect(admit(alpha, store(undefined, { kubernetes: { remoteNamespace: 'beta-staging' } }))).toBe(refusal);
    expect(admit(alpha, store({ role: role('example-platform-tenant-alpha-staging'), service: 'S3' }))).toBe(refusal);
    expect(admit(alpha, store({ role: role('example-platform-tenant-alpha-staging'), service: 'SystemsManager' }))).toBe(refusal);
    expect(admit(alpha, { spec: {} })).toBe(refusal);
  });

  test('refuses ClusterSecretStore, ClusterGenerator and the AWS credential generators', () => {
    const own = store({ role: role('example-platform-tenant-alpha-staging') });
    expect(admit(null, own, { resource: { group: 'external-secrets.io', version: 'v1', resource: 'clustersecretstores' } }))
      .toBe('External Secrets clustersecretstores are refused on this platform; use a SecretStore in the namespace that reads the secret.');
    for (const resource of ['clustergenerators', 'ecrauthorizationtokens', 'stssessiontokens']) {
      expect(admit(tenantNamespace('alpha', 'staging'), { spec: { region: 'us-east-1' } }, { resource: { group: 'generators.external-secrets.io', version: 'v1alpha1', resource } }))
        .toBe(`External Secrets ${resource} are refused on this platform; use a SecretStore in the namespace that reads the secret.`);
    }
  });

  test('refuses every store in a namespace without labels, with an unknown environment, or whose labels do not spell its name', () => {
    const own = store({ role: role('example-platform-tenant-alpha-staging') });
    const missing = (namespace: string) => `Namespace ${namespace} has no secrets reader role: it needs archimancy.com/product and a known archimancy.com/environment label that spell its name <product>-<environment>.`;
    expect(admit({ metadata: { name: 'stray' } }, own)).toBe(missing('stray'));
    expect(admit({ metadata: { name: 'stray', labels: { 'kubernetes.io/metadata.name': 'stray' } } }, own)).toBe(missing('stray'));
    expect(admit({ metadata: { name: 'alpha-staging', labels: { 'archimancy.com/product': 'alpha' } } }, own)).toBe(missing('alpha-staging'));
    expect(admit(tenantNamespace('alpha', 'qa'), store({ role: role('example-platform-tenant-alpha-qa') }))).toBe(missing('alpha-qa'));
    // Relabelling a namespace cannot point it at another product's role.
    expect(admit(tenantNamespace('beta', 'staging', 'alpha-staging'), store({ role: role('example-platform-tenant-beta-staging') }))).toBe(missing('alpha-staging'));
  });

  test('refuses values that are not plain names', () => {
    expect(() => secretStoreRolePolicy({
      accountId: '123456789012', tenantRolePrefix: 'x-tenant-', productLabel: 'p', environmentLabel: 'e',
      environments: ["x' || true || '"], platformNamespaces: [],
    })).toThrow(/is not a plain name/u);
    expect(() => secretStoreRolePolicy({
      accountId: '1234', tenantRolePrefix: 'x-tenant-', productLabel: 'p', environmentLabel: 'e', environments: ['staging'], platformNamespaces: [],
    })).toThrow(/12-digit account/u);
  });
});
