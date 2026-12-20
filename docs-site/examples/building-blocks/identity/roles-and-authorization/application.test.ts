import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('declares the roles and grants the support inbox expects', () => {
  const graph = applicationGraphFor(application.composition);
  const authority = graph?.nodes.find(node => node.kind === 'authorityManifest');
  if (authority?.kind !== 'authorityManifest') throw new Error('The application declares no authority.');
  const roles = Object.fromEntries(authority.manifest.roles.map(role => [role.name, role.permissionIds.length]));
  expect(roles).toEqual({ agent: 1, 'support-lead': 2, 'support-admin': 1 });
  // One static grant each for the triage agent and the billing client.
  expect(authority.manifest.grants).toHaveLength(2);
  expect(authority.manifest.roleBootstraps).toHaveLength(1);
});
