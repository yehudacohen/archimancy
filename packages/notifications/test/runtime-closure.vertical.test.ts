// In-process local delivery and static source import inspection only. No SMTP,
// network, compiler/esbuild service, child process or generated execution.
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  disabledNotificationDelivery, LocalNotificationDelivery, NotificationDelivery,
  createApplicationNotificationDeliveryGate, normalizeApplicationNotification,
} from '../src/index.js';
import {
  createApplicationNotificationDeliveryGate as RuntimeGate,
  normalizeApplicationNotification as RuntimeNormalize,
} from '../src/delivery-core.js';
import { LocalNotificationDelivery as RuntimeLocalDelivery } from '../src/local-delivery.js';
import { deliverApplicationNotification } from '../src/runtime.js';

const source = fileURLToPath(new URL('../src/', import.meta.url));
async function runtimeImports(entry: string): Promise<readonly string[]> {
  const seen = new Set<string>(), queue = [resolve(source, entry)];
  while (queue.length) {
    const file = queue.shift(); if (!file || seen.has(file)) continue; seen.add(file);
    const text = await readFile(file, 'utf8'), module = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    for (const statement of module.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const clause = statement.importClause, bindings = clause?.namedBindings;
        if (!clause || !clause.isTypeOnly && (clause.name || !bindings || ts.isNamespaceImport(bindings) || bindings.elements.some(binding => !binding.isTypeOnly))) imports.push(statement.moduleSpecifier.text);
      }
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) && !statement.isTypeOnly) {
        const clause = statement.exportClause;
        if (!clause || !ts.isNamedExports(clause) || clause.elements.some(binding => !binding.isTypeOnly)) imports.push(statement.moduleSpecifier.text);
      }
    }
    // Optional SMTP is not evaluated here. This guard covers this package’s
    // relative static value imports, not optional provider closures.
    for (const specifier of imports) if (specifier.startsWith('./') || specifier.startsWith('../')) queue.push(resolve(dirname(file), specifier.replace(/\.js$/u, '.ts')));
  }
  return [...seen];
}

const input = {
  id: 'neutral-notice', idempotencyKey: 'neutral-notice:v1',
  recipient: { email: ' Reader@Example.test ' },
  content: { subject: 'A notice', text: 'Neutral notification content.' },
};
const localEnvironment = { ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'local' };

describe('runtime-only local notification adapter', () => {
  it('preserves identical public factories, validation and delivery gate', () => {
    expect(LocalNotificationDelivery).toBe(RuntimeLocalDelivery);
    expect(createApplicationNotificationDeliveryGate).toBe(RuntimeGate);
    expect(normalizeApplicationNotification).toBe(RuntimeNormalize);
    expect(NotificationDelivery.accepts?.(RuntimeLocalDelivery.inspectable())).toBe(true);
  });
  it('executes the real managed local entry with deterministic idempotent receipts', async () => {
    const expected = await RuntimeLocalDelivery.inspectable().deliver(input);
    const actual = await deliverApplicationNotification(input, localEnvironment);
    expect(actual.messageId).toBe(expected.messageId);
    expect(actual).toMatchObject({ provider: 'local', state: 'queued', idempotencyKey: input.idempotencyKey });
    await expect(deliverApplicationNotification(input, localEnvironment)).resolves.toEqual(actual);
    await expect(deliverApplicationNotification({ ...input, content: { ...input.content, text: 'Changed content.' } }, localEnvironment)).rejects.toThrow(/reused with different content/);
  });
  it.each([undefined, '', '   '])('refuses an absent or blank binding even after local delivery was cached (%j)', async kind => {
    await deliverApplicationNotification(input, localEnvironment);
    await expect(deliverApplicationNotification(input, { ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: kind }))
      .rejects.toThrow('archimancy-notification-delivery-binding-required');
  });
  it('does not reserve an idempotency key when the selected binding is missing', async () => {
    const unbound = { ...input, id: 'neutral-unbound-notice', idempotencyKey: 'neutral-unbound-notice:v1' };
    await expect(deliverApplicationNotification(unbound, {})).rejects.toThrow('archimancy-notification-delivery-binding-required');
    const changed = { ...unbound, content: { ...unbound.content, text: 'Admitted only after explicit local selection.' } };
    await expect(deliverApplicationNotification(changed, localEnvironment)).resolves.toMatchObject({ provider: 'local', state: 'queued' });
  });
  it('keeps normalization failures on the managed local path', async () => {
    await expect(deliverApplicationNotification({ ...input, idempotencyKey: 'neutral-invalid', content: { ...input.content, subject: 'Unsafe\r\nHeader' } }, localEnvironment)).rejects.toThrow(/header-safe/);
    await expect(deliverApplicationNotification(input, { ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'unsupported' })).rejects.toThrow(/unsupported/);
  });
  it('refuses delivery with a declared error when the deployment provisions no transport', async () => {
    const refusal = { name: 'ApplicationRequestError', status: 409, code: 'notifications_unavailable' };
    await expect(deliverApplicationNotification(input, { ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'disabled' })).rejects.toMatchObject(refusal);
    await expect(disabledNotificationDelivery.deliver(input)).rejects.toMatchObject(refusal);
    expect(NotificationDelivery.accepts?.(disabledNotificationDelivery)).toBe(true);
  });
  it('keeps the runtime static relative-import closure out of authoring and schema registration', async () => {
    const paths = await runtimeImports('runtime.ts');
    expect(paths).toContain(resolve(source, 'local-delivery.ts'));
    expect(paths).toContain(resolve(source, 'delivery-core.ts'));
    expect(paths).not.toContain(resolve(source, 'index.ts'));
    expect(paths).not.toContain(resolve(source, 'schema.ts'));
    expect(paths).toContain(resolve(source, 'disabled.ts'));
    expect(paths).toContain(resolve(source, 'runtime-contract.ts'));
    expect(paths).toHaveLength(5);
  });
});
