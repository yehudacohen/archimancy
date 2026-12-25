import { resolveApplicationParameterDocument, splitApplicationParameterDocument } from '@archimancy/deployment-contract';
import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAwsParameterStoreApi,
  deleteApplicationAwsParameterDocument,
  reconcileApplicationAwsParameterDocument,
  shouldReplaceApplicationAwsSsmParameter,
} from '../src/aws-parameter-document.js';

/** An in-memory parameter store with SSM's standard-tier value limit and per-parameter versions. */
function parameterStore(limitBytes = 4096) {
  const history = new Map<string, string[]>();
  const writes: string[] = [];
  const api: ApplicationAwsParameterStoreApi = {
    read: name => Effect.sync(() => {
      const versions = history.get(name);
      return versions ? { value: versions.at(-1) ?? '', version: versions.length } : undefined;
    }),
    write: (name, value) => Effect.suspend(() => {
      if (Buffer.byteLength(value, 'utf8') > limitBytes) return Effect.fail(new Error(`${name} is over the ${limitBytes}-byte limit`));
      const versions = history.get(name) ?? [];
      versions.push(value);
      history.set(name, versions);
      writes.push(name);
      return Effect.succeed(versions.length);
    }),
    remove: names => Effect.sync(() => {
      for (const name of names) history.delete(name);
    }),
  };
  const readSelector = async (selector: string) => {
    const separator = selector.lastIndexOf(':');
    const value = history.get(selector.slice(0, separator))?.[Number(selector.slice(separator + 1)) - 1];
    if (value === undefined) throw new Error(`no ${selector}`);
    return value;
  };
  return { api, history, writes, readSelector };
}

/** A neutral document well over the 8 KB advanced-tier limit, with multi-byte text. */
function largeDocument(entries: number): string {
  return JSON.stringify({
    apiVersion: 'example.document/v1',
    certificate: `-----BEGIN CERTIFICATE-----\n${'A'.repeat(1400)}\n-----END CERTIFICATE-----\n`,
    entries: Array.from({ length: entries }, (_, index) => ({ id: `entry-${index}`, label: `Entrée ${index} — naïve café`, value: 'x'.repeat(40) })),
  });
}

const pointerName = '/example/platform/outputs';
const props = (document: string) => ({ name: `${pointerName}/parts`, document, tags: { owner: 'example' } });

describe('parameter documents larger than one parameter', () => {
  it('publishes a document over 8 KB as standard-tier parts that resolve to the exact text', async () => {
    const store = parameterStore();
    const document = largeDocument(120);
    expect(Buffer.byteLength(document, 'utf8')).toBeGreaterThan(8192);
    const state = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props(document)));
    expect(state.parts.length).toBeGreaterThanOrEqual(3);
    expect(state.parts).toEqual(state.parts.map((_, index) => `${pointerName}/parts/${index + 1}:1`));
    for (const [name, [value]] of store.history) {
      expect(name.startsWith(`${pointerName}/parts/`)).toBe(true);
      expect(Buffer.byteLength(value ?? '', 'utf8')).toBeLessThanOrEqual(4096);
    }
    // The pointer itself fits a standard-tier parameter.
    expect(Buffer.byteLength(state.pointer, 'utf8')).toBeLessThan(4096);
    await expect(resolveApplicationParameterDocument(pointerName, state.pointer, store.readSelector)).resolves.toBe(document);
  });

  it('keeps part versions and the pointer when the document is unchanged, and pins old versions after a change', async () => {
    const store = parameterStore();
    const first = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props(largeDocument(120))));
    const writes = store.writes.length;
    const again = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props(largeDocument(120)), first));
    expect(again.pointer).toBe(first.pointer);
    expect(store.writes).toHaveLength(writes);

    const changed = largeDocument(121);
    const next = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props(changed), again));
    expect(next.pointer).not.toBe(first.pointer);
    // Only the parts whose text changed got a new version.
    expect(next.parts[0]).toBe(first.parts[0]);
    await expect(resolveApplicationParameterDocument(pointerName, next.pointer, store.readSelector)).resolves.toBe(changed);
    // The earlier pointer still resolves to the earlier document through its pinned versions.
    await expect(resolveApplicationParameterDocument(pointerName, first.pointer, store.readSelector)).resolves.toBe(largeDocument(120));
  });

  it('removes parts a shorter document no longer uses, and every part on delete', async () => {
    const store = parameterStore();
    const large = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props(largeDocument(120))));
    const small = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props('{"small":true}'), large));
    expect(small.parts).toEqual([`${pointerName}/parts/1:2`]);
    expect([...store.history.keys()]).toEqual([`${pointerName}/parts/1`]);
    await Effect.runPromise(deleteApplicationAwsParameterDocument(store.api, small));
    expect(store.history.size).toBe(0);
  });

  it('refuses parts that do not match the digest or live outside the pointer', async () => {
    const store = parameterStore();
    const state = await Effect.runPromise(reconcileApplicationAwsParameterDocument(store.api, props(largeDocument(120))));
    store.history.get(`${pointerName}/parts/2`)?.splice(0, 1, 'tampered');
    await expect(resolveApplicationParameterDocument(pointerName, state.pointer, store.readSelector)).rejects.toThrow(/PARAMETER_DOCUMENT_DIGEST_MISMATCH/u);
    const redirected = state.pointer.replace(`${pointerName}/parts/1:`, '/elsewhere/parts/1:');
    await expect(resolveApplicationParameterDocument(pointerName, redirected, store.readSelector)).rejects.toThrow(/PARAMETER_DOCUMENT_INVALID/u);
  });

  it('returns a document stored inline unchanged', async () => {
    const inline = JSON.stringify({ apiVersion: 'example.document/v1', small: true });
    await expect(resolveApplicationParameterDocument(pointerName, inline, () => Promise.reject(new Error('no reads')))).resolves.toBe(inline);
  });

  it('never splits a character across parts', () => {
    const text = 'é'.repeat(5000);
    const parts = splitApplicationParameterDocument(text, 4096);
    expect(parts.join('')).toBe(text);
    for (const part of parts) expect(Buffer.byteLength(part, 'utf8')).toBeLessThanOrEqual(4096);
  });

  it('forces replace when an SSM parameter name changes from olds.name or output.parameterName even with unresolved values', () => {
    expect(shouldReplaceApplicationAwsSsmParameter({
      news: { name: '/new-prefix/example/outputs' },
      olds: { name: '/old-prefix/example/outputs' },
      output: { parameterName: '/old-prefix/example/outputs' },
    })).toBe(true);
    expect(shouldReplaceApplicationAwsSsmParameter({
      news: { name: '/new-prefix/example/outputs' },
      olds: { name: '/new-prefix/example/outputs' },
      output: { parameterName: '/old-prefix/example/outputs' },
    })).toBe(true);
    expect(shouldReplaceApplicationAwsSsmParameter({
      news: { name: '/same/example/outputs' },
      olds: { name: '/same/example/outputs' },
      output: { parameterName: '/same/example/outputs' },
    })).toBe(false);
    expect(shouldReplaceApplicationAwsSsmParameter({
      news: {},
      olds: { name: '/old/example/outputs' },
    })).toBe(false);
  });
});
