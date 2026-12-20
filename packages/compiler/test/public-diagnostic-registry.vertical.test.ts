import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { diagnosticAdviceForReason } from '../src/diagnostics/index.js';
import { publicDiagnosticRecords } from '../src/diagnostics/public-diagnostic-registry.js';

describe('public diagnostic registry contract (B1)', () => {
  it('exposes frozen PublicDiagnosticRecord entries with valid documentation anchors', () => {
    expect(Object.isFrozen(publicDiagnosticRecords)).toBe(true);
    expect(publicDiagnosticRecords.length).toBeGreaterThan(1000);

    const byCode = new Map(publicDiagnosticRecords.map((record) => [record.code, record]));
    for (const code of [
      'ABI_INCOMPATIBLE',
      'ADMISSION_AUTHORITY_MISMATCH',
      'SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED',
      'LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNRESOLVED',
    ]) {
      const record = byCode.get(code);
      expect(record, `Expected diagnostic ${code} in registry`).toBeDefined();
      expect(Object.isFrozen(record)).toBe(true);
      expect(Object.isFrozen(record?.sources)).toBe(true);
      expect(record?.sources.length).toBeGreaterThan(0);
      const page = record?.owner === 'workspace:cross-package' ? 'cross-package' : record?.owner.replace('package:@archimancy/', '');
      expect(record?.documentation).toBe(
        `https://archimancy.com/reference/diagnostics/${page}/#diagnostic-${code.toLowerCase().replaceAll('_', '-')}`,
      );
    }
  });

  it('filters out non-diagnostic environment variable and secret key literal types', () => {
    const codes = new Set(publicDiagnosticRecords.map((record) => record.code));
    for (const nonDiagnostic of [
      'ADMIN_EMAIL',
      'ADMIN_PASSWORD',
      'ARCHIMANCY_SAGA_DATABASE_URL',
      'CLIENT_SECRET',
    ]) {
      expect(codes.has(nonDiagnostic)).toBe(false);
    }
  });

  it('registers every layout refusal code with authored remediation', () => {
    const source = readFileSync(new URL('../../core/src/application-layout.ts', import.meta.url), 'utf8');
    const thrown = new Set([...source.matchAll(/'(LAYOUT_[A-Z_]+)'/gu)].map(match => match[1] ?? ''));
    expect(thrown.size).toBeGreaterThan(10);
    const registered = new Set(publicDiagnosticRecords.map(record => record.code));
    for (const code of [...thrown, 'WORKFLOW_WORKER_OPTIONS_CONFLICT']) {
      expect(registered.has(code), `${code} must be in the public diagnostic registry`).toBe(true);
      expect(diagnosticAdviceForReason(code)?.howToFix, `${code} needs authored remediation`).toBeTruthy();
    }
  });
});
