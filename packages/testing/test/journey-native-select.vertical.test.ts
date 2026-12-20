import { chromium, type Locator, type Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
// typecast-file-boundary: The controlled Playwright DOM fixture and generic journey adapter are narrowed only after the test constructs their complete public contracts.
import {
  defineJourneyAdapter,
  type JourneyBrowserOption,
  type JourneyBrowserTarget,
  journey,
  runJourney,
} from '../src/journey.js';

const digest = `sha256:${'b'.repeat(64)}`;

describe('source-owned journey native selection', () => {
  it('selects a real native option by accessible label and value or visible text', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <!doctype html>
        <html lang="en">
          <body>
            <select aria-label="Delivery speed">
              <option value="standard">Standard delivery</option>
              <option value="express">Express delivery</option>
              <option value="scheduled">Scheduled delivery</option>
            </select>
          </body>
        </html>
      `);
      const definition = journey('browser.delivery-selection.v1', async (context) => {
        const journeyBrowser = context.browser();
        await journeyBrowser.select(
          { by: 'label', value: 'Delivery speed' },
          { by: 'value', value: 'express' },
        );
        await journeyBrowser.select(
          { by: 'label', value: 'Delivery speed' },
          { by: 'text', value: 'Scheduled delivery' },
        );
      }, { modes: ['browser'], requirements: ['browser', 'browser-native-select'] });
      const adapter = defineJourneyAdapter({
        mode: 'browser' as const,
        boundary: 'public-admission' as const,
        supports: (requirement) => requirement === 'browser' || requirement === 'browser-native-select',
        begin: async (_definition, options) => ({
          isolation: {
            id: `lease-${options.runId}`,
            scope: `journey-native-select/${options.runId}`,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            orphanPolicy: 'retain-with-remediation' as const,
          },
          providerReceipts: [],
          physicalResourceReceipts: [],
          evidence: [],
        }),
        runAs: async <T>(_identity: unknown, closure: () => T | Promise<T>) => closure(),
        describeOwnedResource: () => ({ id: 'none', kind: 'none', scope: 'none', summary: 'none' }),
        verifyCleanupAuthority: async () => true,
        browser: playwrightNativeSelect(page),
      });

      const result = await runJourney(definition, adapter, {
        application: 'journey-native-select',
        mode: 'browser',
        runId: 'native-select-1',
        fixtureSeed: 'native-select-fixture-1',
        sourceRevision: 'test-revision',
        sourceDigest: digest,
      });

      expect(result.status).toBe('passed');
      expect(await page.getByLabel('Delivery speed', { exact: true }).inputValue()).toBe('scheduled');
      expect(await page.getByLabel('Delivery speed', { exact: true }).locator('option:checked').innerText()).toBe('Scheduled delivery');
    } finally {
      await browser.close();
    }
  }, 20_000);

  it('does not select a control whose accessible label only contains the requested label', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(500);
      await page.setContent(`
        <select aria-label="Delivery speed preference">
          <option value="standard">Standard delivery</option>
          <option value="express">Express delivery</option>
        </select>
      `);
      const nativeSelect = playwrightNativeSelect(page);
      const select = nativeSelect.select;
      if (!select) throw new Error('Native-select test adapter did not expose its selection capability.');

      expect(await page.getByLabel('Delivery speed').count()).toBe(1);
      await expect(select(
        { by: 'label', value: 'Delivery speed' },
        { by: 'value', value: 'express' },
        runEnvironment('partial-label'),
        new AbortController().signal,
      )).rejects.toThrow();
      expect(await page.getByLabel('Delivery speed preference', { exact: true }).inputValue()).toBe('standard');
    } finally {
      await browser.close();
    }
  }, 20_000);
});

function playwrightNativeSelect(page: Page): import('../src/journey.js').JourneyBrowserAdapter {
  const locator = (target: JourneyBrowserTarget): Locator => {
    switch (target.by) {
      case 'role': return page.getByRole(target.role as never, target.name ? { name: target.name } : {});
      case 'label': return page.getByLabel(target.value, { exact: true });
      case 'text': return page.getByText(target.value, { exact: false });
      case 'testId': return page.getByTestId(target.value);
      case 'placeholder': return page.getByPlaceholder(target.value);
    }
  };
  return {
    goto: async path => { await page.goto(path); },
    click: async target => { await locator(target).click(); },
    fill: async (target, value) => { await locator(target).fill(value); },
    select: async (target, option: JourneyBrowserOption) => {
      const select = locator(target);
      if (option.by === 'value') {
        await select.selectOption({ value: option.value });
      } else {
        const values = await select.locator('option').evaluateAll(
          (options, text) => options
            .filter(candidate => candidate.textContent?.trim() === text)
            .map(candidate => (candidate as HTMLOptionElement).value),
          option.value,
        );
        if (values.length !== 1 || values[0] === undefined) {
          throw new Error(`Journey native selection found ${values.length} options with visible text ${JSON.stringify(option.value)}.`);
        }
        await select.selectOption({ value: values[0] });
      }
      return select.evaluate((element) => {
        if (!(element instanceof HTMLSelectElement)) throw new Error('Journey native selection target is not a select element.');
        const selected = element.selectedOptions.item(0);
        if (!selected) throw new Error('Journey native selection did not produce a selected option.');
        return { value: selected.value, text: selected.text.trim() };
      });
    },
    visible: async target => locator(target).isVisible(),
    text: async target => locator(target).innerText(),
  };
}

function runEnvironment(runId: string): import('../src/journey.js').JourneyRunEnvironment {
  return {
    isolation: {
      id: `lease-${runId}`,
      scope: `journey-native-select/${runId}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      orphanPolicy: 'retain-with-remediation',
    },
    providerReceipts: [],
    physicalResourceReceipts: [],
    evidence: [],
  };
}
