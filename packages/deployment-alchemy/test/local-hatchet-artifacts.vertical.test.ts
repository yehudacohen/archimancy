import { lstat, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { captureLocalRetainedProviderCredentials } from '../src/local-application-stop-custody.js';
import { applicationLocalHatchetStartupScript, createApplicationLocalHatchetArtifacts,
  isApplicationLocalHatchetCredentialCapability, readApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';

import { withLocalHatchetArtifactFixture as fixture, completeSyntheticLocalHatchetBootstrap as syntheticBootstrap } from './fixtures/local-hatchet-private-artifacts.js';

it('refuses partial bootstrap and repeated fresh creation without repairing private files', async () => fixture(async input => {
  const artifacts = await createApplicationLocalHatchetArtifacts(input, async () => {});
  const original = await readFile(artifacts.databasePasswordFile, 'utf8');
  await expect(readApplicationLocalHatchetArtifacts(input, async () => {})).rejects.toThrow('NO_REGENERATION');
  await writeFile(artifacts.bootstrapStateFile, 'minting\n');
  await expect(readApplicationLocalHatchetArtifacts(input, async () => {})).rejects.toThrow('NO_REGENERATION');
  await expect(createApplicationLocalHatchetArtifacts(input, async () => {})).rejects.toThrow('PRESERVE_OUTCOME');
  expect(await readFile(artifacts.databasePasswordFile, 'utf8')).toBe(original);
  expect(await readFile(artifacts.bootstrapStateFile, 'utf8')).toBe('minting\n');
}));

it('issues only private credential methods and refuses any retained config/token change', async () => fixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {});
  const token = await syntheticBootstrap(input);
  const original = await readApplicationLocalHatchetArtifacts(input, async () => {});
  expect(isApplicationLocalHatchetCredentialCapability(original)).toBe(true);
  expect(isApplicationLocalHatchetCredentialCapability({ ...original })).toBe(false);
  expect(original.credentials().token).toBe(token);
  expect(JSON.stringify(original)).not.toContain(token);
  expect(JSON.stringify(original)).not.toContain(original.credentials().databasePassword);
  const retained = await readApplicationLocalHatchetArtifacts(input, async () => {}, original);
  expect(retained.directoryIdentity).toBe(original.directoryIdentity);
  const capture = (capability: typeof original) =>
    captureLocalRetainedProviderCredentials(new Map(), new Map([['neutral-workflow', capability]]), 'a'.repeat(64));
  const custody = capture(original);
  expect(capture(retained)).toEqual(custody);
  expect(JSON.stringify(custody)).not.toContain(token);
  expect(() => capture({ ...original })).toThrow('LOCAL_HATCHET_STOP_CREDENTIAL_CUSTODY_UNAVAILABLE');
  const serverFile = original.artifacts.serverConfigFile;
  const server = JSON.parse(await readFile(serverFile, 'utf8'));
  server.runtime.healthcheck = false;
  await writeFile(serverFile, JSON.stringify(server));
  await expect(readApplicationLocalHatchetArtifacts(input, async () => {}, original)).rejects.toThrow('NO_REGENERATION');
  expect(capture(await readApplicationLocalHatchetArtifacts(input, async () => {}))).not.toEqual(custody);
}));

it('rejects missing snapshot components, foreign symlinks and expired retained tokens without reminting', async () => fixture(async input => {
  const artifacts = await createApplicationLocalHatchetArtifacts(input, async () => {});
  await syntheticBootstrap(input);
  const original = await readApplicationLocalHatchetArtifacts(input, async () => {});
  await rm(artifacts.workerTokenFile);
  await expect(readApplicationLocalHatchetArtifacts(input, async () => {}, original)).rejects.toThrow('NO_REGENERATION');
  const foreign = join(input.directory, 'foreign');
  await writeFile(foreign, 'foreign-bytes', { flag: 'wx', mode: 0o600 });
  await symlink(foreign, artifacts.workerTokenFile);
  await expect(readApplicationLocalHatchetArtifacts(input, async () => {}, original)).rejects.toThrow('NO_REGENERATION');
  expect(await readFile(foreign, 'utf8')).toBe('foreign-bytes');
  await rm(artifacts.workerTokenFile);
  const expired = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 1 })).toString('base64url');
  await writeFile(artifacts.workerTokenFile, `e30.${expired}.fixture`, { mode: 0o600, flag: 'wx' });
  await expect(readApplicationLocalHatchetArtifacts(input, async () => {})).rejects.toThrow('NO_REGENERATION');
  expect(await readFile(artifacts.workerTokenFile, 'utf8')).toBe(`e30.${expired}.fixture`);
}));

