import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeArtifactInventory, resolveRetainedOutputBudgetBytes } from '../src/artifacts/storage.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('artifact storage inventory', () => {
  it('measures logical bytes and records duplicate-content opportunity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-inventory-')); roots.push(root);
    await mkdir(join(root, 'bundle'));
    await writeFile(join(root, 'bundle', 'handler.js'), 'same');
    await writeFile(join(root, 'bundle', 'copy.js'), 'same');
    await writeFile(join(root, 'bundle', 'handler.js.map'), 'map');
    const inventory = await writeArtifactInventory(root, { retainedOutputBudgetBytes: 100 });
    expect(inventory.logicalBytes).toBe(11);
    expect(inventory.allocatedBytes).toBeGreaterThanOrEqual(inventory.logicalBytes);
    expect(inventory.duplicateContentOpportunityBytes).toBe(4);
    expect(inventory.retention).toBe('retained');
    expect(inventory.duplicateGroups).toHaveLength(1);
    expect(inventory.entries.find((entry) => entry.path === 'bundle/copy.js')?.class).toBe('deploy/runtime-required');
    expect(JSON.parse(await readFile(join(root, 'artifact-inventory.json'), 'utf8')).apiVersion).toBe('archimancy.artifactInventory/v1alpha1');
  });

  it('records ephemeral output without applying the retained-publication budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-ephemeral-')); roots.push(root);
    await writeFile(join(root, 'qualification.bin'), '123456');
    const inventory = await writeArtifactInventory(root, { retention: 'ephemeral', retainedOutputBudgetBytes: 1 });
    expect(inventory.logicalBytes).toBe(6);
    expect(inventory.retainedBudgetBytes).toBe(1);
    expect(inventory.retention).toBe('ephemeral');
    expect(inventory.entries).toEqual([
      expect.objectContaining({ path: 'qualification.bin', retention: 'ephemeral' }),
    ]);
  });

  it('rejects changing an inventoried output identity from ephemeral to retained', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-retention-')); roots.push(root);
    await writeFile(join(root, 'qualification.bin'), '123456');
    await writeArtifactInventory(root, { retention: 'ephemeral', retainedOutputBudgetBytes: 1 });
    await expect(writeArtifactInventory(root, { retention: 'retained', retainedOutputBudgetBytes: 100 })).rejects.toThrow('ARTIFACT_RETENTION_CHANGE_REJECTED');
    expect(JSON.parse(await readFile(join(root, 'artifact-inventory.json'), 'utf8')).retention).toBe('ephemeral');
  });

  it('treats a pre-lifecycle inventory as retained and permits retained re-inventory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-legacy-retained-')); roots.push(root);
    await writeFile(join(root, 'deployable.bin'), '123456');
    await writeFile(join(root, 'artifact-inventory.json'), JSON.stringify({
      apiVersion: 'archimancy.artifactInventory/v1alpha1',
      root: '.',
      includesReceipt: false,
      entries: [{ path: 'deployable.bin', retention: 'retained' }],
    }));
    const inventory = await writeArtifactInventory(root, { retainedOutputBudgetBytes: 100 });
    expect(inventory.retention).toBe('retained');
  });

  it('rejects unsupported output retention before writing an inventory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-retention-')); roots.push(root);
    await writeFile(join(root, 'qualification.bin'), '123456');
    // typecast: exercise runtime validation for JavaScript callers outside the TypeScript contract.
    await expect(writeArtifactInventory(root, { retention: 'unsupported' as 'retained' })).rejects.toThrow('Unsupported artifact output retention');
    expect(await readFile(join(root, 'artifact-inventory.json')).catch(() => undefined)).toBeUndefined();
  });

  it('rejects a symlink supplied as an existing inventory identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-inventory-link-')); roots.push(root);
    const outside = await mkdtemp(join(tmpdir(), 'archimancy-artifact-inventory-target-')); roots.push(outside);
    await writeFile(join(outside, 'inventory.json'), '{"apiVersion":"archimancy.artifactInventory/v1alpha1","retention":"ephemeral"}');
    await symlink(join(outside, 'inventory.json'), join(root, 'artifact-inventory.json'));
    await expect(writeArtifactInventory(root, { retention: 'ephemeral' })).rejects.toThrow('ARTIFACT_SYMLINK_REJECTED');
  });

  it('rejects symlinks and measures before writing a receipt on budget exceedance', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-safety-')); roots.push(root);
    const outside = await mkdtemp(join(tmpdir(), 'archimancy-artifact-outside-')); roots.push(outside);
    await writeFile(join(outside, 'secret'), 'outside');
    await symlink(join(outside, 'secret'), join(root, 'outside-link'));
    await expect(writeArtifactInventory(root)).rejects.toThrow('ARTIFACT_SYMLINK_REJECTED');
    await rm(join(root, 'outside-link'));
    await writeFile(join(root, 'large.bin'), '123456');
    await expect(writeArtifactInventory(root, { retainedOutputBudgetBytes: 1 })).rejects.toThrow('ARTIFACT_RETENTION_BUDGET_EXCEEDED');
    expect(await readFile(join(root, 'artifact-inventory.json')).catch(() => undefined)).toBeUndefined();
  });

  it('rejects a symlink supplied as the inventory root before canonicalization', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-artifact-root-')); roots.push(root);
    const target = await mkdtemp(join(tmpdir(), 'archimancy-artifact-target-')); roots.push(target);
    await symlink(target, join(root, 'root-link'));
    await expect(writeArtifactInventory(join(root, 'root-link'))).rejects.toThrow('ARTIFACT_SYMLINK_REJECTED');
  });
});


it('resolves finite retained budget policy with the existing default and rejects invalid byte counts', () => {
  expect(resolveRetainedOutputBudgetBytes()).toBe(700 * 1024 * 1024);
  expect(resolveRetainedOutputBudgetBytes(0)).toBe(0);
  expect(resolveRetainedOutputBudgetBytes(2 * 1024 * 1024 * 1024)).toBe(2 * 1024 * 1024 * 1024);
  for (const value of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => resolveRetainedOutputBudgetBytes(value)).toThrow('Invalid retained artifact budget');
  }
});
