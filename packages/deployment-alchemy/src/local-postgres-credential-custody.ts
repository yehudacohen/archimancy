import { createHash, createHmac } from 'node:crypto';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import type { ApplicationLocalPostgresResourceInput } from './local-postgres-resources.js';
import { captureLocalNativePrivateFileSource, readLocalNativePrivateFileSource } from './local-protected-credential-source.js';

const prefix = 'native-postgres/original-credential-custody-v1/';
const keyFor = (id: string) => prefix + createHash('sha256').update(id).digest('hex');
const fail = (): never => { throw new Error('LOCAL_POSTGRES_ORIGINAL_CREDENTIAL_CUSTODY_INVALID'); };
const files = (resource: ApplicationLocalPostgresResourceInput) => {
  if (!resource.runtimeBootstrap) return fail();
  return [resource.credentialFile, resource.runtimeBootstrap.credentialFile, resource.runtimeBootstrap.scriptFile];
};
/** A reopen proves the original credentials of this exact retained resource. They belong to the resource, not
 * to a program revision: the producing revision recorded in the custody is its own, and a reopening revision may
 * differ from it. */
export async function assertRetainedApplicationLocalPostgresCredentials(
  input: Omit<Parameters<typeof assertApplicationLocalPostgresOriginalCredentialCustody>[0], 'originalEpoch' | 'selectedPlanDigest'>,
  stoppedEpoch: number,
): Promise<void> {
  await input.lease.assertCurrent();
  const record = await input.lease.readRecord(keyFor(input.resource.implementationId));
  const value = record?.value && typeof record.value === 'object' ? record.value : undefined;
  const epoch: unknown = value ? Reflect.get(value, 'epoch') : undefined;
  const selectedPlanDigest: unknown = value ? Reflect.get(value, 'selectedPlanDigest') : undefined;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1 || epoch > stoppedEpoch
    || typeof selectedPlanDigest !== 'string') return fail();
  await assertApplicationLocalPostgresOriginalCredentialCustody({ ...input, originalEpoch: epoch, selectedPlanDigest });
}
async function observe(resource: ApplicationLocalPostgresResourceInput, token: string, current: () => Promise<void>) {
  if (!/^[a-f0-9]{64}$/u.test(token)) return fail();
  const entries = [];
  for (const [index, path] of files(resource).entries()) {
    const source = await captureLocalNativePrivateFileSource(path, current);
    const value = await readLocalNativePrivateFileSource(source, current);
    const commitment = 'sha256:' + createHmac('sha256', token).update('archimancy.original-postgres-artifacts/v1').update('\0')
      .update(resource.implementationId).update('\0').update(String(index)).update('\0').update(value).digest('hex');
    entries.push({ identity: source.identity, commitment });
  }
  await current(); return entries;
}
/** Original producer only, before initial Docker effects. Commitments remain in private operational state. */
export async function persistApplicationLocalPostgresOriginalCredentialCustody(input: {
  readonly resource: ApplicationLocalPostgresResourceInput; readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  readonly selectedPlanDigest: string; readonly token: string;
}): Promise<number> {
  const { lease, resource } = input, key = keyFor(resource.implementationId);
  await lease.assertCurrent(); const existing = await lease.readRecord(key);
  if (existing) {
    const originalEpoch: unknown = existing.value && typeof existing.value === 'object'
      ? Object.getOwnPropertyDescriptor(existing.value, 'epoch')?.value : undefined;
    if (typeof originalEpoch !== 'number' || !Number.isSafeInteger(originalEpoch) || originalEpoch < 1 || originalEpoch > lease.epoch) return fail();
    // A pre-effect retry preserves the original producer epoch and record. It
    // revalidates every original field/file; this is not a new admission grant.
    await assertApplicationLocalPostgresOriginalCredentialCustody({ ...input, originalEpoch });
    await lease.assertCurrent(); return originalEpoch;
  }
  const value = { apiVersion: 'archimancy.originalPostgresCredentialCustody/v1alpha1', epoch: lease.epoch,
    identityDigest: lease.identity.digest, implementationId: resource.implementationId,
    selectedPlanDigest: input.selectedPlanDigest, resourceDigest: digestApplicationDeploymentValue(resource),
    files: await observe(resource, input.token, () => lease.assertCurrent()) };
  await lease.assertCurrent(); await lease.commitRecord({ key, expectedRevision: 0, value }); await lease.assertCurrent(); return lease.epoch;
}
/** Re-capture nominal descriptor/name custody, never brand persisted JSON or regenerate a credential. */
export async function assertApplicationLocalPostgresOriginalCredentialCustody(input: {
  readonly resource: ApplicationLocalPostgresResourceInput; readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  readonly originalEpoch: number; readonly selectedPlanDigest: string; readonly token: string;
}): Promise<{ readonly key: string; readonly revision: number; readonly digest: string }> {
  const { lease, resource } = input, key = keyFor(resource.implementationId);
  await lease.assertCurrent(); const row = await lease.readRecord(key);
  if (row?.revision !== 1 || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) return fail();
  const value = row.value, descriptors = Object.getOwnPropertyDescriptors(value);
  const expected = ['apiVersion','epoch','identityDigest','implementationId','selectedPlanDigest','resourceDigest','files'];
  if (Reflect.ownKeys(value).length !== expected.length || expected.some(key => !descriptors[key]
    || !Object.hasOwn(descriptors[key], 'value') || descriptors[key]?.enumerable !== true)
    || Reflect.get(value,'apiVersion') !== 'archimancy.originalPostgresCredentialCustody/v1alpha1'
    || Reflect.get(value,'epoch') !== input.originalEpoch || Reflect.get(value,'identityDigest') !== lease.identity.digest
    || Reflect.get(value,'implementationId') !== resource.implementationId || Reflect.get(value,'selectedPlanDigest') !== input.selectedPlanDigest
    || Reflect.get(value,'resourceDigest') !== digestApplicationDeploymentValue(resource)) return fail();
  const observed = await observe(resource, input.token, () => lease.assertCurrent());
  if (digestApplicationDeploymentValue(Reflect.get(value,'files')) !== digestApplicationDeploymentValue(observed)) return fail();
  const digest = digestApplicationDeploymentValue(value);
  await lease.assertCurrent(); const checked = await lease.readRecord(key);
  if (!checked || checked.revision !== row.revision || digestApplicationDeploymentValue(checked.value) !== digest) return fail();
  await lease.assertCurrent(); return Object.freeze({ key, revision: row.revision, digest });
}
