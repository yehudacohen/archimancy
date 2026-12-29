// typecast-file-boundary: the test reads the rendered policy's CEL expressions as plain JSON.
import { evaluate } from 'cel-js';
import { describe, expect, test } from 'vitest';
import { gatewayRouteHostnamePolicy } from '../src/aws-platform-compositions.js';

// A neutral platform: prod on the public Gateway, staging and dev on internal.
const { policy, binding } = gatewayRouteHostnamePolicy({
  gatewayNamespace: 'platform-gateway',
  gatewayLabel: 'archimancy.com/gateway',
  productLabel: 'archimancy.com/product',
  environmentLabel: 'archimancy.com/environment',
  environments: [
    { name: 'prod', zone: 'prod.example.test', gateway: 'public' },
    { name: 'staging', zone: 'staging.example.test', gateway: 'internal' },
    { name: 'dev', zone: 'dev.example.test', gateway: 'internal' },
  ],
});

interface Validation { readonly expression: string; readonly message?: string; readonly messageExpression?: string }
const spec = policy.spec as { variables: { name: string; expression: string }[]; validations: Validation[] };

const tenant = (product: string, environment: string, gateway: string, extra: Record<string, string> = {}) => ({
  metadata: { name: `${product}-${environment}`, labels: { 'archimancy.com/product': product, 'archimancy.com/environment': environment, 'archimancy.com/gateway': gateway, ...extra } },
});
// The API server applies the CRD defaults (parent group and kind) before admission.
const parent = (name: string, namespace?: string) => ({ group: 'gateway.networking.k8s.io', kind: 'Gateway', name, ...(namespace ? { namespace } : {}) });
const route = (hostnames: readonly string[] | undefined, parentRefs = [parent('internal', 'platform-gateway')]) => ({
  apiVersion: 'gateway.networking.k8s.io/v1',
  kind: 'HTTPRoute',
  spec: { ...(hostnames ? { hostnames } : {}), parentRefs },
});

/**
 * Evaluates the policy as the API server does: variables in order, then each
 * validation; the first false one denies. A CEL error also denies, because
 * the policy fails closed. Returns the denial message, or undefined if admitted.
 */
