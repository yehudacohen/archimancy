import { afterEach, describe, expect, it, vi } from 'vitest';
import { applicationModelCommandRegistrar } from '../src/application-models.js';
import { entity, type } from '../src/dsl.js';
import { app, command } from '../src/index.js';

const compiledMode = vi.hoisted(() => ({ value: false }));

vi.mock('../src/application-compiled-runtime.js', () => ({
  get applicationCompiledRuntime() {
    return compiledMode.value;
  },
}));

describe('model command handler closure check in compiled runtime mode', () => {
  afterEach(() => {
    compiledMode.value = false;
  });

  it('skips unbundled closure refusal when applicationCompiledRuntime is true and still refuses when false', () => {
    const ItemEntity = entity('Item', {
      spec: type({ tenant: 'string', label: 'string' }),
    });
    const RenameItem = command('item.rename.v1', {
      input: type({ tenant: 'string', itemId: 'string', label: 'string' }),
      output: type({ label: 'string' }),
    });

    const formatLabel = (raw: string) => raw.trim();

    const makeApp = (name: string) => {
      const platform = app(name);
      const Item = platform.model(ItemEntity, { schema: { transactions: 'required' } });
      const register = applicationModelCommandRegistrar(Item);
      if (!register) throw new Error('expected command registrar');
      return register;
    };

    // In authoring mode (applicationCompiledRuntime === false), an uncaptured
    // module-scope reference without handlerCallback still fails closed.
    compiledMode.value = false;
    const authoringRegister = makeApp('neutral-authoring-closure');
    expect(() =>
      authoringRegister(
        RenameItem,
        { key: ({ itemId }) => itemId },
        (_model, input) => ({ label: formatLabel(input.label) }),
      ),
    ).toThrow(/references module-scope identifier\(s\) that are not available inside the generated runtime: formatLabel/u);

    // In compiled runtime mode (applicationCompiledRuntime === true), the compiler
    // already resolved and bundled dependencies in the generated handler module, so
    // re-importing the authoring module must not crash container boot.
    compiledMode.value = true;
    const compiledRegister = makeApp('neutral-compiled-closure');
    expect(() =>
      compiledRegister(
        RenameItem,
        { key: ({ itemId }) => itemId },
        (_model, input) => ({ label: formatLabel(input.label) }),
      ),
    ).not.toThrow();
  });
});
