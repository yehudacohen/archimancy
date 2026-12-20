import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectApplicationProviderPackageConformance } from '@archimancy/testing';
import { inspectApplicationCredentialStoreConformance } from '@archimancy/testing/credential-store';
import { expect, it } from 'vitest';
import { type FileCredentialStore, fileCredentialStore, registerFileCredentialStore } from './file-credential-store.js';

const path = join(mkdtempSync(join(tmpdir(), 'credentials-')), 'store.json');

it('registers as a CredentialStore', () => {
  const report = inspectApplicationProviderPackageConformance({
    interface: 'CredentialStore',
    version: 'v1alpha1',
    implementation: fileCredentialStore(path),
    accepts: (value): value is FileCredentialStore => Reflect.get(Object(value), 'kind') === 'file-credential-store',
    register: registerFileCredentialStore,
    requiredGuarantees: ['credentialReferences'],
  });

  for (const check of report.checks) console.log(`${check.passed ? 'pass' : 'FAIL'}  ${check.name}`);
  expect(report.diagnostics).toEqual([]);
  expect(report.ok).toBe(true);
});

it('meets the CredentialStore contract', async () => {
  // Every call to createStore opens a new handle on the same file, as a restarted process would.
  const report = await inspectApplicationCredentialStoreConformance({
    name: 'file-credential-store',
    createStore: () => fileCredentialStore(path),
  });

  for (const check of report.checks) console.log(`${check.passed ? 'pass' : 'FAIL'}  ${check.id}  ${check.passed ? '' : check.message}`);
  expect(report.ok).toBe(true);
});