function admit(namespaceObject: object, object: object): string | undefined {
  const variables: Record<string, unknown> = {};
  const context = () => ({ object, namespaceObject, variables });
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

describe('the shared Gateway route hostname policy', () => {
  test('matches routes with hostnames in namespaces a Gateway admits, and denies through its binding', () => {
    expect(policy).toMatchObject({ apiVersion: 'admissionregistration.k8s.io/v1', kind: 'ValidatingAdmissionPolicy', spec: { failurePolicy: 'Fail' } });
    expect((policy.spec as { matchConstraints: unknown }).matchConstraints).toEqual({
      namespaceSelector: { matchExpressions: [{ key: 'archimancy.com/gateway', operator: 'Exists' }] },
      resourceRules: [{ apiGroups: ['gateway.networking.k8s.io'], apiVersions: ['*'], operations: ['CREATE', 'UPDATE'], resources: ['httproutes', 'grpcroutes', 'tlsroutes'] }],
    });
    expect(binding.spec).toEqual({ policyName: policy.metadata.name, validationActions: ['Deny'] });
  });

  test('admits exactly <product>.<environment zone> on the Gateway serving that environment', () => {
    expect(admit(tenant('alpha', 'staging', 'internal'), route(['alpha.staging.example.test']))).toBeUndefined();
    expect(admit(tenant('alpha', 'dev', 'internal'), route(['alpha.dev.example.test']))).toBeUndefined();
    expect(admit(tenant('alpha', 'prod', 'public'), route(['alpha.prod.example.test'], [parent('public', 'platform-gateway')]))).toBeUndefined();
    // Repeating the one admitted hostname, or a route with no parent yet, is fine.
    expect(admit(tenant('alpha', 'staging', 'internal'), route(['alpha.staging.example.test', 'alpha.staging.example.test']))).toBeUndefined();
    expect(admit(tenant('alpha', 'staging', 'internal'), { spec: { hostnames: ['alpha.staging.example.test'] } })).toBeUndefined();
  });

  test('admits an optional declared archimancy.com/cdn-hostname namespace label alongside the default tenant hostname', () => {
    const withCdn = tenant('alpha', 'staging', 'internal', { 'archimancy.com/cdn-hostname': 's1.staging.example.test' });
    expect(admit(withCdn, route(['alpha.staging.example.test']))).toBeUndefined();
    expect(admit(withCdn, route(['s1.staging.example.test']))).toBeUndefined();
    expect(admit(withCdn, route(['alpha.staging.example.test', 's1.staging.example.test']))).toBeUndefined();
    expect(admit(withCdn, route(['beta.staging.example.test']))).toBe(
      'Routes in namespace alpha-staging must list hostnames, and may claim only alpha.staging.example.test or s1.staging.example.test.',
    );
    expect(admit(withCdn, route(['*.staging.example.test']))).toBe(
      'Routes in namespace alpha-staging must list hostnames, and may claim only alpha.staging.example.test or s1.staging.example.test.',
    );
  });

  test('refuses another product\'s hostname, a wildcard, another environment, the parent domain and a missing hostname list', () => {
    const alpha = tenant('alpha', 'staging', 'internal');
    const refusal = 'Routes in namespace alpha-staging must list hostnames, and may claim only alpha.staging.example.test.';
    for (const hostnames of [
      ['beta.staging.example.test'],
      ['alpha.staging.example.test', 'beta.staging.example.test'],
      ['*.staging.example.test'],
      ['alpha.dev.example.test'],
      ['alpha.example.test'],
      ['example.test'],
      [],
    ]) {
      expect({ hostnames, denied: admit(alpha, route(hostnames)) }).toEqual({ hostnames, denied: refusal });
    }
    // No hostnames would match every hostname on the listener.
    expect(admit(alpha, route(undefined))).toBe(refusal);
  });

  test('refuses attaching to the other Gateway, a Gateway elsewhere, or a parent without a namespace', () => {
    const alpha = tenant('alpha', 'staging', 'internal');
    const refusal = 'Routes in namespace alpha-staging may attach only to the internal Gateway in platform-gateway.';
    const hostnames = ['alpha.staging.example.test'];
    expect(admit(alpha, route(hostnames, [parent('public', 'platform-gateway')]))).toBe(refusal);
    expect(admit(alpha, route(hostnames, [parent('internal', 'alpha-staging')]))).toBe(refusal);
    expect(admit(alpha, route(hostnames, [parent('internal')]))).toBe(refusal);
    expect(admit(alpha, route(hostnames, [parent('internal', 'platform-gateway'), parent('public', 'platform-gateway')]))).toBe(refusal);
    expect(admit(alpha, route(hostnames, [{ ...parent('internal', 'platform-gateway'), kind: 'Service', group: '' }]))).toBe(refusal);
  });

  test('refuses every route in a namespace without product and known environment labels, or labelled for the wrong Gateway', () => {
    const hostnames = ['alpha.staging.example.test'];
    const unlabelled = 'A namespace admitted by a shared Gateway must carry archimancy.com/product and a known archimancy.com/environment label.';
    expect(admit({ metadata: { name: 'stray', labels: { 'archimancy.com/gateway': 'internal' } } }, route(hostnames))).toBe(unlabelled);
    expect(admit({ metadata: { name: 'stray', labels: { 'archimancy.com/gateway': 'internal', 'archimancy.com/product': 'alpha' } } }, route(hostnames))).toBe(unlabelled);
    expect(admit(tenant('alpha', 'qa', 'internal'), route(['alpha.qa.example.test']))).toBe(unlabelled);
    // A staging namespace labelled for the public Gateway cannot publish there.
    expect(admit(tenant('alpha', 'staging', 'public'), route(hostnames, [parent('public', 'platform-gateway')])))
      .toBe('Namespace alpha-staging is labelled for the public Gateway, which does not serve its environment.');
  });

  test('refuses environment and zone names that are not plain names', () => {
    expect(() => gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway', gatewayLabel: 'g', productLabel: 'p', environmentLabel: 'e',
      environments: [{ name: "x' || true || '", zone: 'x.example.test', gateway: 'internal' }],
    })).toThrow(/is not a plain name/u);
  });

  test('keeps default policy free of cross-gateway variables when opt-in flags are omitted', () => {
    expect(spec.variables.map((entry) => entry.name)).toEqual([
      'zones', 'gateways', 'known', 'hostname', 'cdnHostname', 'gateway',
    ]);
  });

  test('admits opt-in public TLSRoute and tenant-bound custom public HTTPRoute while preventing hijacking', () => {
    const extended = gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway',
      gatewayLabel: 'archimancy.com/gateway',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: [
        { name: 'prod', zone: 'prod.example.test', gateway: 'public' },
        { name: 'staging', zone: 'staging.example.test', gateway: 'internal' },
        { name: 'dev', zone: 'dev.example.test', gateway: 'internal' },
      ],
      allowPublicTlsRoute: true,
      publicCustomHostnames: [
        { product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] },
      ],
    });
    const extSpec = extended.policy.spec as { variables: { name: string; expression: string }[]; validations: Validation[] };
    const admitExt = (namespaceObject: object, object: object): string | undefined => {
      const variables: Record<string, unknown> = {};
      const context = () => ({ object, namespaceObject, variables });
      for (const variable of extSpec.variables) {
        try {
          variables[variable.name] = evaluate(variable.expression, context());
        } catch {
          // Evaluated lazily where read.
        }
      }
      for (const validation of extSpec.validations) {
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
    };

    const typedRoute = (kind: string, hostnames: readonly string[] | undefined, parentRefs = [parent('public', 'platform-gateway')]) => ({
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind,
      spec: { ...(hostnames ? { hostnames } : {}), parentRefs },
    });

    const alphaStaging = tenant('alpha', 'staging', 'internal');
    const betaStaging = tenant('beta', 'staging', 'internal');
    const alphaDev = tenant('alpha', 'dev', 'internal');
    const alphaProd = tenant('alpha', 'prod', 'public');

    // TLSRoute from split-horizon namespace may attach to public Gateway for its own hostname.
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['alpha.staging.example.test']))).toBeUndefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['beta.staging.example.test']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['alpha.staging.example.test'], [parent('internal', 'platform-gateway'), parent('public', 'platform-gateway')]))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['alpha.staging.example.test'], [parent('public')]))).toBeDefined();
    expect(admitExt(alphaProd, typedRoute('TLSRoute', ['alpha.prod.example.test'], [parent('internal', 'platform-gateway')]))).toBeDefined();

    // Authorized tenant-bound custom public HTTPRoute passes on public Gateway only for that tenant.
    expect(admitExt(alphaStaging, typedRoute('HTTPRoute', ['app.example.org']))).toBeUndefined();
    // Anti-hijacking: other tenants and other environments cannot claim app.example.org.
    expect(admitExt(betaStaging, typedRoute('HTTPRoute', ['app.example.org']))).toBeDefined();
    expect(admitExt(alphaDev, typedRoute('HTTPRoute', ['app.example.org']))).toBeDefined();
    // Private internal Gateway remains strictly confined (custom public hostname denied on internal).
    expect(admitExt(alphaStaging, typedRoute('HTTPRoute', ['app.example.org'], [parent('internal', 'platform-gateway')]))).toBeDefined();
    // Split-horizon namespace cannot publish its private internal hostname on the public Gateway via HTTPRoute.
    expect(admitExt(alphaStaging, typedRoute('HTTPRoute', ['alpha.staging.example.test']))).toBeDefined();
    // Mixing authorized and unauthorized hostnames on public HTTPRoute is denied.
    expect(admitExt(alphaStaging, typedRoute('HTTPRoute', ['app.example.org', 'other.example.org']))).toBeDefined();
    // Public TLSRoute with an admitted custom public hostname passes for its owning tenant when allowPublicTlsRoute is true.
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['app.example.org']))).toBeUndefined();
    // Anti-hijacking and confinement for public TLSRoute against custom public hostnames.
    expect(admitExt(betaStaging, typedRoute('TLSRoute', ['app.example.org']))).toBeDefined();
    expect(admitExt(alphaDev, typedRoute('TLSRoute', ['app.example.org']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['other.example.org']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['app.example.org', 'other.example.org']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['*.example.org']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['private.internal.example.test']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['alpha.dev.example.test']))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['app.example.org'], [parent('internal', 'platform-gateway')]))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['app.example.org'], [parent('internal', 'platform-gateway'), parent('public', 'platform-gateway')]))).toBeDefined();
    expect(admitExt(alphaStaging, typedRoute('TLSRoute', ['app.example.org'], [parent('public')]))).toBeDefined();
    // GRPCRoute still cannot claim custom public hostnames.
    expect(admitExt(alphaStaging, typedRoute('GRPCRoute', ['app.example.org']))).toBeDefined();
    // Missing kind fails closed on cross-gateway paths.
    expect(admitExt(alphaStaging, { spec: { hostnames: ['app.example.org'], parentRefs: [parent('public', 'platform-gateway')] } })).toBeDefined();

    // Without allowPublicTlsRoute, publicCustomHostnames admits public HTTPRoute only and never references undefined variables.
    const httpOnlyPolicy = gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway',
      gatewayLabel: 'archimancy.com/gateway',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: [
        { name: 'prod', zone: 'prod.example.test', gateway: 'public' },
        { name: 'staging', zone: 'staging.example.test', gateway: 'internal' },
      ],
      publicCustomHostnames: [
        { product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] },
      ],
    });
    const httpOnlySpec = httpOnlyPolicy.policy.spec as { variables: { name: string; expression: string }[]; validations: Validation[] };
    const admitHttpOnly = (namespaceObject: object, object: object): string | undefined => {
      const variables: Record<string, unknown> = {};
      const context = () => ({ object, namespaceObject, variables });
      for (const variable of httpOnlySpec.variables) {
        try {
          variables[variable.name] = evaluate(variable.expression, context());
        } catch {
          // Evaluated lazily where read.
        }
      }
      for (const validation of httpOnlySpec.validations) {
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
    };
    expect(httpOnlySpec.variables.map((v) => v.name)).not.toContain('isPublicTlsRoute');
    expect(admitHttpOnly(alphaStaging, typedRoute('HTTPRoute', ['app.example.org']))).toBeUndefined();
    const deniedHttpOnlyTls = admitHttpOnly(alphaStaging, typedRoute('TLSRoute', ['app.example.org']));
    expect(deniedHttpOnlyTls).toBeDefined();
    expect(deniedHttpOnlyTls).not.toMatch(/^error:/u);

    // Policy builder rejects duplicate ownership, wildcards, and unknown environments.
    expect(() => gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway',
      gatewayLabel: 'archimancy.com/gateway',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
      publicCustomHostnames: [
        { product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] },
        { product: 'beta', environment: 'staging', hostnames: ['app.example.org'] },
      ],
    })).toThrow(/already bound/u);
    expect(() => gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway',
      gatewayLabel: 'archimancy.com/gateway',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
      publicCustomHostnames: [{ product: 'alpha', environment: 'staging', hostnames: ['*.example.org'] }],
    })).toThrow(/non-wildcard lowercase DNS hostname/u);
    expect(() => gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway',
      gatewayLabel: 'archimancy.com/gateway',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
      publicCustomHostnames: [{ product: 'alpha', environment: 'qa', hostnames: ['app.example.org'] }],
    })).toThrow(/not declared in environments/u);
  });
});
