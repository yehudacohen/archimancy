import { describe, expect, it } from 'vitest';
import { canonicalJsonV1String } from '../src/canonical-json.js';
import { canonicalApplicationPublicInvocationDeclarationV2, decodeApplicationPublicInvocationDeclarationV2,
  applicationPublicInvocationDeclarationLimitsV2 } from '../src/application-public-invocation-declaration.js';

function declaration() {
  return { apiVersion: 'archimancy.public-invocation-declaration/v2', operationId: 'archimancy://http/public/operations/write',
    enabled: true, transport: 'same-origin-browser-json-post', credentialHandling: 'validate-recognized-then-public-purpose',
    origin: { apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'config', source: 'environment',
      reference: 'PUBLIC_ORIGIN', valueType: 'url', required: true, urlProtocols: ['https:'] },
    allowLoopbackHttp: false, maximumLifetimeMs: 30_000,
    budgets: { operation: { maximumRequests: 20, windowMs: 60_000, maximumConcurrent: 2 },
      application: { maximumRequests: 100, windowMs: 60_000, maximumConcurrent: 8 } },
    replay: { maximumOriginals: 1_000, retentionMs: 86_400_000, maximumResultBytes: 8_192 },
    resultVisibility: 'public-projection', effects: 'same-authority-transaction' };
}
function decode(value: unknown) { return decodeApplicationPublicInvocationDeclarationV2(JSON.stringify(value)); }

describe('private public-invocation declaration DATA, no authority or runtime selection', () => {
  it('retains explicit configuration references and all finite limits as fresh deeply frozen DATA', () => {
    const source = declaration(); const value = decode(source);
    expect(value).toEqual(source);
    expect(decode({ ...source, enabled: false }).enabled).toBe(false);
    source.budgets.operation.maximumRequests = 999;
    source.origin.reference = 'OTHER_ORIGIN';
    expect(value.budgets.operation.maximumRequests).toBe(20);
    expect(value.origin.reference).toBe('PUBLIC_ORIGIN');
    for (const object of [value, value.origin, value.origin.urlProtocols, value.budgets,
      value.budgets.operation, value.budgets.application, value.replay]) expect(Object.isFrozen(object)).toBe(true);
    expect(canonicalApplicationPublicInvocationDeclarationV2(JSON.stringify(declaration())))
      .toBe(canonicalJsonV1String(value));
  });

  it.each(['identity', 'principal', 'roles', 'grant', 'selectedProfile', 'authorityRevision', 'policyDigest', 'originalKey'])(
    'refuses a caller-supplied %s instead of treating it as declaration authority', field => {
      expect(() => decode({ ...declaration(), [field]: 'not-authority' })).toThrow();
    });

  it.each(['origin', 'budgets', 'replay'])(
    'requires explicit %s with no silent default', field => {
      const value: Record<string, unknown> = declaration(); delete value[field];
      expect(() => decode(value)).toThrow();
    });

  it('refuses secret/literal/fallback origin configuration and does not resolve the environment', () => {
    const source = declaration();
    for (const origin of [{ ...source.origin, kind: 'secret' }, { ...source.origin, value: 'https://example.test' },
      { ...source.origin, default: 'https://example.test' }, { ...source.origin, reference: 'bad reference' },
      { ...source.origin, required: false }, { ...source.origin, source: 'request' },
      { ...source.origin, urlProtocols: ['http:'] }, { ...source.origin, urlProtocols: ['https:', 'https:'] }]) {
      expect(() => decode({ ...source, origin })).toThrow();
    }
    const decoded = decode(source);
    expect(decoded.origin).toEqual(source.origin);
    expect(Object.keys(decoded.origin)).not.toContain('value');
  });

  it('requires the explicit loopback exception before HTTP can even be proposed, without admitting an origin', () => {
    const source = declaration(); source.origin.urlProtocols = ['http:', 'https:'];
    expect(() => decode(source)).toThrow();
    expect(decode({ ...source, allowLoopbackHttp: true }).origin.urlProtocols).toEqual(['https:', 'http:']);
    // No URL or policy is issued. Later selected configuration still must be
    // canonical HTTPS or exact loopback, independently of this reference DATA.
    expect(Object.keys(decode({ ...source, allowLoopbackHttp: true }).origin)).not.toContain('origin');
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER])('refuses invalid or oversized finite budgets (%s)', maximumRequests => {
    const source = declaration(); source.budgets.operation.maximumRequests = maximumRequests;
    expect(() => decode(source)).toThrow();
  });

  it('bounds every lifetime, concurrency, window, retained-original and result dimension', () => {
    const source = declaration(); const limits = applicationPublicInvocationDeclarationLimitsV2;
    const invalid = [
      { ...source, maximumLifetimeMs: limits.maximumLifetimeMs + 1 },
      { ...source, budgets: { ...source.budgets, operation: { ...source.budgets.operation, unknown: true } } },
      { ...source, budgets: { ...source.budgets, application: { ...source.budgets.application, maximumConcurrent: limits.maximumConcurrent + 1 } } },
      { ...source, budgets: { ...source.budgets, operation: { ...source.budgets.operation, windowMs: limits.maximumWindowMs + 1 } } },
      { ...source, replay: { ...source.replay, maximumOriginals: limits.maximumOriginals + 1 } },
      { ...source, replay: { ...source.replay, retentionMs: source.maximumLifetimeMs - 1 } },
      { ...source, replay: { ...source.replay, retentionMs: limits.maximumRetentionMs + 1 } },
      { ...source, replay: { ...source.replay, maximumResultBytes: limits.maximumResultBytes + 1 } },
      { ...source, replay: { ...source.replay, unknown: true } },
    ];
    for (const value of invalid) expect(() => decode(value)).toThrow();
  });

  it('rejects credential downgrades, private result scope, alternate effects and methods', () => {
    const source = declaration();
    for (const value of [{ ...source, credentialHandling: 'ignore-credentials' }, { ...source, resultVisibility: 'private' },
      { ...source, effects: 'external-network' }, { ...source, transport: 'get' }, { ...source, enabled: 'true' },
      { ...source, operationId: 'https://example.test' }]) expect(() => decode(value)).toThrow();
  });

  it('has bounded string-only intake and never executes caller accessors or toJSON', () => {
    let touched = false;
    const fake = { get operationId() { touched = true; return 'not-read'; }, toJSON() { touched = true; return declaration(); } };
    expect(() => Reflect.apply(decodeApplicationPublicInvocationDeclarationV2, undefined, [fake])).toThrow();
    expect(touched).toBe(false);
    for (const text of ['', '{', 'null', '[]', ' '.repeat(8_193)]) {
      expect(() => decodeApplicationPublicInvocationDeclarationV2(text)).toThrow();
    }
  });
});
