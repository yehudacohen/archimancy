import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import type { ApplicationDeploymentEvidenceReceipt } from '@archimancy/operations';
import { applicationOperatorIdentity, publishApplicationDeploymentReceipt } from '../src/application-operator-authority-command.js';

describe('application operator identity', () => {
  const options = {
    issuer: 'https://identity.example.test/',
    subject: 'operator-subject',
    reason: 'initial bootstrap',
  };

  it('uses one canonical URL issuer and identity digest across operator actions', () => {
    const canonical = applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test' });
    const slash = applicationOperatorIdentity(options);
    expect(slash).toEqual(canonical);
    expect(slash.issuer).toBe('https://identity.example.test');
    expect(applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test/team/' }).issuer)
      .toBe('https://identity.example.test/team');
  });

  it('preserves exact opaque issuers and rejects ambiguous URL issuers', () => {
    expect(applicationOperatorIdentity({ ...options, issuer: 'provider:realm/' }).issuer).toBe('provider:realm/');
    expect(() => applicationOperatorIdentity({ ...options, issuer: 'https://user@identity.example.test/' }))
      .toThrow('must not contain credentials');
    expect(() => applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test/?tenant=a' }))
      .toThrow('must not contain credentials');
    expect(() => applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test/#fragment' }))
      .toThrow('must not contain credentials');
  });
});

describe('application operator deployment evidence', () => {
  it('treats an unavailable first-deployment authority store as absent evidence, not deployment failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-operator-evidence-'));
    // typecast: this negative-path fixture reaches the missing store before receipt fields are read.
    const receipt = {
      apiVersion: 'archimancy.deploymentEvidence/v1alpha1',
      kind: 'ApplicationDeploymentEvidenceReceipt',
    } as ApplicationDeploymentEvidenceReceipt;

    await expect(publishApplicationDeploymentReceipt(
      receipt,
      '.archimancy/deploy',
      { cwd: root, stdout() {} },
      { context: 'fresh-cluster', installationSpec: {} },
    )).resolves.toBe(false);
  });
});
