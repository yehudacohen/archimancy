// Connects journeys to a real browser with Playwright. Write it once per project.
import AxeBuilder from '@axe-core/playwright';
import { defineJourneyAdapter, type JourneyBrowserAdapter, type JourneyBrowserTarget } from '@archimancy/testing';
import type { Page } from '@playwright/test';

export function browserJourneyAdapter(page: Page) {
  return defineJourneyAdapter({
    mode: 'browser',
    boundary: 'public-admission',
    supports: requirement => requirement === 'browser' || requirement === 'browser-native-select',
    // One isolation lease per run; its scope must contain the run ID.
    begin: async (_definition, options) => ({
      isolation: {
        id: `browser:${options.runId}`,
        scope: `support-inbox/${options.runId}`,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        orphanPolicy: 'retain-with-remediation',
      },
      providerReceipts: [],
      physicalResourceReceipts: [],
      evidence: [],
    }),
    // The browser session is the identity. On the Local runtime it is the local developer.
    runAs: async (_identity, closure) => closure(),
    describeOwnedResource: () => ({ id: 'browser-page', kind: 'page', scope: 'support-inbox', summary: 'Playwright page' }),
    verifyCleanupAuthority: async () => true,
    browser: playwrightBrowser(page),
  });
}

function playwrightBrowser(page: Page): JourneyBrowserAdapter {
  const locate = (target: JourneyBrowserTarget) => {
    switch (target.by) {
      case 'role': return page.getByRole(target.role as Parameters<Page['getByRole']>[0], target.name ? { name: target.name } : {});
      case 'label': return page.getByLabel(target.value, { exact: true });
      case 'text': return page.getByText(target.value);
      case 'testId': return page.getByTestId(target.value);
      case 'placeholder': return page.getByPlaceholder(target.value);
    }
  };
  return {
    goto: async path => { await page.goto(path); },
    click: async target => { await locate(target).click(); },
    fill: async (target, value) => { await locate(target).fill(value); },
    select: async (target, option) => {
      const select = locate(target);
      await select.selectOption(option.by === 'value' ? { value: option.value } : { label: option.value });
      // Read the choice back from the control, so the journey checks what the page shows.
      return select.evaluate(element => {
        const selected = (element as HTMLSelectElement).selectedOptions.item(0);
        return { value: selected?.value ?? '', text: selected?.text.trim() ?? '' };
      });
    },
    visible: async target => locate(target).first().isVisible(),
    text: async target => locate(target).first().innerText(),
    accessibility: async () => (await new AxeBuilder({ page }).analyze()).violations.map(violation => ({
      rule: violation.id,
      impact: violation.impact ?? 'moderate',
      target: violation.nodes[0]?.target.join(' ') ?? 'document',
      summary: violation.help,
    })),
  };
}
