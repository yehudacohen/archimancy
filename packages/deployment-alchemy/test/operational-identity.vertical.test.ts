import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyLease } from '../src/lease.js';
import { withApplicationAlchemyDeploymentLease, withDeploymentLease } from '../src/deployment-lease.js';

it('derives operational state identity without provider, profile, cluster or installation inputs', () => {
  const input = { application: 'notes', name: 'production-us' };
  const first = applicationAlchemyOperationalIdentity(input);
  expect(applicationAlchemyOperationalIdentity(JSON.parse(JSON.stringify(input)))).toEqual(first);
  expect(first.key).toMatch(/^archimancy-deployment-[a-f0-9]{64}$/u);
  expect(Object.isFrozen(first)).toBe(true);
  expect(first).not.toHaveProperty('profile');
  expect(first).not.toHaveProperty('strategy');
  expect(first).not.toHaveProperty('connection');
  expect(applicationAlchemyOperationalIdentity({ ...input, name: 'production-eu' }).key).not.toBe(first.key);
  expect(applicationAlchemyOperationalIdentity({ ...input, application: 'other' }).key).not.toBe(first.key);
});

it('distinguishes delimiter-containing names and rejects noncanonical names', () => {
  const first = applicationAlchemyOperationalIdentity({ application: 'a|b', name: 'c' });
  const second = applicationAlchemyOperationalIdentity({ application: 'a', name: 'b|c' });
  expect(first.key).not.toBe(second.key);
  for (const name of ['', ' spaced', 'spaced ', 'line\nbreak', 'null\0byte']) {
    expect(() => applicationAlchemyOperationalIdentity({ application: 'notes', name })).toThrow('canonical names');
  }
});

