// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { describe, expect, it } from 'vitest';
import { applicationRouteSourceDependencies } from '../../archimancy/src/application-route-source.js';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';

describe('callback dependency closure traversal', () => {
  it('matches the original fixed-point closure across reordered cyclic and disconnected declarations', () => {
    let seed = 0x51a7;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let example = 0; example < 96; example++) {
      const count = 24, dependencies = Array.from({ length: count }, () =>
        [...new Set(Array.from({ length: next() % 4 }, () => next() % count))]);
      const selected = next() % count, required = new Set([selected]);
      // Independent old fixed-point oracle over the input relation. It knows
      // no production binding index, AST or traversal order.
      let changed = true;
      while (changed) {
        changed = false;
        for (let index = 0; index < count; index++) if (required.has(index)) {
          for (const dependency of dependencies[index] ?? []) if (!required.has(dependency)) {
            required.add(dependency); changed = true;
          }
        }
      }
      const order = Array.from({ length: count }, (_, index) => index);
      for (let index = count - 1; index > 0; index--) {
        const other = next() % (index + 1);
        [order[index], order[other]] = [order[other] ?? 0, order[index] ?? 0];
      }
      const source = order.map(index => `function binding${index}() { return [${(dependencies[index] ?? []).map(value => `binding${value}()`).join(', ')}]; }`).join('\n');
      const output = generatedCallbackFactoryModule({ source: `() => binding${selected}()`,
        dependencies: { source, resolveDir: '/neutral/never-imported' }, injectedIdentifiers: [], exportName: 'createCallback' });
      const actual = [...output.matchAll(/function binding(\d+)\(/gu)].map(match => Number(match[1]));
      expect(actual).toEqual(order.filter(index => required.has(index)));
    }
  });

  it('retains every declaration of a reached binding and every destructured dependency', () => {
    const output = generatedCallbackFactoryModule({ source: '() => shared + selected',
      dependencies: { source: 'const root = { nested: { value: 3 } };\nconst { nested: { value: selected } } = root;\nvar shared = 1;\nvar shared = 2;\nconst unrelated = 99;', resolveDir: '/neutral/never-imported' },
      injectedIdentifiers: [], exportName: 'createCallback' });
    expect(output).toContain('var shared = 1;'); expect(output).toContain('var shared = 2;');
    expect(output).toContain('value: selected'); expect(output).toContain('const root');
    expect(output).not.toContain('unrelated');
  });

  it('closes a ten-thousand-declaration reverse chain without dropping or reordering its leaves', () => {
    const count = 10000;
    const source = Array.from({ length: count }, (_, index) => `const value${index} = ${index === 0 ? '0' : `value${index - 1}`};`).join('\n');
    const output = generatedCallbackFactoryModule({ source: `() => value${count - 1}`, dependencies: { source, resolveDir: '/neutral/never-imported' },
      injectedIdentifiers: [], exportName: 'createCallback' });
    expect([...output.matchAll(/const value(\d+) =/gu)].map(match => Number(match[1]))).toEqual(Array.from({ length: count }, (_, index) => index));
  });
});

