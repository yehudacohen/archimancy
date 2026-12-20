import type { ApplicationOperationDescriptor, ApplicationStaticAuthorityManifest } from '@archimancy/core';
import type { PublicInvocationNativeChildPolicy } from '../src/public-invocation-native-child.js';

/** Neutral policy DATA only; no current permission, native execution or issuer. */
export function publicNativeChildFixture(): PublicInvocationNativeChildPolicy {
  return { operationId: 'archimancy://models/Neutral/operations/create', operationVersion: 'child-1',
    authorityManifestRevision: `sha256:${'d'.repeat(64)}`,
    permission: { id: 'permission:neutral:public-create-0:bounded', name: 'public-create-0',
      operationIds: ['archimancy://models/Neutral/operations/create'], scope: { kind: 'all' }, grantable: false },
    operationScope: { kind: 'all' } };
}
export function publicNativeChildOperation(): ApplicationOperationDescriptor {
  const child = publicNativeChildFixture(), digest = `sha256:${'9'.repeat(64)}`;
  return { apiVersion: 'archimancy.operation/v1alpha1', id: child.operationId, version: child.operationVersion,
    name: 'create', kind: 'model.create', input: { digest, schema: {} }, output: { digest, schema: {} }, errors: {},
    target: { model: 'Neutral', identity: { digest, schema: {} } },
    authority: { classification: 'assigned', grantable: false, delegable: false,
      checks: ['admission', 'execution', 'pre-commit'], defaultScope: child.operationScope },
    transports: [{ id: 'neutral.create.http', transport: 'http' }], placement: { nodeId: 'handler.neutral.create', runtime: 'command-processor' } };
}
export function publicNativeChildManifest(application: string): ApplicationStaticAuthorityManifest {
  const child = publicNativeChildFixture();
  return { apiVersion: 'archimancy.authorityManifest/v1alpha1', application, revision: child.authorityManifestRevision,
    identities: [], permissions: [child.permission], roles: [], grants: [], roleBootstraps: [], outcomes: [] };
}
