import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevelopmentDaemon } from '@archimancy/dev';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assemblePerPinVisualDiffs,
  captureWorkbenchVisualProof,
  createLiveTelemetryStreamer,
  createPlaywrightProofDriver,
  createStudioDomPinPacket,
  diffTwoWarmEdits,
  evaluateWorkbenchDeliverableGates,
  extractSourceLocationFromValue,
  loadAdmissionObservations,
  loadProcessStartupObservations,
  type PlaywrightLikeBrowser,
  STUDIO_PROOF_VIEWPORTS,
  type StudioProofBrowserDriver,
} from '../src/index.js';
import { archimancyStudioVitePlugin, stampJsxSourceLocations } from '../src/vite/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('@archimancy/studio Slice 1B — Vite plugin, live telemetry loader, and Playwright proof adapter', () => {
  it('stamps data-archimancy-source in serve mode, injects overlay.js, configures loopback proxy, and emits ZERO bytes in production build', () => {
    const plugin = archimancyStudioVitePlugin({
      daemonOrigin: 'http://127.0.0.1:4388',
      rootDir: '/workspace/demo-app',
    });

    expect(plugin.apply).toBe('serve');

    // Dev (`serve`) proxy configuration
    const serveConfig = plugin.config({ root: '/workspace/demo-app' }, { command: 'serve' });
    expect(serveConfig.server?.proxy).toEqual({
      '/__studio': { target: 'http://127.0.0.1:4388', changeOrigin: false },
      '/v1/studio': { target: 'http://127.0.0.1:4388', changeOrigin: false },
      '/v1/events': { target: 'http://127.0.0.1:4388', changeOrigin: false },
    });

    // TSX transform stamps JSX elements while ignoring TS generics, fragments, and already-stamped tags
    const sampleTsx = [
      'import React, { Fragment } from "react";',
      'const identity = <T extends Record<string, string>>(value: T) => value;',
      'export function OrderCard() {',
      '  const flag = 1 < 2;',
      '  return (',
      '    <Fragment>',
      '      <>',
      '        <section className="card">',
      '          <h2 data-archimancy-source="custom:1:1">Title</h2>',
      '          <button onClick={() => identity({ ok: String(flag) })}>Save</button>',
      '        </section>',
      '      </>',
      '    </Fragment>',
      '  );',
      '}',
    ].join('\n');

    const transformed = plugin.transform(sampleTsx, '/workspace/demo-app/src/components/OrderCard.tsx');
    expect(transformed).not.toBeNull();
    expect(transformed?.code).toContain('<section data-archimancy-source="src/components/OrderCard.tsx:8:9" className="card">');
    expect(transformed?.code).toContain('<button data-archimancy-source="src/components/OrderCard.tsx:10:11"');
    // Preserves pre-existing attribute without duplicating
    expect(transformed?.code).toContain('<h2 data-archimancy-source="custom:1:1">');
    // Never stamps Fragment, <> fragment, or TS generic
    expect(transformed?.code).toContain('<Fragment>');
    expect(transformed?.code).toContain('<>');
    expect(transformed?.code).toContain('<T extends Record<string, string>>');

    // Attribute value round-trips through @archimancy/studio/overlay parser
    const parsedLocation = extractSourceLocationFromValue('src/components/OrderCard.tsx:8:9');
    expect(parsedLocation).toEqual({ file: 'src/components/OrderCard.tsx', line: 8, column: 9 });

    // Never transforms node_modules
    expect(plugin.transform('<div />', '/workspace/demo-app/node_modules/pkg/index.tsx')).toBeNull();

    // Injects overlay.js once in dev HTML
    const rawHtml = '<!doctype html><html><body><div id="root"></div></body></html>';
    const devHtml = plugin.transformIndexHtml(rawHtml);
    expect(devHtml).toContain('<script type="module" src="/__studio/overlay.js" defer></script>');
    expect(plugin.transformIndexHtml(devHtml)).toBe(devHtml);

    // Production (`build`) emits ZERO bytes
    const prodPlugin = archimancyStudioVitePlugin({ rootDir: '/workspace/demo-app' });
    expect(prodPlugin.config({ root: '/workspace/demo-app' }, { command: 'build' })).toEqual({});
    prodPlugin.configResolved({ command: 'build', root: '/workspace/demo-app' });
    expect(prodPlugin.transform(sampleTsx, '/workspace/demo-app/src/components/OrderCard.tsx')).toBeNull();
    expect(prodPlugin.transformIndexHtml(rawHtml)).toBe(rawHtml);

    // Fails closed on non-loopback daemonOrigin
    expect(() => archimancyStudioVitePlugin({ daemonOrigin: 'https://studio.example.com' })).toThrow(
      'STUDIO_VITE_DAEMON_ORIGIN_NON_LOOPBACK',
    );

    // Direct helper check
    const pure = stampJsxSourceLocations('export const A = () => <main><span /></main>;', 'src/App.tsx');
    expect(pure.stampedCount).toBe(2);
    expect(pure.code).toContain('<main data-archimancy-source="src/App.tsx:1:24">');
  });

  it('loads real admission-observations + M93 startup telemetry, diffs two edits, and streams incremental SSE events into @archimancy/dev', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-studio-1b-telemetry-'));
    tempDirs.push(dir);
    const obsRoot = join(dir, 'owner-diagnostics', 'admission-observations');
    const runDir = join(obsRoot, 'run-001');
    const retentionDir = join(obsRoot, '.retention-slots');
    await mkdir(runDir, { recursive: true });
    await mkdir(retentionDir, { recursive: true });

    const edit1 = {
      sequence: 1,
      recordedAt: '2026-12-03T10:00:00.000Z',
      observation: {
        elapsedMs: 1450,
        phases: [
          { phase: 'discovery', durationMs: 320 },
          { phase: 'bundling', durationMs: 780 },
          { phase: 'preflight', durationMs: 200 },
          { phase: 'ready-commit', durationMs: 150 },
        ],
        memory: {
          rssBytes: 420 * 1024 * 1024,
          heapUsedBytes: 240 * 1024 * 1024,
          heapTotalBytes: 512 * 1024 * 1024,
          externalBytes: 16 * 1024 * 1024,
          arrayBufferBytes: 4 * 1024 * 1024,
          maximumRssKiB: 430_080,
        },
      },
    };
    const edit2 = {
      sequence: 2,
      recordedAt: '2026-12-03T10:01:00.000Z',
      observation: {
        elapsedMs: 620,
        phases: [
          { phase: 'discovery', durationMs: 90, cached: true },
          { phase: 'bundling', durationMs: 310 },
          { phase: 'preflight', durationMs: 120 },
          { phase: 'ready-commit', durationMs: 100 },
        ],
        memory: {
          rssBytes: 390 * 1024 * 1024,
          heapUsedBytes: 210 * 1024 * 1024,
          heapTotalBytes: 512 * 1024 * 1024,
          externalBytes: 14 * 1024 * 1024,
          arrayBufferBytes: 4 * 1024 * 1024,
          maximumRssKiB: 400_000,
        },
      },
    };

    await writeFile(join(runDir, 'latest.json'), JSON.stringify(edit2), 'utf8');
    await writeFile(
      join(runDir, 'history.jsonl'),
      `${JSON.stringify(edit1)}\n${JSON.stringify(edit2)}\n{truncated-trailing-line`,
      'utf8',
    );
    await writeFile(join(retentionDir, 'slot-0.json'), '{"reserved":true}', 'utf8');

    const startupPath = join(dir, 'startup-observations.jsonl');
    await writeFile(
      startupPath,
      `${JSON.stringify({
        apiVersion: 'archimancy.applicationProcessStartupObservation/v1alpha1',
        workloadId: 'gateway.public',
        pid: 4242,
        phase: 'readiness',
        startupPhase: 'listener-bound',
        readinessElapsedMs: 412,
        startupQueueElapsedMs: 18,
        readinessAttempts: 2,
        lastHttpStatus: 200,
      })}\n`,
      'utf8',
    );

    const runs = await loadAdmissionObservations(obsRoot);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).toBe('run-001');
    expect(runs[0]?.history).toHaveLength(2);
    expect(runs[0]?.waterfall.totalMs).toBe(620);
    expect(runs[0]?.waterfall.heapSparkline).toHaveLength(2);
    expect(runs[0]?.waterfall.latestHeapMiB).toBe(210);

    const startup = await loadProcessStartupObservations(startupPath);
    expect(startup).toHaveLength(1);
    expect(startup[0]?.workloadId).toBe('gateway.public');
    expect(startup[0]?.startupPhase).toBe('listener-bound');

    // Diff Two Edits
    const firstWaterfall = runs[0]?.history[0]?.waterfall;
    const secondWaterfall = runs[0]?.history[1]?.waterfall;
    if (!firstWaterfall || !secondWaterfall) throw new Error('Expected two edit waterfalls.');
    const diff = diffTwoWarmEdits(firstWaterfall, secondWaterfall);
    expect(diff.direction).toBe('faster');
    expect(diff.totalDeltaMs).toBe(-830);
    expect(diff.heapDeltaMiB).toBe(-30);
    expect(diff.summary).toContain('830ms faster');
    expect(diff.phases.find((p) => p.name === 'bundling')?.deltaMs).toBe(-470);

    // Stream incremental events into a real @archimancy/dev daemon
    const daemon = await createDevelopmentDaemon({
      projectName: 'telemetry-test-app',
      workspaceRoot: dir,
      revision: 'rev-1',
      target: 'local',
      port: 0,
      servePortal: false,
    });
    const published: Array<{ readonly kind: string; readonly payload: Readonly<Record<string, unknown>> }> = [];
    const streamer = createLiveTelemetryStreamer({
      observationsDir: obsRoot,
      startupObservationsPath: startupPath,
      publishEvent: (kind, payload) => {
        const evt = daemon.publishEvent(kind, payload);
        published.push({ kind: evt.kind, payload: evt.payload });
        return evt;
      },
    });

    try {
      const snap1 = await streamer.syncOnce();
      expect(snap1.latestWaterfall?.totalMs).toBe(620);
      expect(snap1.latestComparison?.direction).toBe('faster');
      expect(published.map((e) => e.kind)).toEqual(['warm-edit-completed', 'startup-phase']);

      // Second sync with unchanged disk state emits ZERO duplicate events
      await streamer.syncOnce();
      expect(published).toHaveLength(2);

      // Update latest.json -> emits exactly one new incremental warm-edit-completed event
      await writeFile(
        join(runDir, 'latest.json'),
        JSON.stringify({
          ...edit2,
          sequence: 3,
          observation: { ...edit2.observation, elapsedMs: 510 },
        }),
        'utf8',
      );
      const snap2 = await streamer.syncOnce();
      expect(snap2.latestWaterfall?.totalMs).toBe(510);
      expect(published).toHaveLength(3);
      expect(published[2]?.kind).toBe('warm-edit-completed');
    } finally {
      streamer.stop();
      await daemon.stop();
    }
  });

  it('captures per-pin Before/After screenshots across 1440px/1280px/390px + trace ZIPs and satisfies deliverable gates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-studio-1b-proof-'));
    tempDirs.push(dir);

    const pin1 = createStudioDomPinPacket({
      id: 'pin-header',
      pinNumber: 1,
      routeUrl: '/orders',
      viewport: { width: 1440, height: 900 },
      selector: '[data-testid="orders-header"]',
      domSubtreeHtml: '<header data-testid="orders-header">Orders</header>',
      sourceLocation: { file: 'src/routes/orders.tsx', line: 18, column: 5 },
      boundingBox: { x: 24, y: 16, width: 800, height: 64 },
      note: 'Increase contrast on primary header button',
    });
    const pin2 = createStudioDomPinPacket({
      id: 'pin-summary',
      pinNumber: 2,
      routeUrl: '/orders',
      viewport: { width: 1440, height: 900 },
      selector: '[data-testid="summary-card"]',
      domSubtreeHtml: '<section data-testid="summary-card">Total</section>',
      sourceLocation: { file: 'src/components/SummaryCard.tsx', line: 42, column: 7 },
      boundingBox: { x: 24, y: 120, width: 420, height: 180 },
      note: 'Align total badge to the right',
    });

    const createMockDriver = (missingSelectors: ReadonlySet<string> = new Set()): StudioProofBrowserDriver => ({
      async newContext() {
        return {
          async startTracing() {},
          async stopTracing({ path }) {
            await writeFile(path, 'PK\x03\x04mock-playwright-trace', 'utf8');
          },
          async newPage() {
            return {
              async setViewportSize() {},
              async goto() {},
              async screenshotFullPage(outputPath) {
                await writeFile(outputPath, 'PNG-FULL-MOCK', 'utf8');
              },
              async screenshotElement(selector, outputPath) {
                const matchedSelector = !missingSelectors.has(selector);
                await writeFile(outputPath, matchedSelector ? `PNG-EL:${selector}` : 'PNG-FALLBACK-CLIP', 'utf8');
                return { matchedSelector };
              },
              async close() {},
            };
          },
          async close() {},
        };
      },
    });

    const before = await captureWorkbenchVisualProof({
      runId: 'run-visual-01',
      artifactDir: dir,
      baseUrl: 'http://127.0.0.1:5173',
      phase: 'before',
      pins: [pin1, pin2],
      driver: createMockDriver(),
    });
    const after = await captureWorkbenchVisualProof({
      runId: 'run-visual-01',
      artifactDir: dir,
      baseUrl: 'http://127.0.0.1:5173',
      phase: 'after',
      pins: [pin1, pin2],
      driver: createMockDriver(new Set(['[data-testid="summary-card"]'])),
    });

    expect(STUDIO_PROOF_VIEWPORTS.map((v) => v.width)).toEqual([1440, 1280, 390]);
    expect(before.fullPageScreenshots).toHaveLength(3);
    expect(before.perPinScreenshots).toHaveLength(6);
    expect(after.perPinScreenshots).toHaveLength(6);
    // Verifies selector-missing fallback recorded cleanly
    expect(
      after.perPinScreenshots.filter((s) => s.pinId === 'pin-summary').every((s) => s.matchedSelector === false),
    ).toBe(true);
    expect(await readFile(after.tracePath, 'utf8')).toContain('mock-playwright-trace');

    const perPinVisualDiffs = assemblePerPinVisualDiffs([pin1, pin2], before, after);
    expect(perPinVisualDiffs).toHaveLength(2);
    expect(perPinVisualDiffs[0]?.beforeSnapshot).toContain('before-pin-1-desktop-1440px.png');
    expect(perPinVisualDiffs[0]?.afterSnapshot).toContain('after-pin-1-desktop-1440px.png');
    expect(perPinVisualDiffs[0]?.playwrightTraceUrl).toBe(after.tracePath);

    // Plugs directly into Studio Deliverable Gates
    const gateStatus = evaluateWorkbenchDeliverableGates(
      [pin1, pin2],
      {
        designBrief: {
          summary: 'Updated order header contrast and right-aligned summary badge.',
          architectureNotes: ['Preserved existing query contract.'],
          touchedFiles: ['src/routes/orders.tsx', 'src/components/SummaryCard.tsx'],
        },
        diffSummary: { filesChanged: 2, insertions: 14, deletions: 6, repos: ['web'] },
        contributedTests: { total: 4, passed: 4, failed: 0, files: ['test/orders.test.ts'], playwrightTraceUrl: after.tracePath },
        isolatedReviewScorecard: {
          reviewerId: 'reviewer-isolated',
          authorRunnerId: 'author-runner',
          reviewedAt: new Date().toISOString(),
          findings: [],
          counts: { high: 0, medium: 0, low: 0 },
          checks: [{ id: 'visual-proof', label: 'Per-pin visual diffs complete', passed: true }],
        },
        perPinVisualDiffs,
        auditReceipt: {
          apiVersion: 'archimancy.audit/v1alpha1',
          application: 'demo-app',
          summary: { modelsChecked: 1, rlsProtectedModels: 1, queriesChecked: 1, operationsChecked: 1, errors: 0, warnings: 0 },
          findings: [],
        },
      },
    );
    expect(gateStatus.passed).toBe(true);
    expect(gateStatus.blockingReasons).toEqual([]);

    // Verifies Playwright adapter wrapper + loopback & path-traversal fail-closed guards
    const visitedUrls: string[] = [];
    const fakePlaywrightBrowser: PlaywrightLikeBrowser = {
      async newContext() {
        return {
          tracing: {
            async start() {},
            async stop({ path }) {
              await writeFile(path, 'PW-TRACE', 'utf8');
            },
          },
          async newPage() {
            return {
              async setViewportSize() {},
              async goto(url) {
                visitedUrls.push(url);
              },
              async screenshot({ path }) {
                await writeFile(path, 'PW-PNG', 'utf8');
              },
              locator() {
                return {
                  first() {
                    return {
                      async count() {
                        return 1;
                      },
                      async screenshot({ path }) {
                        await writeFile(path, 'PW-LOCATOR-PNG', 'utf8');
                      },
                    };
                  },
                };
              },
              async close() {},
            };
          },
          async close() {},
        };
      },
      async close() {},
    };
    const pwCapture = await captureWorkbenchVisualProof({
      runId: 'run-pw-adapter',
      artifactDir: dir,
      baseUrl: 'http://localhost:5173',
      phase: 'after',
      pins: [pin1],
      driver: createPlaywrightProofDriver(fakePlaywrightBrowser),
      viewports: [{ name: 'desktop', width: 1440, height: 900 }],
    });
    expect(visitedUrls).toEqual(['http://localhost:5173/orders']);
    expect(pwCapture.perPinScreenshots[0]?.matchedSelector).toBe(true);

    await expect(
      captureWorkbenchVisualProof({
        runId: 'run-bad-host',
        artifactDir: dir,
        baseUrl: 'https://remote.example.com',
        phase: 'before',
        pins: [pin1],
        driver: createMockDriver(),
      }),
    ).rejects.toThrow('STUDIO_PROOF_BASE_URL_NON_LOOPBACK');
  });
});
