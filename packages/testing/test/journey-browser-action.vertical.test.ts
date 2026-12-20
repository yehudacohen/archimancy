// typecast-file-boundary: The real browser fixture carries a validated JSON command identity across the DOM boundary; no method-bearing client object crosses that boundary.

import {
  ApplicationCommandClient,
  type ApplicationCommandHandle,
  type ApplicationCommandIdentity,
  applicationCommandIdentity,
} from '@archimancy/client';
import { chromium, type Locator, type Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import {
  defineJourneyAdapter,
  type JourneyBrowserAdapter,
  type JourneyBrowserTarget,
  journey,
  runJourney,
} from '../src/journey.js';

const digest = `sha256:${'c'.repeat(64)}`;

describe('source-owned browser application actions', () => {
  it('carries one visible lost-ack action identity across the DOM and resolves the original handle with zero replay', async () => {
    const browser = await chromium.launch({ headless: true });
    let originalHandle: ApplicationCommandHandle<{ changed: boolean }> | undefined;
    let resolvedHandle: ApplicationCommandHandle<{ changed: boolean }> | undefined;
    let handlerFixture: unknown;
    let submissions = 0;
    let reconciliations = 0;
    try {
      const page = await browser.newPage();
      const client = new ApplicationCommandClient({
        async submit() {
          submissions += 1;
          throw new Error('acknowledgement lost after durable commit');
        },
        async progress() { throw new Error('lost acknowledgement has no progress cursor'); },
        async reconcile(command, identity) {
          reconciliations += 1;
          return {
            protocol: 'archimancy.command/v1alpha1', command, commandId: identity.commandId,
            correlationId: identity.commandId, transport: 'acknowledged', durableResult: 'succeeded',
            output: { changed: true }, workflow: 'notStarted', reconciliation: 'ready',
          };
        },
      }, { id: () => 'browser-action-1' });
      await page.exposeFunction('submitJourneyApplicationCommand', async () => {
        originalHandle = await client.submit<Record<never, never>, { changed: boolean }>(
          'Tenant.changePlan.v1',
          {},
          { idempotencyKey: 'tenant-change-plan-once' },
        );
        return JSON.stringify(applicationCommandIdentity(originalHandle));
      });
      await installActionPage(page);

      const definition = journey('browser.application-action.v1', async (context) => {
        handlerFixture = context.fixture('tenant.active.v1', 'application-fixtures');
        const handle = await context.browser().action<{ changed: boolean }>({ by: 'role', role: 'button', name: 'Change plan' });
        resolvedHandle = handle;
        const state = await context.reconcileAction(handle);
        await context.expect(state.output).toEqual({ changed: true });
      }, {
        modes: ['browser'],
        requirements: ['browser', 'browser-application-actions'],
        fixtures: [{ id: 'tenant.active.v1', kind: 'application-data', version: 'v1', owner: 'application-fixtures' }],
      });
      const result = await runJourney(definition, actionAdapter(page, client), runOptions('browser-action-positive'));

      expect(result.status).toBe('passed');
      expect(handlerFixture).toBe(result.fixtures[0]);
      expect(Object.isFrozen(handlerFixture)).toBe(true);
      expect(resolvedHandle).toBe(originalHandle);
      expect(submissions).toBe(1);
      expect(reconciliations).toBe(1);
      expect(result.actions).toEqual([{
        kind: 'application-command', command: 'Tenant.changePlan.v1', actionId: 'browser-action-1',
        idempotencyKey: 'tenant-change-plan-once', durableResult: 'succeeded', reconciliation: 'ready',
      }]);
      resolvedHandle?.dispose();
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('replaces a stale target identity with the fresh identity from the current visible click', async () => {
    const browser = await chromium.launch({ headless: true });
    const handles: ApplicationCommandHandle[] = [];
    let submissions = 0;
    let reconciliations = 0;
    try {
      const page = await browser.newPage();
      const ids = ['stale-command', 'fresh-command'];
      const client = new ApplicationCommandClient({
        async submit() { submissions += 1; throw new Error('acknowledgement lost after durable commit'); },
        async progress() { throw new Error('lost acknowledgement has no progress cursor'); },
        async reconcile(command, identity) {
          reconciliations += 1;
          return {
            protocol: 'archimancy.command/v1alpha1', command, commandId: identity.commandId,
            correlationId: identity.commandId, transport: 'acknowledged', durableResult: 'succeeded',
            workflow: 'notStarted', reconciliation: 'ready',
          };
        },
      }, { id: () => ids.shift() ?? 'unexpected-command' });
      const stale = await client.submit('Tenant.changePlan.v1', {}, { idempotencyKey: 'stale-key' });
      handles.push(stale);
      await page.exposeFunction('submitJourneyApplicationCommand', async () => {
        await new Promise(resolve => setTimeout(resolve, 25));
        const handle = await client.submit('Tenant.changePlan.v1', {}, { idempotencyKey: 'fresh-key' });
        handles.push(handle);
        return JSON.stringify(applicationCommandIdentity(handle));
      });
      await installActionPage(page, { initialIdentity: applicationCommandIdentity(stale) });
      const definition = journey('browser.application-action-stale-dom.v1', async (context) => {
        const handle = await context.browser().action({ by: 'role', role: 'button', name: 'Change plan' });
        await context.reconcileAction(handle);
      }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
      const result = await runJourney(definition, actionAdapter(page, client), runOptions('browser-action-stale-dom'));

      expect(result.status).toBe('passed');
      expect(submissions).toBe(2);
      expect(reconciliations).toBe(1);
      expect(result.actions).toEqual([expect.objectContaining({ actionId: 'fresh-command', idempotencyKey: 'fresh-key' })]);
    } finally {
      handles.forEach((handle) => { handle.dispose(); });
      await browser.close();
    }
  }, 20_000);

  it('waits on the exact target after reload instead of accepting another element identity', async () => {
    const browser = await chromium.launch({ headless: true });
    let handle: ApplicationCommandHandle | undefined;
    let submissions = 0;
    try {
      const page = await browser.newPage();
      const client = new ApplicationCommandClient({
        async submit() { submissions += 1; throw new Error('acknowledgement lost after durable commit'); },
        async progress() { throw new Error('lost acknowledgement has no progress cursor'); },
        async reconcile(command, identity) {
          return {
            protocol: 'archimancy.command/v1alpha1', command, commandId: identity.commandId,
            correlationId: identity.commandId, transport: 'acknowledged', durableResult: 'succeeded',
            workflow: 'notStarted', reconciliation: 'ready',
          };
        },
      }, { id: () => 'post-reload-command' });
      await page.exposeFunction('submitJourneyApplicationCommand', async (label: string) => {
        if (label === 'Unrelated action') throw new Error('unrelated action must not be clicked');
        await new Promise(resolve => setTimeout(resolve, 25));
        handle = await client.submit('Tenant.changePlan.v1', {}, { idempotencyKey: 'post-reload-key' });
        return JSON.stringify(applicationCommandIdentity(handle));
      });
      await installActionPage(page, {
        initialIdentity: {
          apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1',
          command: 'Tenant.unrelated.v1',
          commandId: 'unrelated-stale-command',
          idempotencyKey: 'unrelated-stale-key',
        },
        buttons: ['Unrelated action', 'Change plan'],
      });
      await page.reload();
      const definition = journey('browser.application-action-reload.v1', async (context) => {
        const resolved = await context.browser().action({ by: 'role', role: 'button', name: 'Change plan' });
        await context.reconcileAction(resolved);
      }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
      const result = await runJourney(definition, actionAdapter(page, client), runOptions('browser-action-reload'));

      expect(result.status).toBe('passed');
      expect(submissions).toBe(1);
      expect(result.actions).toEqual([expect.objectContaining({ actionId: 'post-reload-command', idempotencyKey: 'post-reload-key' })]);
    } finally {
      handle?.dispose();
      await browser.close();
    }
  }, 20_000);

  it('attributes repeated visible actions to distinct fresh identities', async () => {
    const browser = await chromium.launch({ headless: true });
    const handles: ApplicationCommandHandle[] = [];
    let submissions = 0;
    let reconciliations = 0;
    let rejectedMutations = 0;
    let substitutedRefreshes = 0;
    try {
      const page = await browser.newPage();
      const ids = ['first-command', 'second-command'];
      const client = new ApplicationCommandClient({
        async submit() { submissions += 1; throw new Error('acknowledgement lost after durable commit'); },
        async progress() { throw new Error('lost acknowledgement has no progress cursor'); },
        async reconcile(command, identity) {
          reconciliations += 1;
          return {
            protocol: 'archimancy.command/v1alpha1', command, commandId: identity.commandId,
            correlationId: identity.commandId, transport: 'acknowledged', durableResult: 'succeeded',
            workflow: 'notStarted', reconciliation: 'ready',
          };
        },
      }, { id: () => ids.shift() ?? 'unexpected-command' });
      await page.exposeFunction('submitJourneyApplicationCommand', async () => {
        const index = handles.length + 1;
        const next = await client.submit('Tenant.changePlan.v1', {}, { idempotencyKey: `repeated-key-${index}` });
        expect(() => replaceHandleBehavior(next, () => { substitutedRefreshes += 1; })).toThrow(TypeError);
        rejectedMutations += 1;
        handles.push(next);
        return JSON.stringify(applicationCommandIdentity(next));
      });
      await installActionPage(page);
      const definition = journey('browser.application-action-repeated.v1', async (context) => {
        const first = await context.browser().action({ by: 'role', role: 'button', name: 'Change plan' });
        await context.reconcileAction(first);
        const second = await context.browser().action({ by: 'role', role: 'button', name: 'Change plan' });
        await context.reconcileAction(second);
      }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
      const result = await runJourney(definition, actionAdapter(page, client, (handle) => {
        expect(() => replaceHandleBehavior(handle, () => { substitutedRefreshes += 1; })).toThrow(TypeError);
        rejectedMutations += 1;
      }), runOptions('browser-action-repeated'));

      expect(result.status).toBe('passed');
      expect(submissions).toBe(2);
      expect(reconciliations).toBe(2);
      expect(rejectedMutations).toBe(4);
      expect(substitutedRefreshes).toBe(0);
      expect(result.actions.map(action => action.actionId)).toEqual(['first-command', 'second-command']);
      expect(result.actions.map(action => action.idempotencyKey)).toEqual(['repeated-key-1', 'repeated-key-2']);
    } finally {
      handles.forEach((entry) => { entry.dispose(); });
      await browser.close();
    }
  }, 20_000);

  it('fails a real visible action whose rehydrated handle changes identity', async () => {
    const browser = await chromium.launch({ headless: true });
    let submissions = 0;
    try {
      const page = await browser.newPage();
      const sourceClient = new ApplicationCommandClient({
        async submit() {
          submissions += 1;
          throw new Error('acknowledgement intentionally unavailable');
        },
        async progress() { throw new Error('progress must not run'); },
      }, { id: () => 'browser-action-source' });
      const wrongClient = new ApplicationCommandClient({
        async submit() { throw new Error('submit must not run while rehydrating'); },
        async progress() { throw new Error('progress must not run'); },
      });
      await page.exposeFunction('submitJourneyApplicationCommand', async () => {
        const handle = await sourceClient.submit('Tenant.changePlan.v1', {}, { idempotencyKey: 'tenant-change-plan-once' });
        return JSON.stringify(applicationCommandIdentity(handle));
      });
      await installActionPage(page);
      const base = actionAdapter(page, sourceClient);
      const adapter = defineJourneyAdapter({
        ...base,
        browser: {
          ...base.browser,
          rehydrateAction: async <TOutput>(_identity: ApplicationCommandIdentity) => wrongClient.rehydrate<TOutput>({
            apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1',
            command: 'Tenant.cancelSubscription.v1',
            commandId: 'browser-action-other',
            idempotencyKey: 'tenant-cancel-once',
          }),
        },
      });
      const definition = journey('browser.application-action-identity-drift.v1', async (context) => {
        await context.browser().action({ by: 'role', role: 'button', name: 'Change plan' });
      }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
      const result = await runJourney(definition, adapter, runOptions('browser-action-drift'));

      expect(result.status).toBe('failed');
      expect(submissions).toBe(1);
      expect(result.actions).toHaveLength(0);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: 'JOURNEY_DEPENDENCY_UNRESOLVED',
        message: expect.stringContaining('resolved another application command identity'),
      }));
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('records an authorized visible action denial as failed journey evidence rather than an unavailable-provider block', async () => {
    const browser = await chromium.launch({ headless: true });
    let submissions = 0;
    try {
      const page = await browser.newPage();
      const client = new ApplicationCommandClient({
        async submit() {
          submissions += 1;
          throw new Error('acknowledgement lost before denial was observed');
        },
        async reconcile(command, identity) {
          return {
            protocol: 'archimancy.command/v1alpha1', command, commandId: identity.commandId,
            correlationId: identity.commandId, transport: 'acknowledged', durableResult: 'rejected',
            rejection: { name: 'authorization_denied', payload: null }, workflow: 'notStarted', reconciliation: 'ready',
          };
        },
        async progress() { throw new Error('terminal denial must not poll'); },
      }, { id: () => 'browser-action-denied' });
      await page.exposeFunction('submitJourneyApplicationCommand', async () => {
        const handle = await client.submit('Tenant.changePlan.v1', {}, { idempotencyKey: 'tenant-change-plan-denied' });
        return JSON.stringify(applicationCommandIdentity(handle));
      });
      await installActionPage(page);
      const definition = journey('browser.application-action-denied.v1', async (context) => {
        const handle = await context.browser().action({ by: 'role', role: 'button', name: 'Change plan' });
        const state = await context.reconcileAction(handle);
        await context.expect(state.durableResult).toEqual('succeeded');
      }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
      const result = await runJourney(definition, actionAdapter(page, client), runOptions('browser-action-denied'));

      expect(result.status).toBe('failed');
      expect(submissions).toBe(1);
      expect(result.actions).toEqual([expect.objectContaining({ actionId: 'browser-action-denied', durableResult: 'rejected' })]);
      expect(result.diagnostics).not.toContainEqual(expect.objectContaining({ code: 'JOURNEY_PROVIDER_INCOMPATIBLE' }));
    } finally {
      await browser.close();
    }
  }, 20_000);
});

function actionAdapter(
  page: Page,
  client: ApplicationCommandClient,
  inspectRehydrated?: (handle: ApplicationCommandHandle) => void,
) {
  const browser = playwrightApplicationActions(page, client, inspectRehydrated);
  return defineJourneyAdapter({
    mode: 'browser' as const,
    boundary: 'public-admission' as const,
    supports: (requirement: import('../src/journey.js').JourneyRequirement) =>
      requirement === 'browser' || requirement === 'browser-application-actions',
    begin: async (_definition: unknown, options: import('../src/journey.js').JourneyRunOptions) => ({
      isolation: {
        id: `lease-${options.runId}`,
        scope: `browser-actions/${options.runId}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        orphanPolicy: 'retain-with-remediation' as const,
      },
      providerReceipts: [], physicalResourceReceipts: [], evidence: [],
    }),
    admitFixtures: async (requirements, run) => requirements.map((requirement) => ({
      status: 'admitted' as const,
      requirementId: requirement.id,
      fixtureIdentity: 'tenant:v1:tenant-1:active',
      owner: 'application-fixtures',
      lease: { id: `fixture-${run.isolation.id}`, scope: run.isolation.scope, expiresAt: run.isolation.expiresAt },
      evidence: [{ kind: 'fixture-receipt', reference: 'fixtures/tenant-1' }],
    })),
    runAs: async <T>(_identity: unknown, closure: () => T | Promise<T>) => closure(),
    describeOwnedResource: () => ({ id: 'none', kind: 'none', scope: 'none', summary: 'none' }),
    verifyCleanupAuthority: async () => true,
    browser,
  });
}

function playwrightApplicationActions(
  page: Page,
  client: ApplicationCommandClient,
  inspectRehydrated?: (handle: ApplicationCommandHandle) => void,
): JourneyBrowserAdapter {
  const locator = (target: JourneyBrowserTarget): Locator => {
    switch (target.by) {
      case 'role': return page.getByRole(target.role as never, target.name ? { name: target.name, exact: true } : {});
      case 'label': return page.getByLabel(target.value, { exact: true });
      case 'text': return page.getByText(target.value, { exact: true });
      case 'testId': return page.getByTestId(target.value);
      case 'placeholder': return page.getByPlaceholder(target.value, { exact: true });
    }
  };
  return {
    goto: async path => { await page.goto(path); },
    click: async target => { await locator(target).click(); },
    fill: async (target, value) => { await locator(target).fill(value); },
    action: async target => {
      const element = locator(target);
      await element.evaluate((node) => node.removeAttribute('data-command-identity'));
      await element.click();
      const serialized = await element.evaluate((node) => {
        const current = node.getAttribute('data-command-identity');
        if (current) return current;
        return new Promise<string>((resolve) => {
          const observer = new MutationObserver(() => {
            const identity = node.getAttribute('data-command-identity');
            if (!identity) return;
            observer.disconnect();
            resolve(identity);
          });
          observer.observe(node, { attributes: true, attributeFilter: ['data-command-identity'] });
        });
      });
      if (!serialized) throw new Error('Visible application action did not publish its command identity.');
      return JSON.parse(serialized) as ApplicationCommandIdentity;
    },
    rehydrateAction: async <TOutput>(identity: ApplicationCommandIdentity) => {
      const handle = client.rehydrate<TOutput>(identity);
      inspectRehydrated?.(handle);
      return handle;
    },
    visible: async target => locator(target).isVisible(),
    text: async target => locator(target).innerText(),
  };
}

async function installActionPage(
  page: Page,
  options: { readonly initialIdentity?: ApplicationCommandIdentity; readonly buttons?: readonly string[] } = {},
): Promise<void> {
  const initialIdentity = options.initialIdentity ? JSON.stringify(options.initialIdentity).replaceAll('<', '\\u003c') : '';
  const buttons = options.buttons ?? ['Change plan'];
  const html = `
    <!doctype html>
    <html lang="en">
      <body>
        ${buttons.map((label, index) => `<button type="button"${index === 0 && initialIdentity ? ` data-command-identity="${initialIdentity.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"` : ''}>${label}</button>`).join('')}
        <script>
          document.querySelectorAll('button').forEach(button => button.addEventListener('click', async event => {
            const action = event.currentTarget;
            action.dataset.commandIdentity = await window.submitJourneyApplicationCommand(action.textContent);
          }));
        </script>
      </body>
    </html>
  `;
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function runOptions(runId: string): import('../src/journey.js').JourneyRunOptions {
  return {
    application: 'journey-browser-actions', mode: 'browser', runId,
    fixtureSeed: `fixture-${runId}`, sourceRevision: 'test-revision', sourceDigest: digest,
  };
}

function replaceHandleBehavior(handle: ApplicationCommandHandle, substitutedRefresh: () => void): void {
  Object.assign(handle, {
    getSnapshot: () => ({
      protocol: 'archimancy.command/v1alpha1' as const,
      command: handle.getSnapshot().command,
      commandId: handle.commandId,
      correlationId: handle.commandId,
      phase: 'succeeded' as const,
      transport: 'acknowledged' as const,
      durableResult: 'succeeded' as const,
      workflow: 'notStarted' as const,
      reconciliation: 'ready' as const,
      revision: 999,
    }),
    refresh: async () => { substitutedRefresh(); },
  });
}
