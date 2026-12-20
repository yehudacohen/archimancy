import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationGraphFor } from '@archimancy/archimancy';
import type { ApplicationCommandHandlerNode, ApplicationProcessorNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { discoverEntrypointExports } from '../src/pipeline/entrypoint-discovery.js';

describe('F6-A & F6-B compiler command instrumentation, callback modules, and writable sibling facades', () => {
  it('instruments app.command(...) callbacks, resolves module-scope helpers, emits processor callback factories, and still rejects ambient I/O', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-f6a-command-'));
    try {
      await writeFile(
        join(directory, 'helpers.ts'),
        `
export function normalizeLabel(raw: string): string {
  return raw.trim().toLowerCase();
}
export function defaultStatus(): string {
  return 'active';
}
`,
      );
      const entry = join(directory, 'application.ts');
      await writeFile(
        entry,
        `
import { app, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { defaultStatus, normalizeLabel } from './helpers.js';

const rulesTable = model('neutral_f6_rules', {
  id: field.text('id').primaryKey(),
  label: field.text('label').notNull(),
  status: field.text('status').notNull(),
}, { name: 'Rule' });

const auditTable = model('neutral_f6_audits', {
  id: field.text('id').primaryKey(),
  ruleId: field.text('rule_id').notNull(),
  note: field.text('note').notNull(),
}, { name: 'RuleAudit' });

export function createApp() {
  const application = app('neutral-f6-app');
  const database = application.database.postgres('rules', { schema: { rulesTable, auditTable } });
  const Rule = application.model(rulesTable, { name: 'Rule', database });
  const RuleAudit = application.model(auditTable, { name: 'RuleAudit', database });

  application.command(
    'rules.upsert.v1',
    {
      model: Rule,
      input: type({ ruleId: 'string > 0', label: 'string > 0', '+': 'reject' }),
      output: type({ ruleId: 'string', normalized: 'string', status: 'string', '+': 'reject' }),
      key: (input) => input.ruleId,
      missing: {
        initialize: (input, targetKey) => ({
          id: targetKey,
          label: normalizeLabel(input.label),
          status: defaultStatus(),
        }),
      },
      transaction: { models: [RuleAudit] },
    },
    async (target, input, context) => {
      const normalized = normalizeLabel(input.label);
      target.patch({ spec: { label: normalized, status: defaultStatus() } });
      await RuleAudit.insert({ id: context.id('audit'), ruleId: input.ruleId, note: normalized });
      return { ruleId: input.ruleId, normalized, status: defaultStatus() };
    },
  );

  application.command(
    'rules.confirm.v1',
    {
      model: Rule,
      input: type({ ruleId: 'string > 0', '+': 'reject' }),
      output: type({ status: 'string', '+': 'reject' }),
      key: (input) => input.ruleId,
      missing: 'allow',
    },
    async (target) => {
      return { status: target.value ? 'found' : 'missing' };
    },
  );

  return application.composition;
}
export const application = createApp();
`,
      );

      const discovered = await discoverEntrypointExports(entry);
      if (!discovered.ok) throw new Error(discovered.error.message);
      const composition = discovered.value.typeKroCompositions[0];
      if (!composition) throw new Error('Expected discovered application composition.');
      const graph = applicationGraphFor(composition);
      if (!graph) throw new Error('Expected compiled application graph.');

      const handlers = graph.nodes.filter((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler');
      const upsert = handlers.find((node) => node.name === 'Rule-rules.upsert.v1');
      const confirm = handlers.find((node) => node.name === 'Rule-rules.confirm.v1');

      expect(upsert?.handlerCallback?.dependencies).toBeDefined();
      expect(upsert?.initializeCallback?.dependencies).toBeDefined();
      expect(upsert?.transaction.modelBindings?.some((b) => b.identifier === 'RuleAudit')).toBe(true);
      expect(confirm?.missing).toBe('allow');

      const processors = graph.nodes.filter((node): node is ApplicationProcessorNode => node.kind === 'processor');
      const outDir = join(directory, 'out-processors');
      const catalog = compileApplicationOperationCatalog(graph);
      await emitGeneratedApplicationProcessors({
        graph,
        operationCatalog: catalog,
        outDir,
        entrypoint: entry,
        executionTarget: 'kubernetes',
      });

      const processorName = processors[0]?.name;
      if (!processorName) throw new Error('Expected processor node.');
      const generatedEntry = await readFile(join(outDir, processorName, 'processor.generated.ts'), 'utf8');
      expect(generatedEntry).toContain('command-handler-');
      expect(generatedEntry).toContain('command-init-');
      expect(generatedEntry).toContain("missing: 'allow'");
      // Sibling model binding emits writable facade methods + object-key support.
      expect(generatedEntry).toContain('async insert(value)');
      expect(generatedEntry).toContain('async edit(identity, handler)');
      expect(generatedEntry).toContain('async delete(input)');
      expect(generatedEntry).toContain('async findPage(options)');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it('still rejects ambient fetch() inside an instrumented app.command(...) handler', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-f6a-ambient-'));
    try {
      const entry = join(directory, 'application.ts');
      await writeFile(
        entry,
        `
import { app, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';

const itemsTable = model('neutral_f6_ambient_items', {
  id: field.text('id').primaryKey(),
  label: field.text('label').notNull(),
}, { name: 'Item' });

export const badApp = (() => {
  const application = app('neutral-f6-ambient');
  const database = application.database.postgres('items', { schema: { itemsTable } });
  const Item = application.model(itemsTable, { name: 'Item', database });

  application.command(
    'items.bad.v1',
    {
      model: Item,
      input: type({ id: 'string > 0', '+': 'reject' }),
      output: type({ ok: 'boolean', '+': 'reject' }),
      key: (input) => input.id,
    },
    async () => {
      await fetch('https://example.test/forbidden');
      return { ok: true };
    },
  );
  return application.composition;
})();
`,
      );
      const discovered = await discoverEntrypointExports(entry);
      expect(discovered.ok).toBe(false);
      if (!discovered.ok) {
        expect(discovered.error.message).toMatch(/fetch.*forbidden while model locks are held/u);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
