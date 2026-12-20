import { app, applicationGraphFor } from '@archimancy/archimancy';
import * as core from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import {
  captureDiscoveredApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority,
  selectedApplicationAssemblyProviderAuthorities,
  selectedApplicationAssemblyProviderAuthority,
} from '../src/application-profile-authority.js';

function fixture(countCanonicalReads = true) {
  const authored = applicationGraphFor(app('binding-batch-proof').composition);
  if (!authored) throw Error('NEUTRAL_GRAPH_MISSING');
  const source = { ...authored }, selected = { ...authored };
  let reads = 0;
  // Canonicalization permits enumerable getters. Count whole-graph reproofs,
  // without replacing the canonicalizer or the private authority registry.
  if (countCanonicalReads) {
    Object.defineProperty(selected, 'neutralProofCounter', { enumerable: true, get() { reads++; return 'unchanged'; } });
  }
  captureDiscoveredApplicationProfileAuthority(source);
  const bindings = Array.from({ length: 38 }, (_, index) => ({ providerNodeId: `provider.${index}`, bindingId: `binding.${index}`,
    implementationId: `implementation.${index}`, profileDigest: `sha256:${'a'.repeat(64)}`, configurationDigest: `sha256:${'b'.repeat(64)}` }));
  expect(inheritSelectedApplicationAssemblyProfileAuthority(source, selected, 'local', ['local'], bindings)).toBe(true);
  reads = 0;
  return { source, selected, bindings, reads: () => reads, reset() { reads = 0; } };
}

it('reuses the exact comparison for unchanged plain data and reserializes a changed descendant', () => {
  const serialize = vi.spyOn(core, 'canonicalJsonV1String');
  try {
    const f = fixture(false);
    const id = f.bindings[0]?.providerNodeId ?? '';
    serialize.mockClear();
    expect(selectedApplicationAssemblyProviderAuthority(f.selected, id)).toEqual(f.bindings[0]);
    expect(selectedApplicationAssemblyProviderAuthority(f.selected, id)).toEqual(f.bindings[0]);
    expect(serialize).not.toHaveBeenCalled();
    // Replacing with equal data still gives the same strict canonical result.
    const metadata = f.selected.metadata;
    Object.defineProperty(f.selected, 'metadata', { value: { ...metadata } });
    expect(selectedApplicationAssemblyProviderAuthority(f.selected, id)).toEqual(f.bindings[0]);
    expect(serialize).toHaveBeenCalledTimes(1);
    Object.defineProperty(f.selected.metadata, 'name', { value: 'changed' });
    expect(selectedApplicationAssemblyProviderAuthority(f.selected, id)).toBeUndefined();
    expect(serialize).toHaveBeenCalledTimes(2);
  } finally { serialize.mockRestore(); }
});

it('reads the same 38 private bindings with one exact graph proof instead of 38', () => {
  const f = fixture(), ids = f.bindings.map(binding => binding.providerNodeId);
  const singular = ids.map(id => selectedApplicationAssemblyProviderAuthority(f.selected, id));
  expect(f.reads()).toBe(38); f.reset();
  const batch = selectedApplicationAssemblyProviderAuthorities(f.selected, ids);
  expect(batch).toEqual(singular); expect(f.reads()).toBe(1);
  expect(Object.isFrozen(batch)).toBe(true); expect(batch.every(Object.isFrozen)).toBe(true);
  expect(selectedApplicationAssemblyProviderAuthorities(f.selected, ['provider.absent'])).toEqual([]);
});

it('rechecks mutations on every batch and gives copied graphs no authority', () => {
  const f = fixture(), ids = f.bindings.map(binding => binding.providerNodeId);
  expect(selectedApplicationAssemblyProviderAuthorities(f.selected, ids)).toHaveLength(38);
  Object.defineProperty(f.selected, 'metadata', { value: { ...f.selected.metadata, labels: { changed: 'true' } } });
  expect(selectedApplicationAssemblyProviderAuthorities(f.selected, ids)).toEqual([]);
  expect(selectedApplicationAssemblyProviderAuthorities({ ...f.selected }, ids)).toEqual([]);
  expect(selectedApplicationAssemblyProviderAuthorities(f.source, ids)).toEqual([]);
});

it('consumes caller-controlled input hooks before the graph proof, never after', () => {
  const f = fixture(); let hooks = 0;
  const ids = new Proxy(['provider.0'], { get(target, key, receiver) {
    if (key === '0') {
      hooks++;
      Object.defineProperty(f.selected, 'metadata', { value: { ...f.selected.metadata, labels: { changed: 'by-input-hook' } } });
    }
    return Reflect.get(target, key, receiver);
  } });
  expect(selectedApplicationAssemblyProviderAuthorities(f.selected, ids)).toEqual([]);
  expect(hooks).toBe(1);
});
