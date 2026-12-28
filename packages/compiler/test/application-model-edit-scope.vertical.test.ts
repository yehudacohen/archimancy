import { describe, expect, it } from 'vitest';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';
import { scopeGeneratedModelEditCallbacks } from '../src/application-model-edit-scope.js';

const modelBindings = {
  'Child.edit': 'Child',
  'Child.insert': 'Child',
  'Parent.get': 'Parent',
  'Parent.edit': 'Parent',
  'AuditLog.get': 'AuditLog',
  'AuditLog.insert': 'AuditLog',
  'AuditLog.edit': 'AuditLog',
} as const;

describe('scopeGeneratedModelEditCallbacks', () => {
  it('narrows Child.edit to only Child when Parent is only read and keeps Parent.edit scoped to Parent', () => {
    const source = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    const parent = await Parent.get(input.parentId);
    if (!parent) return;
    await target.update({ label: parent.label.trim() });
  });
  await Parent.edit(input.parentId, async (target) => {
    await target.update({ touched: true });
  });
}`;
    const result = scopeGeneratedModelEditCallbacks(source, '', '', modelBindings);
    expect(result.helper).toContain('Symbol.for("archimancy.nativeModelEditWriteScope")');
    expect(result.source).toContain('__archimancyScopeModelEdit(async (target) => {');
    expect(result.source).toContain('}, ["Child"])');
    expect(result.source).toContain('}, ["Parent"])');
  });

  it('includes Parent in Child.edit editModels when Parent.edit is called directly or through a local helper', () => {
    const direct = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    const parent = await Parent.get(input.parentId);
    await Parent.edit(input.parentId, async (p) => {
      await p.update({ count: p.count + 1 });
    });
    await target.update({ label: parent.label });
  });
}`;
    const directResult = scopeGeneratedModelEditCallbacks(direct, '', '', modelBindings);
    expect(directResult.source).toContain('}, ["Child","Parent"])');

    const viaHelper = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    await touchParent(input.parentId);
    await target.update({ synced: true });
  });
}`;
    const locals = `async function touchParent(id) {
  await Parent.edit(id, async (p) => {
    await p.update({ touched: true });
  });
}`;
    const helperResult = scopeGeneratedModelEditCallbacks(viaHelper, locals, '', modelBindings);
    expect(helperResult.source).toContain('}, ["Child","Parent"])');
  });

  it('classifies insert-only sibling models as createOnlyModels for that edit callback', () => {
    const source = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    const existing = await AuditLog.get(input.logId);
    if (!existing) await AuditLog.insert({ id: input.logId });
    await target.update({ logged: true });
  });
  await AuditLog.edit(input.otherLogId, async (l) => {
    await l.update({ note: 'later' });
  });
}`;
    const result = scopeGeneratedModelEditCallbacks(source, '', '', modelBindings);
    expect(result.source).toContain('}, ["Child"], ["AuditLog"])');
    expect(result.source).toContain('}, ["AuditLog"])');
  });

  it('fails closed when an edit callback invokes an unknown callable or bare model reference', () => {
    const unknownCall = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    await opaqueHelper(input.parentId);
    await target.update({ synced: true });
  });
}`;
    const unknownResult = scopeGeneratedModelEditCallbacks(unknownCall, '', '', modelBindings);
    expect(unknownResult.helper).toBe('');
    expect(unknownResult.source).toBe(unknownCall);

    const relativeImport = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    await externalRelative(input.parentId);
    await target.update({ synced: true });
  });
}`;
    const relativeResult = scopeGeneratedModelEditCallbacks(
      relativeImport,
      '',
      "import { externalRelative } from './helpers.js';",
      modelBindings,
    );
    expect(relativeResult.helper).toBe('');
    expect(relativeResult.source).toBe(relativeImport);

    const bareModel = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    await passParent(Parent);
    await target.update({ synced: true });
  });
}`;
    const bareResult = scopeGeneratedModelEditCallbacks(
      bareModel,
      'async function passParent(m) { return m; }',
      '',
      modelBindings,
    );
    expect(bareResult.source).toContain('}, ["Child","Parent"])');
  });

  it('allows non-relative package imports and standard value methods while narrowing', () => {
    const source = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    const parent = await Parent.get(input.parentId);
    const ids = input.items.map((item) => item.id.trim());
    await target.update({ key: randomUUID(), label: parent.label, ids: JSON.stringify(ids) });
  });
}`;
    const result = scopeGeneratedModelEditCallbacks(
      source,
      '',
      "import { randomUUID } from 'node:crypto';",
      modelBindings,
    );
    expect(result.source).toContain('}, ["Child"])');
  });

  it('leaves single-model modules and shadowed edit receivers untouched', () => {
    const source = `async (input) => {
  await Child.edit(input.childId, async (target) => {
    await target.update({ ok: true });
  });
}`;
    const single = scopeGeneratedModelEditCallbacks(source, '', '', { 'Child.edit': 'Child' });
    expect(single.helper).toBe('');
    expect(single.source).toBe(source);

    const shadowed = `async (input) => {
  const Child = input.editor;
  await Child.edit(input.childId, async (target) => {
    await target.update({ ok: true });
  });
}`;
    const shadowedResult = scopeGeneratedModelEditCallbacks(shadowed, '', '', modelBindings);
    expect(shadowedResult.helper).toBe('');
    expect(shadowedResult.source).toBe(shadowed);
  });

  it('emits valid runnable factory modules that attach editWriteScope symbol metadata', () => {
    const moduleSource = generatedCallbackFactoryModule({
      source: `async (input) => {
  await Child.edit(input.childId, async (target) => {
    const parent = await Parent.get(input.parentId);
    await target.update({ label: parent.label });
  });
}`,
      injectedIdentifiers: ['Child', 'Parent'],
      modelBindingNames: { 'Child.edit': 'Child', 'Parent.get': 'Parent', 'Parent.edit': 'Parent' },
      exportName: 'createHandler',
    });
    expect(moduleSource).toContain('__archimancyScopeModelEdit');
    expect(moduleSource).toContain('["Child"]');
    expect(moduleSource).not.toContain('["Child","Parent"]');
  });

  it('does not leak block, for-loop, catch, or switch lexical bindings into the enclosing scope', () => {
    const ifBlock = `async (input) => {
  await Parent.edit(input.parentId, async (parent) => {
    if (input.flag) {
      const Child = input.label;
      void Child;
    }
    await Child.edit(input.childId, async (c) => {
      await c.update({ done: true });
    });
    await parent.update({ ok: true });
  });
}`;
    expect(scopeGeneratedModelEditCallbacks(ifBlock, '', '', modelBindings).source).toContain('}, ["Child","Parent"])');

    const forLoop = `async (input) => {
  await Parent.edit(input.parentId, async (parent) => {
    for (const Child of input.items) {
      void Child;
    }
    await Child.edit(input.childId, async (c) => {
      await c.update({ done: true });
    });
    await parent.update({ ok: true });
  });
}`;
    expect(scopeGeneratedModelEditCallbacks(forLoop, '', '', modelBindings).source).toContain('}, ["Child","Parent"])');

    const catchClause = `async (input) => {
  await Parent.edit(input.parentId, async (parent) => {
    try {
      await parent.update({ step: 1 });
    } catch (Child) {
      void Child;
    }
    await Child.edit(input.childId, async (c) => {
      await c.update({ done: true });
    });
  });
}`;
    expect(scopeGeneratedModelEditCallbacks(catchClause, '', '', modelBindings).source).toContain('}, ["Child","Parent"])');

    const switchBlock = `async (input) => {
  await Parent.edit(input.parentId, async (parent) => {
    switch (input.mode) {
      case 'a': {
        const Child = input.label;
        void Child;
        break;
      }
      case 'b':
        const AuditLog = input.detail;
        void AuditLog;
        break;
    }
    await Child.edit(input.childId, async (c) => {
      await c.update({ done: true });
    });
    await AuditLog.insert({ id: input.logId });
    await parent.update({ ok: true });
  });
}`;
    expect(scopeGeneratedModelEditCallbacks(switchBlock, '', '', modelBindings).source).toContain('}, ["Child","Parent"], ["AuditLog"])');
  });

  it('still treats hoisted var declarations as shadowing inside the enclosing function', () => {
    const hoistedVar = `async (input) => {
  await Parent.edit(input.parentId, async (parent) => {
    if (input.flag) {
      var Child = input.editor;
    }
    await Child.edit(input.childId, async (c) => {
      await c.update({ done: true });
    });
    await parent.update({ ok: true });
  });
}`;
    const result = scopeGeneratedModelEditCallbacks(hoistedVar, '', '', modelBindings);
    // Because `var Child` hoists and shadows the model binding, `Child.edit` is treated as an
    // unknown call and the enclosing `Parent.edit` fails closed (left untouched).
    expect(result.helper).toBe('');
    expect(result.source).toBe(hoistedVar);
  });

  it('fails closed when a callback calls a helper imported via a project path alias (@/, ~/, #) while allowing scoped npm packages', () => {
    const callbackSource = `async (input) => {
  await Child.edit(input.childId, async (c) => {
    await mutateHelper(input.parentId);
    await c.update({ done: true });
  });
}`;
    for (const aliasImport of [
      "import { mutateHelper } from '@/helpers/mutate.js';",
      "import { mutateHelper } from '~/helpers/mutate.js';",
      "import { mutateHelper } from '#internal/mutate.js';",
    ]) {
      const result = scopeGeneratedModelEditCallbacks(callbackSource, '', aliasImport, modelBindings);
      expect(result.helper).toBe('');
      expect(result.source).toBe(callbackSource);
    }

    const npmImport = "import { mutateHelper } from '@example-scope/pure-helpers';";
    const npmResult = scopeGeneratedModelEditCallbacks(callbackSource, '', npmImport, modelBindings);
    expect(npmResult.source).toContain('}, ["Child"])');
  });
});
