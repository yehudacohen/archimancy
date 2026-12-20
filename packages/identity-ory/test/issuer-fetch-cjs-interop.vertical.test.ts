import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { createOryIssuerFetch } from '../src/issuer-fetch.js';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

async function expectAgentConstructedAndFetchAborted(
  send: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  const controller = new AbortController();
  controller.abort(new Error('neutral-pre-aborted-request'));
  let thrown: unknown;
  try {
    await send('https://issuer.example.test/oauth2/token', {
      method: 'POST',
      signal: controller.signal,
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeDefined();
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  expect(message).not.toMatch(/is not a constructor/u);
  expect(message).not.toContain('ORY_ISSUER_FETCH_TRANSPORT_INVALID');
  expect(message).toContain('neutral-pre-aborted-request');
}

describe('Ory issuer fetch CommonJS / esbuild ESM interop', () => {
  it('constructs Undici Agent and reaches fetch in raw Node/Bun ESM', async () => {
    const send = createOryIssuerFetch({
      issuer: 'https://issuer.example.test',
      connectHost: '127.0.0.1',
    });
    await expectAgentConstructedAndFetchAborted(send);
  }, 30_000);

  it('unwraps default-only CJS undici/index.js inside a minified esbuild ESM bundle with splitting', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-issuer-fetch-esm-'));
    try {
      await build({
        entryPoints: [join(packageRoot, 'src', 'issuer-fetch.ts')],
        outdir: outDir,
        bundle: true,
        minify: true,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        splitting: true,
        entryNames: '[name].mjs',
        chunkNames: 'chunks/[name]-[hash].mjs',
        banner: {
          js: 'import { createRequire as __archimancyCreateRequire } from "node:module"; const require = __archimancyCreateRequire(import.meta.url);',
        },
      });
      const chunksDir = join(outDir, 'chunks');
      const chunkNames = await readdir(chunksDir);
      const chunkContents = await Promise.all(
        chunkNames.map((name) => readFile(join(chunksDir, name), 'utf8')),
      );
      expect(chunkContents.some((content) => content.includes('export default'))).toBe(true);

      // static-import-exception: Loads the freshly built esbuild ESM bundle from a temporary directory.
      const rawBundled: unknown = await import(pathToFileURL(join(outDir, 'issuer-fetch.mjs')).href);
      // typecast: Dynamically imported ESM bundle exposes the compiled createOryIssuerFetch helper.
      const bundled = rawBundled as {
        readonly createOryIssuerFetch: (options: { readonly issuer: string; readonly connectHost: string }) => (
          input: string,
          init?: RequestInit,
        ) => Promise<Response>;
      };
      const send = bundled.createOryIssuerFetch({
        issuer: 'https://issuer.example.test',
        connectHost: '127.0.0.1',
      });
      await expectAgentConstructedAndFetchAborted(send);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