it('reuses the existing operation-wide lease for an operational deployment and rejects another writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operational-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  let nested = false;
  try {
    await withApplicationAlchemyDeploymentLease({ stateRoot: root, owner: 'original', leaseTtlMs: 2000 }, identity, async lease => {
      expect(lease.identity.name).toBe('development');
      await withDeploymentLease({ stateRoot: root, lease }, identity, async () => { nested = true; });
      await expect(acquireApplicationAlchemyLease(root, applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' }), {
        owner: 'competitor', ttlMs: 2000, acquireTimeoutMs: 30, retryIntervalMs: 5,
      })).rejects.toThrow('locked by original');
      const different = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'other' });
      await expect(withDeploymentLease({ stateRoot: root, lease }, different, async () => undefined))
        .rejects.toThrow('cannot authorize deployment');
    });
    expect(nested).toBe(true);
    const next = await acquireApplicationAlchemyLease(root, identity, { owner: 'next' });
    await next.release();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects unsafe lease identity before creating state files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-invalid-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  try {
    for (const invalid of [{ ...identity, key: '../foreign' }, { ...identity, digest: 'partial' }]) {
      await expect(acquireApplicationAlchemyLease(root, invalid, { owner: 'writer' })).rejects.toThrow('path-safe');
    }
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not renew expired authority or admit a successor before truthful retirement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-expired-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  let now = 1000;
  try {
    const original = await acquireApplicationAlchemyLease(root, identity, { owner: 'original', ttlMs: 100, now: () => now });
    const path = join(root, 'leases', `${identity.key}.json`);
    const before = await readFile(path, 'utf8');
    now = 1100;
    await expect(original.heartbeat()).rejects.toThrow('expired');
    expect(await readFile(path, 'utf8')).toBe(before);
    await expect(acquireApplicationAlchemyLease(root, identity, {
      owner: 'successor', ttlMs: 100, now: () => now,
    })).rejects.toThrow('unresolved in-flight work');
    await original.release();
    const successor = await acquireApplicationAlchemyLease(root, identity, {
      owner: 'successor', ttlMs: 100, now: () => now,
    });
    await successor.release();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not treat malformed persisted expiry as permission to take over', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-corrupt-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  try {
    await acquireApplicationAlchemyLease(root, identity, { owner: 'original' });
    const path = join(root, 'leases', `${identity.key}.json`);
    const record = JSON.parse(await readFile(path, 'utf8'));
    record.expiresAt = 'not-a-time';
    const corrupt = JSON.stringify(record);
    await writeFile(path, corrupt);
    await expect(acquireApplicationAlchemyLease(root, identity, { owner: 'successor' })).rejects.toThrow('corrupt');
    expect(await readFile(path, 'utf8')).toBe(corrupt);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains the same in-flight fence when the lease file is absent and retires it through its owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-inflight-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  try {
    const owner = await acquireApplicationAlchemyLease(root, identity, { owner: 'original' });
    const path = join(root, 'leases', `${identity.key}.json`);
    const fence = await readFile(`${path}.inflight`, 'utf8');
    // Model interruption between the owner's two retirement writes.
    await rm(path);
    await expect(acquireApplicationAlchemyLease(root, identity, { owner: 'successor' }))
      .rejects.toThrow('unresolved in-flight work');
    expect(await readFile(`${path}.inflight`, 'utf8')).toBe(fence);
    await owner.release();
    const successor = await acquireApplicationAlchemyLease(root, identity, { owner: 'successor' });
    await successor.release();
    expect(await readdir(join(root, 'leases'))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('joins an outstanding heartbeat before removing the same lease fence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-joined-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  try {
    const owner = await acquireApplicationAlchemyLease(root, identity, { owner: 'original' });
    await Promise.all([owner.heartbeat(), owner.release()]);
    expect(await readdir(join(root, 'leases'))).toEqual([]);
    await expect(owner.heartbeat()).rejects.toThrow('released');
    const successor = await acquireApplicationAlchemyLease(root, identity, { owner: 'successor' });
    await successor.release();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses corrupt in-flight evidence without rewriting the lease or fence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-corrupt-inflight-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  try {
    await acquireApplicationAlchemyLease(root, identity, { owner: 'original' });
    const path = join(root, 'leases', `${identity.key}.json`);
    const lease = await readFile(path, 'utf8');
    const corrupt = '{"version":1}';
    await writeFile(`${path}.inflight`, corrupt);
    await expect(acquireApplicationAlchemyLease(root, identity, { owner: 'successor' })).rejects.toThrow('corrupt');
    expect(await readFile(path, 'utf8')).toBe(lease);
    expect(await readFile(`${path}.inflight`, 'utf8')).toBe(corrupt);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses nonregular and symlink in-flight records before creating another lease', async () => {
  for (const kind of ['directory', 'symlink']) {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-nonregular-inflight-lease-'));
    const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
    try {
      const directory = join(root, 'leases');
      await mkdir(directory);
      const path = join(directory, `${identity.key}.json`);
      const fencePath = `${path}.inflight`;
      if (kind === 'directory') {
        await mkdir(fencePath);
      } else {
        const target = join(root, 'fixture-record.json');
        await writeFile(target, '{}');
        await symlink(target, fencePath);
      }
      await expect(acquireApplicationAlchemyLease(root, identity, { owner: 'successor' })).rejects.toThrow('corrupt');
      await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

it('does not infer retirement from an expired legacy lease without in-flight provenance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-legacy-expired-lease-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'notes', name: 'development' });
  try {
    const directory = join(root, 'leases');
    await mkdir(directory);
    const path = join(directory, `${identity.key}.json`);
    const legacy = JSON.stringify({
      version: 1, stackKey: identity.key, identityDigest: identity.digest,
      owner: 'legacy-owner', token: 'legacy-token',
      acquiredAt: new Date(1000).toISOString(), expiresAt: new Date(1100).toISOString(),
    });
    await writeFile(path, legacy);
    await expect(acquireApplicationAlchemyLease(root, identity, {
      owner: 'successor', now: () => 1200,
    })).rejects.toThrow('physical retirement is unproven');
    expect(await readFile(path, 'utf8')).toBe(legacy);
    expect(await readdir(directory)).toEqual([`${identity.key}.json`]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
