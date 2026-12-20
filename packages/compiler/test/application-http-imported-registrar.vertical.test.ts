import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-discovery.js';

it('captures workflow start and attach in routes on an imported HTTP registrar', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-imported-http-'));
  try {
    await writeFile(join(directory, 'application.ts'), `
      export const http = application.http('entries');
      export const unrelated = { post() {} };
    `);
    await writeFile(join(directory, 'barrel.ts'), `export { http as api } from './application.js';`);
    for (const imported of [
      `import { http as api } from './application.js';`,
      `import { api } from './barrel.js';`,
    ]) {
      const source = `${imported}
        import { Review } from './workflow.js';
        export const Start = api.post('start', '/start', {
          input: Input, output: Output, authorize: () => true,
        }, async ({ input }) => {
          const run = await Review.start(input, { idempotencyKey: input.id });
          return run.observe();
        });
        export const Observe = api.post('observe', '/observe', {
          input: Reference, output: Output, authorize: () => true,
        }, async ({ input }) => {
          const run = await Review.attach(input.reference, input.admittedAt);
          return run.observe();
        });
      `;
      const emitted = instrumentApplicationCallbackRegistrations(source, join(directory, 'routes.ts'));
      expect(emitted).toContain('registrar: "app.http.post"');
      // Each route retains the handle in both contract and callback metadata.
      expect(emitted.match(/"Review": Review/g)).toHaveLength(4);
      expect(emitted).not.toContain('"Review.start": Review.start');
      expect(emitted).not.toContain('"run.observe": run.observe');
    }
    const unrelated = instrumentApplicationCallbackRegistrations(`
      import { unrelated as api } from './application.js';
      api.post('other', '/other', {}, async () => Review.start({}));
    `, join(directory, 'other.ts'));
    expect(unrelated).not.toContain('registrar: "app.http.post"');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
