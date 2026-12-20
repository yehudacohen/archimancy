// Neutral private artifacts and real SQLite only; no Docker/SQL or application credentials.
import { mkdtemp, readFile, rename, writeFile, chmod, link, symlink, unlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { createApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';
import { persistApplicationLocalPostgresOriginalCredentialCustody, assertApplicationLocalPostgresOriginalCredentialCustody } from '../src/local-postgres-credential-custody.js';
import { captureLocalNativePrivateFileSource } from '../src/local-protected-credential-source.js';
const token = 'a'.repeat(64), digest = 'sha256:' + 'b'.repeat(64);
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-original-artifacts-')));
  const identity = applicationAlchemyOperationalIdentity({ application: 'neutral-custody', name: 'development' });
  let lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'original' });
  const originalEpoch = lease.epoch;
  const artifacts = await createApplicationLocalPostgresArtifacts(join(root, 'artifacts'), 'archimancy_runtime', () => lease.assertCurrent());
  const resource = { implementationId: 'pg', context: 'inert', containerName: 'neutral-pg', volumeName: 'neutral-data',
    image: 'registry.invalid/postgres@sha256:' + 'c'.repeat(64), port: 24679, ...artifacts };
  await persistApplicationLocalPostgresOriginalCredentialCustody({ resource, lease, selectedPlanDigest: digest, token });
  const [key] = await lease.listRecordKeys('native-postgres/original-credential-custody-v1/'); if (!key) throw new Error('Missing original custody');
  return { root, resource, originalEpoch, key, get lease() { return lease; },
    async successor() { await lease.release(); lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'successor' }); },
    check: () => assertApplicationLocalPostgresOriginalCredentialCustody({ resource, lease, originalEpoch, selectedPlanDigest: digest, token }),
    cleanup: async () => { await lease.release(); await rm(root, { recursive: true, force: true }); } };
}
it('retains exact original byte/name/descriptor custody across an explicitly released successor without storing plaintext', async () => {
  const f = await fixture();
  try {
    const administrator = await readFile(f.resource.credentialFile, 'utf8');
    const runtime = await readFile(f.resource.runtimeBootstrap.credentialFile, 'utf8');
    const original = await f.lease.readRecord(f.key); expect(JSON.stringify(original)).not.toContain(administrator); expect(JSON.stringify(original)).not.toContain(runtime);
    await f.successor(); const ref = await f.check(); expect(ref.key).toBe(f.key); expect(ref.revision).toBe(1);
    expect(await f.lease.readRecord(f.key)).toEqual(original);
  } finally { await f.cleanup(); }
});
for (const mode of ['bytes', 'replacement', 'mode', 'hardlink', 'symlink', 'missing']) {
  it('refuses original file custody drift: ' + mode, async () => {
    const f = await fixture();
    try {
      await f.successor(); const path = f.resource.runtimeBootstrap.credentialFile;
      if (mode === 'bytes') await writeFile(path, 'different-neutral-password');
      if (mode === 'replacement') { const value = await readFile(path); await rename(path, path + '.old'); await writeFile(path, value, { mode: 0o600, flag: 'wx' }); }
      if (mode === 'mode') await chmod(path, 0o644);
      if (mode === 'hardlink') await link(path, path + '.alias');
      if (mode === 'symlink') { await rename(path, path + '.old'); await symlink(path + '.old', path); }
      if (mode === 'missing') await unlink(path);
      await expect(f.check()).rejects.toThrow();
    } finally { await f.cleanup(); }
  });
}
it('rejects a changed byte commitment even when a labelled read seam supplies matching current metadata', async () => {
  const f = await fixture();
  try {
    await f.successor(); await writeFile(f.resource.runtimeBootstrap.credentialFile, 'neutral-byte-change');
    const source = await captureLocalNativePrivateFileSource(f.resource.runtimeBootstrap.credentialFile, () => f.lease.assertCurrent());
    const record = await f.lease.readRecord(f.key);
    if (!record || !record.value || typeof record.value !== 'object' || !('files' in record.value) || !Array.isArray(record.value.files)) throw new Error('Missing fixture record');
    const entries = structuredClone(record.value.files); entries[1].identity = source.identity;
    const originalValue = record.value;
    const observationOnlyLease = { ...f.lease, readRecord: async (key: string) => key === f.key
      ? { ...record, value: { ...originalValue, files: entries } } : f.lease.readRecord(key) };
    await expect(assertApplicationLocalPostgresOriginalCredentialCustody({ resource: f.resource, lease: observationOnlyLease,
      originalEpoch: f.originalEpoch, selectedPlanDigest: digest, token })).rejects.toThrow('CUSTODY_INVALID');
  } finally { await f.cleanup(); }
});

// Models the crash window after custody persistence, before native effect-pending.
it.each([false, true])('revalidates an existing pre-effect seal without rewriting its original epoch (successor=%s)', async successor => {
  const f = await fixture();
  try {
    const before = await f.lease.readRecord(f.key);
    if (successor) await f.successor();
    await expect(persistApplicationLocalPostgresOriginalCredentialCustody({ resource: f.resource, lease: f.lease,
      selectedPlanDigest: digest, token })).resolves.toBe(f.originalEpoch);
    expect(await f.lease.readRecord(f.key)).toEqual(before);
    await f.check();
  } finally { await f.cleanup(); }
});
it.each(['bytes', 'plan', 'resource', 'token'])('does not replace an existing pre-effect seal after %s drift', async mode => {
  const f = await fixture();
  try {
    const before = await f.lease.readRecord(f.key); await f.successor();
    if (mode === 'bytes') await writeFile(f.resource.runtimeBootstrap.credentialFile, 'neutral-pre-effect-drift');
    await expect(persistApplicationLocalPostgresOriginalCredentialCustody({
      resource: mode === 'resource' ? { ...f.resource, port: f.resource.port + 1 } : f.resource, lease: f.lease,
      selectedPlanDigest: mode === 'plan' ? 'sha256:' + 'd'.repeat(64) : digest,
      token: mode === 'token' ? 'e'.repeat(64) : token })).rejects.toThrow('CUSTODY_INVALID');
    expect(await f.lease.readRecord(f.key)).toEqual(before);
  } finally { await f.cleanup(); }
});