describe('generated callback capability bindings', () => {
  it('executes a factory-local helper with only its selected immutable member and admitted leaf', async () => {
    const file = new URL(
      '../../archimancy/test/fixtures/application-factory-callback-dependencies.ts',
      import.meta.url,
    ).pathname;
    const callbackSource = 'async function projectRecord(value) { return commitRecord(value); }';
    const dependencies = applicationRouteSourceDependencies({
      id: 'project-record',
      method: 'POST',
      path: '/stream/project-record',
      handlerSource: callbackSource,
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line: 31, column: 3 },
    }, ['commitRecord'], new Set(['records']));
    expect(dependencies).toBeDefined();
    if (!dependencies) throw new Error('expected callback dependencies');
    const source = generatedCallbackFactoryModule({
      source: callbackSource,
      dependencies,
      injectedIdentifiers: ['records'],
      exportName: 'createCallback',
    });
    const writes: unknown[] = [];
    const createCallback = Function(
      `${source.replace('export function createCallback', 'function createCallback')}\nreturn createCallback;`,
    )() as (bindings: Readonly<Record<string, unknown>>) =>
      (value: { readonly id: string; readonly revision: number }) => Promise<unknown>;

    const callback = createCallback({
      records: {
        edit(value: unknown) {
          writes.push(value);
          return value;
        },
      },
    });
    await expect(callback({ id: 'record-1', revision: 4 })).resolves.toEqual({
      id: 'record-1',
      revision: 5,
    });
    expect(writes).toEqual([{ id: 'record-1', revision: 5 }]);
    expect(source).not.toContain('inspect()');
    expect(source).not.toContain('input.unsafe');
  });

  it('retains Object.freeze semantics when a callback attempts to replace a selected member', async () => {
    const file = new URL(
      '../../archimancy/test/fixtures/application-factory-callback-dependencies.ts',
      import.meta.url,
    ).pathname;
    const callbackSource = 'async function projectFrozenMutation(value) { coordinator.commit = () => value; return coordinator.commit(value); }';
    const dependencies = applicationRouteSourceDependencies({
      id: 'project-frozen-mutation',
      method: 'POST',
      path: '/stream/project-frozen-mutation',
      handlerSource: callbackSource,
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line: 142, column: 3 },
    }, ['coordinator'], new Set(['records']));
    expect(dependencies).toBeDefined();
    if (!dependencies) throw new Error('expected frozen callback dependencies');
    const source = generatedCallbackFactoryModule({
      source: callbackSource,
      dependencies,
      injectedIdentifiers: ['records'],
      exportName: 'createCallback',
    });
    const createCallback = Function(
      `'use strict';\n${source.replace('export function createCallback', 'function createCallback')}\nreturn createCallback;`,
    )() as (bindings: Readonly<Record<string, unknown>>) =>
      (value: { readonly id: string; readonly revision: number }) => Promise<unknown>;
    const writes: unknown[] = [];
    const callback = createCallback({
      records: {
        edit(value: unknown) {
          writes.push(value);
          return value;
        },
      },
    });

    expect(source).toContain('const coordinator = Object.freeze({');
    await expect(callback({ id: 'record-1', revision: 4 })).rejects.toThrow(TypeError);
    expect(writes).toEqual([]);
  });
  it('replaces captured imports and simple aliases with admitted runtime handles', () => {
    const source = generatedCallbackFactoryModule({
      source: `async () => {
        AccountChanged.emit({ accountId: "one" });
        await CreateCredentialLink({ accountId: "one" });
      }`,
      dependencies: {
        source: `
          import { AccountChanged, unrelated } from "./events.js";
          const CreateCredentialLink = CredentialLink.create;
          const keep = unrelated;
        `,
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: ['AccountChanged', 'CreateCredentialLink'],
      exportName: 'createCallback',
    });

    expect(source).not.toContain('import { AccountChanged');
    expect(source).not.toContain('CredentialLink.create');
    expect(source).not.toContain('unrelated');
    expect(source).toContain(
      'const AccountChanged = __archimancyBindings["AccountChanged"]',
    );
    expect(source).toContain(
      'const CreateCredentialLink = __archimancyBindings["CreateCredentialLink"]',
    );
  });

  it('overlays admitted nested handles without hiding maintained module functions', async () => {
    const source = generatedCallbackFactoryModule({
      source: `async () => {
        const checkout = await Billing.startCheckout({ plan: "team" });
        const subscriptions = await Billing.Subscription.find({ limit: 1 });
        return { checkout, subscriptions };
      }`,
      dependencies: {
        source: 'import { Billing } from "./modules.js";',
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: ['Billing'],
      injectedBindingPaths: ['Billing.Subscription.find'],
      exportName: 'createCallback',
    });

    expect(source).toContain(
      'import { Billing as __archimancyCapturedBilling } from "/workspace/application/modules.js"',
    );
    expect(source).toContain(
      'const Billing = __archimancyMergeCapturedBinding(__archimancyCapturedBilling, __archimancyBindings["Billing"])',
    );
    expect(source).toContain('Billing.startCheckout');
    expect(source).toContain('Billing.Subscription.find');

    const executable = source
      .replace(
        'import { Billing as __archimancyCapturedBilling } from "/workspace/application/modules.js";',
        `const __archimancyCapturedBilling = Object.freeze({
          startCheckout: async input => ({ mode: "simulated", plan: input.plan }),
          Subscription: Object.freeze({ authored: true }),
        });`,
      )
      .replace('export function createCallback', 'function createCallback');
    // typecast: dynamically evaluated generated factory is narrowed to its emitted contract.
    const createCallback = Function(`${executable}\nreturn createCallback;`)() as (
      bindings: Readonly<Record<string, unknown>>,
    ) => () => Promise<unknown>;
    const callback = createCallback({
      Billing: {
        Subscription: {
          find: async () => [{ value: { planId: 'team' } }],
        },
      },
    });
    await expect(callback()).resolves.toEqual({
      checkout: { mode: 'simulated', plan: 'team' },
      subscriptions: [{ value: { planId: 'team' } }],
    });
  });

  it('places recursive helpers inside the admitted runtime binding scope', async () => {
    const source = generatedCallbackFactoryModule({
      source: 'async input => helper(input)',
      dependencies: {
        source: `
          async function helper(input) {
            await workflow.emitSignal(DecisionSignal, { input });
            return FinalizeDecision(input);
          }
        `,
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: [
        'workflow',
        'DecisionSignal',
        'FinalizeDecision',
      ],
      exportName: 'createCallback',
    });

    // The test evaluates generated source dynamically.
    // typecast: narrow its known factory contract to assert runtime binding behavior.
    const createCallback = Function(
      `${source.replace('export function createCallback', 'function createCallback')}\nreturn createCallback;`,
    )() as (bindings: Readonly<Record<string, unknown>>) =>
      (input: { readonly id: string }) => Promise<unknown>;
    const issued: unknown[] = [];
    const callback = createCallback({
      workflow: {
        async emitSignal(signal: unknown, options: unknown) {
          issued.push({ signal, options });
        },
      },
      DecisionSignal: { id: 'decision.v1' },
      FinalizeDecision: (input: unknown) => ({ finalized: input }),
    });

    await expect(callback({ id: 'review-1' })).resolves.toEqual({
      finalized: { id: 'review-1' },
    });
    expect(issued).toEqual([
      {
        signal: { id: 'decision.v1' },
        options: { input: { id: 'review-1' } },
      },
    ]);
  });

  it('retains only the transitive helper slice instead of executing the authoring module', () => {
    const source = generatedCallbackFactoryModule({
      source: 'async input => normalize(input)',
      dependencies: {
        source: `
          import { type } from "arktype";
          import { module, application } from "@archimancy/archimancy";
          import { normalizeText, unusedHelper } from "./helpers.js";
          const unusedContract = type({ id: "string" });
          const feature = module("documents", current => {
            current.task("background", unusedHelper);
          });
          const { Document } = application.include(feature);
          function normalize(input) {
            return normalizeText(input);
          }
        `,
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: [],
      exportName: 'createCallback',
    });

    expect(source).toContain('import { normalizeText }');
    expect(source).toContain('function normalize');
    expect(source).not.toContain('unusedHelper');
    expect(source).not.toContain('unusedContract');
    expect(source).not.toContain('application.include');
    expect(source).not.toContain('module("documents"');
  });

  it('narrows the public DSL schema re-export to ArkType in deployed callbacks', () => {
    const source = generatedCallbackFactoryModule({
      source: 'async input => Payload.assert(input)',
      dependencies: {
        source: `
          import { event, type as defineType } from '@archimancy/archimancy/dsl';
          const Payload = defineType({ id: 'string' });
          const unused = event('unused.v1', Payload);
        `,
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: [],
      exportName: 'createCallback',
    });

    expect(source).toContain("import { type as defineType } from \"arktype\"");
    expect(source).not.toContain('@archimancy/archimancy/dsl');
    expect(source).not.toContain('event');
    expect(source).not.toContain('unused');
  });

  it('continues to fail closed for an executable helper collision', () => {
    expect(() =>
      generatedCallbackFactoryModule({
        source: `async () => helper()`,
        dependencies: {
          source: `function helper() { return "module-local"; }`,
          resolveDir: '/workspace/application',
        },
        injectedIdentifiers: ['helper'],
        exportName: 'createCallback',
      }),
    ).toThrow(/cannot bind helper/);
  });

  it('removes a provenance-proven authoring facade without replaying its setup', () => {
    const source = generatedCallbackFactoryModule({
      source: 'async input => helper(input)',
      dependencies: {
        source: `
          const application = createApplication();
          const { acquire } = application.include(acquisition);
          async function helper(input) {
            return acquire(input);
          }
        `,
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: ['acquire'],
      replacedCapturedIdentifiers: ['acquire'],
      exportName: 'createCallback',
    });

    expect(source).toContain('function helper');
    expect(source).toContain(
      'const acquire = __archimancyBindings["acquire"]',
    );
    expect(source).not.toContain('application.include');
    expect(source).not.toContain('createApplication');
  });

  it('fails closed when a retained dependency tries to reconstruct an application handle', () => {
    expect(() =>
      generatedCallbackFactoryModule({
        source: 'async () => RecentSubscriptions({})',
        dependencies: {
          source: `
            const RecentSubscriptions = Billing.Subscription.view(
              { input: Input, output: Output, database },
              async (_input, context) => context.database(database).select(),
            );
          `,
          resolveDir: '/workspace/application',
        },
        injectedIdentifiers: ['Billing'],
        exportName: 'createCallback',
      }),
    ).toThrow(/cannot reconstruct module-local application handle RecentSubscriptions declared with \.view\(\)/);
  });

  it('fails closed for an unbound module-factory-local service identity', () => {
    expect(() =>
      generatedCallbackFactoryModule({
        source: `async (_value, _input, context) => {
          if (context.principal.serviceIdentity?.id !== UsageBudgetWorker.identity.id) {
            throw new Error("unauthorized");
          }
        }`,
        dependencies: {
          source: 'const unrelated = "safe";',
          resolveDir: '/workspace/application',
        },
        injectedIdentifiers: [],
        exportName: 'createCallback',
      }),
    ).toThrow(/application identity UsageBudgetWorker\.identity\.id without a captured declaration/);
  });

  it('accepts identity comparisons backed by a captured declaration', () => {
    const source = generatedCallbackFactoryModule({
      source: `async (_value, _input, context) =>
        context.principal.serviceIdentity?.id === UsageBudgetWorker.identity.id`,
      dependencies: {
        source: `const UsageBudgetWorker = Object.freeze({ identity: { id: "identity:application:service:usage-budget-worker" } });`,
        resolveDir: '/workspace/application',
      },
      injectedIdentifiers: [],
      exportName: 'createCallback',
    });

    expect(source).toContain('const UsageBudgetWorker');
    expect(source).toContain('UsageBudgetWorker.identity.id');
  });
});
