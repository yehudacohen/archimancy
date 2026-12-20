import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('keeps hook order and isolated mutation state across transports, providers and late responses', async () => {
  const bundle = await build({
    entryPoints: [resolve('packages/react/test/fixtures/mutation-switch.tsx')], bundle: true, write: false, platform: 'browser', format: 'iife',
    alias: { '@archimancy/client': resolve('packages/client/src/index.ts'), '@archimancy/react': resolve('packages/react/src/index.ts') },
    define: { 'process.env.NODE_ENV': '"development"' },
  });
  const script = bundle.outputFiles[0]?.text;
  if (!script) throw new Error('Missing browser fixture bundle');
  const browser = await chromium.launch({ ...(process.env.ARCHIMANCY_TEST_CHROMIUM_PATH ? { executablePath: process.env.ARCHIMANCY_TEST_CHROMIUM_PATH } : {}) });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: script });
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').render('runtime'));
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('first'));
    await expect.poll(() => page.locator('#state').innerText()).toContain('"scope":"a"');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').render('command'));
    expect(await page.locator('#state').innerText()).not.toContain('first');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('command-one'));
    await expect.poll(() => page.locator('#state').innerText()).toContain('"durableResult":"succeeded"');
    const progressing = page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('progress-wait'));
    await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').seen)).toContain('progress:progress-wait');
    try {
      expect(JSON.parse(await page.locator('#state').innerText())).toMatchObject({
        pending: true, transport: 'acknowledged', durableResult: 'pending',
      });
    } finally {
      await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').release('progress:progress-wait'));
      await progressing;
    }
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').render('runtime'));
    expect(await page.locator('#state').innerText()).not.toContain('command-one');
    const late = page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('late-old-scope'));
    await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').seen)).toContain('runtime:a:late-old-scope');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').render('runtime', 'b'));
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('new-scope'));
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').release('late-old-scope'));
    await late;
    expect(await page.locator('#state').innerText()).toContain('new-scope');
    expect(await page.locator('#state').innerText()).not.toContain('late-old-scope');
    const reset = page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('late-reset'));
    await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').seen)).toContain('runtime:b:late-reset');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').reset());
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').release('late-reset'));
    await reset;
    expect(await page.locator('#state').innerText()).toBe('{"pending":false,"transport":"idle","durableResult":"unknown"}');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').render('command', 'a', true));
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('command-only-provider'));
    await expect.poll(() => page.locator('#state').innerText()).toContain('command-only-provider');
    const commandReset = page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').invoke('late-command').then(
      () => 'unexpected success', (error: Error) => error.name,
    ));
    await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').seen)).toContain('command:late-command');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').reset());
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').release('late-command'));
    expect(await commandReset).toBe('AbortError');
    expect(await page.locator('#state').innerText()).not.toContain('late-command');
    await page.evaluate(() => Reflect.get(globalThis, 'mutationFixture').unmount());
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 30_000);
