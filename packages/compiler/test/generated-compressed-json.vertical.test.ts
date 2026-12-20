// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { compressedGeneratedJson } from '../src/generated-compressed-json.js';

function evaluate(source: string): unknown {
  return runInNewContext(source, {
    Buffer,
    generatedJsonHash: createHash,
    generatedJsonInflate: gunzipSync,
  });
}

it('distributes a complete large catalog as an offline, digest-pinned self-contained literal', () => {
  const catalog = {
    apiVersion: 'archimancy.operationCatalog/v1',
    revision: 'revision-a',
    operations: Array.from({ length: 1_630 }, (_, index) => ({
      id: `operation.${index}.v1`,
      roles: [{ id: `role.${index}`, scope: { kind: 'all' }, grantable: false }],
      schema: { type: 'object', properties: { description: { type: 'string' } } },
    })),
  };
  const source = compressedGeneratedJson(catalog);
  const decoded = evaluate(source) as typeof catalog;
  expect(JSON.stringify(decoded)).toBe(JSON.stringify(catalog));
  expect(decoded.operations.at(-1)?.roles[0]?.id).toBe('role.1629');
  expect(source.length).toBeLessThan(JSON.stringify(catalog).length / 2);

  const digest = createHash('sha256').update(JSON.stringify(catalog)).digest('hex');
  expect(() => evaluate(source.replace(digest, '0'.repeat(64)))).toThrow('GENERATED_JSON_DIGEST_MISMATCH');
  expect(() => evaluate(source.replace(`maxOutputLength: ${Buffer.byteLength(JSON.stringify(catalog))}`, 'maxOutputLength: 32'))).toThrow();
  const encoded = source.match(/Buffer\.from\("([A-Za-z0-9+/=]+)", 'base64'\)/)?.[1];
  expect(encoded).toBeDefined();
  expect(() => evaluate(source.replace(encoded!, ''))).toThrow();
  // No mutable catalog service or first-start ordering is involved: distinct
  // workload modules can hydrate the same complete pinned document concurrently.
  const independentWorkers = Array.from({ length: 4 }, () => evaluate(source) as typeof catalog);
  expect(independentWorkers.map((worker) => worker.operations.length)).toEqual([1_630, 1_630, 1_630, 1_630]);
});
