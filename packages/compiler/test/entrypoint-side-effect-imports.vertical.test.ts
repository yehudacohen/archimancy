import { describe, expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { applicationEntrypointSideEffectImports } from '../src/pipeline/entrypoint-side-effect-imports.js';

describe('application entrypoint side-effect imports', () => {
  it('finds bare imports of local modules and ignores declared imports, packages and assets', () => {
    expect(applicationEntrypointSideEffectImports('/app/src/application.ts', [
      "import './modules';",
      "import '../shared/grants.js';",
      "import { a } from './a';",
      "import type { B } from './b';",
      "export { c } from './c';",
      "import 'reflect-metadata';",
      "import './styles.css';",
      "import * as d from './d';",
    ].join('\n'))).toEqual(['./modules', '../shared/grants.js']);
  });

  const fixture = new URL('./fixtures/side-effect-import-entrypoint.ts', import.meta.url).pathname;

  it('refuses discovery of an entrypoint that depends on a side-effect import when asked, naming the declared forms', async () => {
    const result = await discoverApplicationGraphWithExports(fixture, undefined, { requireDeclaredEntrypointModules: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('APPLICATION_ENTRYPOINT_SIDE_EFFECT_IMPORT');
    expect(result.error.message).toContain('"./model-operation.js"');
    expect(result.error.message).not.toContain('side-effect-styles.css');
    expect(result.error.message).toContain('application.include(module)');
  });

  it('does not apply the refusal unless asked', async () => {
    const result = await discoverApplicationGraphWithExports(fixture);
    expect(result.ok ? '' : result.error.message).not.toContain('APPLICATION_ENTRYPOINT_SIDE_EFFECT_IMPORT');
  }, 60_000);
});