it('uses pinned CLI boundaries, captures mint output privately, and skips generation on retained complete', () => {
  const source = applicationLocalHatchetStartupScript({ directory: '/private/inert/engine', databaseHost: 'engine-database',
    databaseName: 'hatchet', databaseUser: 'hatchet', tenantId: '707d0855-80ab-4e1f-a156-f1c4546cbf52',
    apiOrigin: 'http://127.0.0.1:38888', grpcHostPort: '127.0.0.1:37070', tokenLifetimeSeconds: 3600,
    databasePool: { max: 2, queueMax: 2, ddlMax: 1 } });
  expect(source).toContain('./hatchet-migrate >/dev/null 2>&1');
  expect(source).not.toContain('./hatchet-migrate --config');
  expect(source).toContain('--expiresIn 3600s > /config/worker-token 2>/config/token-create.log');
  expect(source.indexOf('= "--reopen"')).toBeLessThan(source.indexOf('  prepared)'));
  expect(source).toContain('[ "$phase" != complete ]');
  const retainedBranch = source.slice(source.indexOf('  complete)'), source.indexOf('  *)'));
  expect(retainedBranch).not.toContain('quickstart');
  expect(retainedBranch).not.toContain('token create');
  expect(source).toContain('SERVER_INTERNAL_CLIENT_INTERNAL_GRPC_BROADCAST_ADDRESS=127.0.0.1:7070');
  expect(source).toContain('unset DATABASE_POSTGRES_PASSWORD ADMIN_PASSWORD DATABASE_URL\nexec ./hatchet-lite --config /config');
});

it('binds session cookies to the selected loopback origin before issuing a credential', async () => fixture(async input => {
  const artifacts = await createApplicationLocalHatchetArtifacts(input, async () => {});
  await syntheticBootstrap(input);
  const initial = JSON.parse(await readFile(artifacts.serverConfigFile, 'utf8'));
  expect(initial.auth.cookie).toMatchObject({ domain: '127.0.0.1', insecure: true });
  for (const patch of [{ domain: 'foreign.example' }, { insecure: false }]) {
    const changed = structuredClone(initial);
    Object.assign(changed.auth.cookie, patch);
    await writeFile(artifacts.serverConfigFile, JSON.stringify(changed));
    await expect(readApplicationLocalHatchetArtifacts(input, async () => {})).rejects.toThrow('NO_REGENERATION');
  }
}));

it('captures creation and retained read inputs before awaited currentness callbacks', async () => fixture(async input => {
  const foreign = input.directory + '-foreign';
  const mutable = { ...input, databasePool: { ...input.databasePool } };
  const mutate = async () => {
    mutable.directory = foreign; mutable.apiOrigin = 'http://127.0.0.1:39999'; mutable.databasePool.max = 999;
  };
  const artifacts = await createApplicationLocalHatchetArtifacts(mutable, mutate);
  expect(artifacts.directory).toBe(input.directory);
  expect(await lstat(foreign).catch(cause => cause.code)).toBe('ENOENT');
  const database = JSON.parse(await readFile(artifacts.databaseConfigFile, 'utf8'));
  expect(database.maxConns).toBe(input.databasePool.max);
  await syntheticBootstrap(input);
  Object.assign(mutable, input, { databasePool: { ...input.databasePool } });
  const read = await readApplicationLocalHatchetArtifacts(mutable, mutate);
  expect(read.artifacts.directory).toBe(input.directory);
  expect(read.credentials().tenantId).toBe(input.tenantId);
}));
