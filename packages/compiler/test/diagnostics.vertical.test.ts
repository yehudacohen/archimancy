import { describe, expect, it } from 'vitest';

import { diagnosticAdviceForDiagnostic, diagnosticAdviceForReason, diagnosticTaxonomyEntries, publicDiagnosticRecord } from '../src/index.js';

describe('diagnostic taxonomy', () => {
  it('maps common first-error reasons to user-facing recovery guidance', () => {
    expect(diagnosticAdviceForReason('UndeclaredPermission')).toMatchObject({
      category: 'rbac',
      effects: 'none',
      retry: 'notUntilFixed',
    });
    expect(diagnosticAdviceForReason('ApplyFailed')).toMatchObject({
      category: 'kubernetes',
      effects: 'partial',
      retry: 'automatic',
    });
    expect(diagnosticAdviceForReason('HandlerRuntimeFailed')?.howToFix).toContain('source-mapped stack frames');
  });

  it('explains a declaration made after the composition was taken', () => {
    expect(diagnosticAdviceForReason('APPLICATION_DECLARED_AFTER_COMPOSITION')).toMatchObject({
      owner: 'package:@archimancy/archimancy',
      sources: ['packages/archimancy/src/application-declaration-order.ts'],
      effects: 'none',
      retry: 'notUntilFixed',
    });
    expect(diagnosticAdviceForReason('APPLICATION_DECLARED_AFTER_COMPOSITION')?.howToFix).toContain('before the composition export');
  });

  it('can resolve advice from typed diagnostic codes', () => {
    expect(diagnosticAdviceForDiagnostic({
      code: 'BUNDLE_INVALID',
      message: 'invalid bundle',
      severity: 'error',
    })).toMatchObject({ reason: 'BUNDLE_INVALID' });

    expect(diagnosticAdviceForDiagnostic({
      code: 'SCHEMA_UNSUPPORTED',
      message: 'schema failed',
      severity: 'error',
    })).toMatchObject({ reason: 'SCHEMA_UNSUPPORTED' });
  });

  it('keeps taxonomy entries complete enough for docs and CLI output', () => {
    for (const entry of diagnosticTaxonomyEntries()) {
      expect(entry.reason.length).toBeGreaterThan(0);
      expect(entry.whatHappened.length).toBeGreaterThan(20);
      expect(entry.likelyCause.length).toBeGreaterThan(20);
      expect(entry.howToFix.length).toBeGreaterThan(20);
      expect(entry.owner.length).toBeGreaterThan(0);
      expect(entry.documentation.length).toBeGreaterThan(0);
    }
  });

  it('does not invent guidance for a cataloged code that declares none', () => {
    expect(diagnosticAdviceForReason('RESEARCH_QUERY_INVALID')).toBeUndefined();
    expect(publicDiagnosticRecord('RESEARCH_QUERY_INVALID')).toMatchObject({
      code: 'RESEARCH_QUERY_INVALID',
      owner: 'package:@archimancy/research',
      documentation: 'https://archimancy.com/reference/diagnostics/research/#diagnostic-research-query-invalid',
    });
    expect(publicDiagnosticRecord('NOT_A_REGISTERED_CODE')).toBeUndefined();
  });

  it('links authored advice to the public reference page, not a repository path', () => {
    for (const entry of diagnosticTaxonomyEntries()) {
      expect(entry.documentation).toMatch(
        /^https:\/\/archimancy\.com\/(reference|operate|building-blocks|runtimes|get-started|guides|agents|about)\//u,
      );
      expect(entry.documentation).not.toContain('/docs/preview/');
    }
  });

  it.each([
    'MIGRATION_SOURCE_STATE_MISSING', 'MIGRATION_MAPPING_AMBIGUOUS', 'MIGRATION_CONCURRENT_OPERATION', 'MIGRATION_FORWARD_RECOVERY_REQUIRED',
    'V09_MIGRATION_SOURCE_STATE_MISSING', 'V09_MIGRATION_MAPPING_BLOCKED', 'V09_MIGRATION_PHYSICAL_IDENTITY_CONFLICT',
    'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF', 'PROFILE_DEPLOYMENT_TARGET_LOCAL', 'PROFILE_DEPLOYMENT_PRODUCT_DEFINITION_REQUIRED',
    'LOCAL_DISCARD_RETAINED_REFUSED', 'LOCAL_APPLICATION_RETAINED_STATE_CHANGED',
    'CONNECTION_PROVIDER_BINDING_MISSING', 'PROFILE_NOT_SELECTED', 'LOCAL_ADMISSION_PREVIEW_OPTIONS_INVALID',
    'KUBERNETES_CLUSTER_UNAVAILABLE', 'KUBERNETES_CLUSTER_FORBIDDEN',
    'JOURNEY_PROVIDER_INCOMPATIBLE', 'JOURNEY_FIXTURE_UNAVAILABLE', 'JOURNEY_ASSERTION_TIMEOUT',
    'JOURNEY_ASSERTION_FAILED', 'JOURNEY_ADAPTER_FAILED',
  ])('explains %s with its own cause and fix', (code) => {
    const advice = diagnosticAdviceForReason(code);
    expect(advice?.likelyCause).toBeTruthy();
    expect(advice?.likelyCause).not.toContain('could not prove one of its required invariants');
    expect(advice?.howToFix).not.toContain('Inspect the diagnostic details');
    expect(advice?.documentation).toContain(`#diagnostic-${code.toLowerCase().replaceAll('_', '-')}`);
  });
});
