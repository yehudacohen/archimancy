import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createDevelopmentDaemon } from '@archimancy/dev';
import { createLocalDatabaseBranchingController } from '@archimancy/runtimes/local';
import { describe, expect, it } from 'vitest';
import {
  buildCssSelectorPath,
  buildManifestLinkerChecklist,
  buildWarmEditWaterfallFromObservation,
  createStudioDomPinPacket,
  createStudioMount,
  createStudioWorkbench,
  defineStudioWorkspace,
  extractSourceLocationFromValue,
  formatPinChipLabel,
  isStudioOverlayEnabled,
  parseActionableDiagnosticForStudio,
  readStudioWorkspace,
  resolveStudioWorkspaceSelection,
  type WorkbenchAgentRunner,
  type WorkbenchIsolatedReviewer,
} from '../src/index.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('@archimancy/studio Slice 1 — Local-First Visual Product Workbench', () => {
  it('(b) discovers polyglot repositories from studio.workspace.json and resolves checkbox selections', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-studio-ws-'));
    try {
      const wsPath = join(dir, 'studio.workspace.json');
      await writeFile(
        wsPath,
        JSON.stringify({
          name: 'commerce-suite',
          primaryRepoId: 'catalog-web',
          repos: [
            { id: 'catalog-web', name: 'catalog-web', path: './catalog-web', kind: 'archimancy', language: 'typescript', devUrl: 'http://127.0.0.1:3000' },
            { id: 'pricing-py', name: 'pricing-py', path: './pricing-py', kind: 'service', language: 'python', defaultSelected: true },
            { id: 'design-tokens', name: 'design-tokens', path: './design-tokens', kind: 'design-system', language: 'css', defaultSelected: false },
          ],
        }),
        'utf8',
      );
      const manifest = await readStudioWorkspace(wsPath);
      expect(manifest.apiVersion).toBe('archimancy.studioWorkspace/v1alpha1');
      expect(manifest.primaryRepoId).toBe('catalog-web');
      expect(manifest.repos).toHaveLength(3);

      const defaults = resolveStudioWorkspaceSelection(manifest);
      expect(defaults.map((repo) => repo.id)).toEqual(['catalog-web', 'pricing-py']);

      const explicit = resolveStudioWorkspaceSelection(manifest, ['catalog-web', 'design-tokens']);
      expect(explicit.map((repo) => repo.id)).toEqual(['catalog-web', 'design-tokens']);

      expect(() => resolveStudioWorkspaceSelection(manifest, ['missing-repo']))
        .toThrow(/STUDIO_WORKSPACE_REPO_UNKNOWN/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('(c) + (d) enforces COW DB branching, zero self-review, and hard high===0 Deliverable Gate before ready_for_human', async () => {
    const workspace = defineStudioWorkspace({
      name: 'gallery-workspace',
      repos: [
        { id: 'gallery-app', path: './gallery-app', kind: 'archimancy', language: 'typescript' },
        { id: 'media-py', path: './media-py', kind: 'service', language: 'python' },
      ],
    });

    const branching = createLocalDatabaseBranchingController({
      application: 'gallery',
      environment: 'local',
      databases: ['main'],
      ownerRole: 'archimancy',
    });
    const executedBranchSql: string[] = [];

    const pin1 = createStudioDomPinPacket({
      id: 'pin-card-1',
      pinNumber: 1,
      routeUrl: '/catalog',
      viewport: { width: 1440, height: 900 },
      selector: '[data-testid="card-thumb"]',
      domSubtreeHtml: '<div data-testid="card-thumb">Artwork</div>',
      componentStack: ['CatalogPage', 'CardThumbnail'],
      sourceLocation: { file: 'src/components/CardThumbnail.tsx', line: 42, column: 5 },
      boundingBox: { x: 24, y: 120, width: 280, height: 320 },
      lineage: { queries: ['ListArtworks'], models: ['Artwork'] },
      note: 'Show real CC0 artwork thumbnail',
    });

    const authorRunner: WorkbenchAgentRunner = {
      id: 'author-agent-v1',
      async run(request) {
        return {
          authorRunnerId: 'author-agent-v1',
          designBrief: {
            summary: request.previousFindings?.length
              ? 'Fixed missing RLS predicate and updated catalog card thumbnails.'
              : 'Updated catalog card thumbnails and filter pills.',
            architectureNotes: ['Scoped all changes to CardThumbnail.tsx and FilterRail.tsx.'],
            touchedFiles: ['src/components/CardThumbnail.tsx', 'src/components/FilterRail.tsx'],
          },
          diffSummary: {
            filesChanged: 2,
            insertions: 48,
            deletions: 12,
            repos: request.selectedRepos.map((repo) => repo.id),
          },
          contributedTests: {
            total: 6,
            passed: 6,
            failed: 0,
            files: ['test/card-thumbnail.vertical.test.ts'],
            playwrightTraceUrl: '/__studio/traces/run-1.zip',
          },
          perPinVisualDiffs: request.pins.map((pin) => ({
            pinId: pin.id,
            pinNumber: pin.pinNumber,
            label: formatPinChipLabel(pin),
            note: pin.note,
            beforeSnapshot: 'data:image/png;base64,iVBORw0KGgo=',
            afterSnapshot: 'data:image/png;base64,iVBORw0KGgo=',
            playwrightTraceUrl: '/__studio/traces/pin-1.zip',
            durationLabel: '0:04.2',
          })),
          auditReceipt: {
            apiVersion: 'archimancy.audit/v1alpha1',
            application: 'gallery',
            summary: {
              modelsChecked: 2,
              rlsProtectedModels: 2,
              queriesChecked: 1,
              operationsChecked: 4,
              errors: 0,
              warnings: 0,
            },
            findings: [],
          },
        };
      },
    };

    // Self-review must be rejected immediately.
    const selfReviewer: WorkbenchIsolatedReviewer = {
      id: 'author-agent-v1',
      async review() {
        throw new Error('should never execute');
      },
    };
    expect(() => createStudioWorkbench({
      workspace,
      agentRunner: authorRunner,
      isolatedReviewer: selfReviewer,
    })).toThrow(/WORKBENCH_SELF_REVIEW_FORBIDDEN/u);

    // Pass 1 returns 1 high-severity finding -> MUST block ready_for_human and acceptRun.
    // Pass 2 (after remediation) returns 0 high / 1 low -> transitions to ready_for_human.
    let reviewPass = 0;
    const isolatedReviewer: WorkbenchIsolatedReviewer = {
      id: 'isolated-reviewer-v1',
      async review(_request, output) {
        reviewPass += 1;
        if (reviewPass === 1) {
          return {
            reviewerId: 'isolated-reviewer-v1',
            authorRunnerId: output.authorRunnerId,
            reviewedAt: new Date().toISOString(),
            findings: [{
              id: 'f-1',
              severity: 'high',
              file: 'src/components/CardThumbnail.tsx',
              line: 58,
              summary: 'Unbounded image URL bypasses allowlisted asset host check.',
              suggestion: 'Validate asset URL host against the configured media origin.',
            }],
            counts: { high: 1, medium: 0, low: 0 },
            checks: [
              { id: 'rls', label: 'SQL / Query Safety', passed: false },
              { id: 'cow', label: 'COW DB Isolation', passed: true },
            ],
          };
        }
        return {
          reviewerId: 'isolated-reviewer-v1',
          authorRunnerId: output.authorRunnerId,
          reviewedAt: new Date().toISOString(),
          findings: [{
            id: 'f-2',
            severity: 'low',
            file: 'src/components/FilterRail.tsx',
            line: 31,
            summary: 'Extract century range constant to shared catalog types.',
            suggestion: 'Move constant into shared types module.',
          }],
          counts: { high: 0, medium: 0, low: 1 },
          checks: [
            { id: 'rls', label: 'SQL / Query Safety', passed: true },
            { id: 'cow', label: 'COW DB Isolation', passed: true },
            { id: 'imports', label: 'No Unused Imports', passed: true },
          ],
        };
      },
    };

    const observedStates: string[] = [];
    const workbench = createStudioWorkbench({
      workspace,
      agentRunner: authorRunner,
      isolatedReviewer,
      databaseBranching: branching,
      sqlBranchRunner: {
        async query(sql) {
          executedBranchSql.push(sql);
        },
      },
      onRunUpdated: (run) => observedStates.push(run.state),
    });

    workbench.addPin(pin1);
    const blockedRun = await workbench.startRun({
      prompt: 'Show real CC0 artwork and add century filters',
      branchName: 'feat_card_thumbnails',
    });

    // COW DB branch executed before agent run.
    expect(blockedRun.databaseBranch?.backend).toBe('postgres-template');
    expect(blockedRun.databaseBranch?.createdBranchDatabaseName).toBe('gallery_main__branch_feat_card_thumbnails');
    expect(executedBranchSql.some((sql) => sql.includes('WITH TEMPLATE'))).toBe(true);

    // High > 0 fails closed!
    expect(blockedRun.state).toBe('blocked_by_review');
    expect(blockedRun.gateStatus?.passed).toBe(false);
    expect(blockedRun.gateStatus?.gates.isolatedReviewerZeroHigh).toBe(false);
    expect(() => workbench.acceptRun(blockedRun.id)).toThrow(/WORKBENCH_DELIVERABLE_GATE_BLOCKED/u);

    // Remediate and re-review -> high === 0 unlocks ready_for_human + acceptRun!
    const passedRun = await workbench.remediateAndRereview(
      blockedRun.id,
      'Validate image host against configured media origin',
    );
    expect(passedRun.state).toBe('ready_for_human');
    expect(passedRun.gateStatus?.passed).toBe(true);
    expect(passedRun.gateStatus?.gates).toEqual({
      designBrief: true,
      testsPassed: true,
      isolatedReviewerZeroHigh: true,
      perPinVisualDiffsComplete: true,
      auditPassed: true,
    });
    const accepted = workbench.acceptRun(passedRun.id);
    expect(accepted.state).toBe('accepted');
    expect(observedStates).toContain('branching_db');
    expect(observedStates).toContain('blocked_by_review');
    expect(observedStates).toContain('ready_for_human');
    expect(observedStates).toContain('accepted');
  });

  it('(a) serves Studio UI under /__studio, enforces sessionToken + CSRF on /v1/studio/*, and streams SSE /v1/events', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-studio-daemon-'));
    const workspace = defineStudioWorkspace({
      name: 'demo-workspace',
      rootDir: dir,
      repos: [{ id: 'demo-app', path: '.', kind: 'archimancy' }],
    });
    const dummyRunner: WorkbenchAgentRunner = {
      id: 'runner-a',
      async run(request) {
        return {
          authorRunnerId: 'runner-a',
          designBrief: { summary: 'Done', architectureNotes: [], touchedFiles: [] },
          diffSummary: { filesChanged: 1, insertions: 2, deletions: 0, repos: ['demo-app'] },
          contributedTests: { total: 1, passed: 1, failed: 0, files: ['test/demo.test.ts'] },
          perPinVisualDiffs: request.pins.map((pin) => ({
            pinId: pin.id,
            pinNumber: pin.pinNumber,
            label: formatPinChipLabel(pin),
            note: pin.note,
            beforeSnapshot: 'data:image/png;base64,iVBORw0KGgo=',
            afterSnapshot: 'data:image/png;base64,iVBORw0KGgo=',
          })),
          auditReceipt: {
            apiVersion: 'archimancy.audit/v1alpha1',
            application: 'demo-app',
            summary: { modelsChecked: 1, rlsProtectedModels: 1, queriesChecked: 1, operationsChecked: 1, errors: 0, warnings: 0 },
            findings: [],
          },
        };
      },
    };
    const dummyReviewer: WorkbenchIsolatedReviewer = {
      id: 'reviewer-b',
      async review(_req, out) {
        return {
          reviewerId: 'reviewer-b',
          authorRunnerId: out.authorRunnerId,
          reviewedAt: new Date().toISOString(),
          findings: [],
          counts: { high: 0, medium: 0, low: 0 },
          checks: [{ id: 'ok', label: 'All Checks', passed: true }],
        };
      },
    };

    let daemon: Awaited<ReturnType<typeof createDevelopmentDaemon>> | undefined;
    try {
      const workbench = createStudioWorkbench({
        workspace,
        agentRunner: dummyRunner,
        isolatedReviewer: dummyReviewer,
        onRunUpdated: (run) => {
          daemon?.publishEvent('workbench-run-updated', { runId: run.id, state: run.state });
        },
      });
      const studio = createStudioMount({
        workbench,
        getTelemetry: () => buildWarmEditWaterfallFromObservation({
          elapsedMs: 6400,
          phases: [
            { phase: 'preflight-lexical', durationMs: 5 },
            { phase: 'member-links-hit', durationMs: 18, cached: true },
          ],
          heapSamples: [{ timestampMs: 0, usedMiB: 1200, limitMiB: 4096 }],
        }),
      });
      daemon = await createDevelopmentDaemon({
        projectName: 'demo-app',
        workspaceRoot: dir,
        revision: 'rev-1',
        target: 'local',
        port: 3418,
        journalPath: join(dir, 'journal.sqlite'),
        studio,
        appOrigin: 'http://127.0.0.1:3000',
      });
      const activeDaemon = daemon;

      const dispatchInMemory = async (requestOptions: {
        readonly method: string;
        readonly path: string;
        readonly headers?: Readonly<Record<string, string>>;
        readonly body?: string;
        readonly streaming?: boolean;
      }) => {
        const chunks: string[] = [];
        const responseHeaders = new Map<string, string | string[]>();
        // typecast: minimal IncomingMessage fixture for in-process daemon dispatch
        const req = Readable.from(requestOptions.body ? [Buffer.from(requestOptions.body)] : []) as unknown as IncomingMessage;
        Object.assign(req, {
          method: requestOptions.method,
          url: requestOptions.path,
          headers: { host: '127.0.0.1:3418', ...(requestOptions.headers ?? {}) },
        });
        const emitter = new EventEmitter();
        const mockRes = Object.assign(emitter, {
          statusCode: 200,
          headersSent: false,
          writableFinished: false,
          writableEnded: false,
          destroyed: false,
          setHeader(name: string, value: string | string[]) {
            responseHeaders.set(name.toLowerCase(), value);
          },
          flushHeaders() {
            mockRes.headersSent = true;
          },
          write(chunk: string | Buffer) {
            mockRes.headersSent = true;
            chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
            return true;
          },
          end(chunk?: string | Buffer) {
            if (chunk !== undefined) {
              chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
            }
            mockRes.headersSent = true;
            mockRes.writableEnded = true;
            mockRes.writableFinished = true;
            emitter.emit('finish');
            emitter.emit('close');
          },
        });
        // typecast: minimal ServerResponse fixture for in-process daemon dispatch
        const res = mockRes as unknown as ServerResponse;

        const pending = activeDaemon.dispatch(req, res);
        if (!requestOptions.streaming) {
          await pending;
        } else {
          await new Promise((resolveTick) => setTimeout(resolveTick, 10));
        }
        return {
          get status() { return mockRes.statusCode; },
          headers: responseHeaders,
          chunks,
          text: () => chunks.join(''),
          close: async () => {
            res.end();
            await pending;
          },
        };
      };

      // 1. /__studio serves pre-built Studio UI with nonce + session cookie.
      const uiRes = await dispatchInMemory({ method: 'GET', path: '/__studio' });
      expect(uiRes.status).toBe(200);
      const html = uiRes.text();
      expect(html).toContain('Archimancy Studio');
      expect(html).toContain('Observe');
      expect(html).toContain('Annotate');
      expect(html).toContain('Full Experience');
      expect(html).toContain('Pin Diffs');
      expect(html).toContain('Agent Thread');
      expect(String(uiRes.headers.get('set-cookie') ?? '')).toContain('archimancy_dev=');

      // 2. /v1/events rejects unauthenticated requests with 403.
      const unauthSse = await dispatchInMemory({ method: 'GET', path: '/v1/events' });
      expect(unauthSse.status).toBe(403);

      // 3. POST /v1/studio/pins rejects missing CSRF header with 403.
      const noCsrf = await dispatchInMemory({
        method: 'POST',
        path: '/v1/studio/pins',
        headers: {
          authorization: `Bearer ${daemon.sessionToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ pinNumber: 1 }),
      });
      expect(noCsrf.status).toBe(403);

      // 4. Open authenticated SSE stream and verify live event delivery.
      const sseRes = await dispatchInMemory({
        method: 'GET',
        path: '/v1/events',
        headers: { authorization: `Bearer ${daemon.sessionToken}` },
        streaming: true,
      });
      expect(sseRes.status).toBe(200);
      expect(String(sseRes.headers.get('content-type') ?? '')).toContain('text/event-stream');
      expect(sseRes.text()).toContain('event: connected');

      daemon.publishEvent('warm-edit-completed', { elapsedMs: 6400, cached: true });
      expect(sseRes.text()).toContain('event: warm-edit-completed');
      expect(sseRes.text()).toContain('"elapsedMs":6400');

      // 5. Authenticated CSRF-protected pin creation + snapshot works cleanly.
      const createPinRes = await dispatchInMemory({
        method: 'POST',
        path: '/v1/studio/pins',
        headers: {
          authorization: `Bearer ${daemon.sessionToken}`,
          'x-archimancy-csrf': '1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          pinNumber: 1,
          routeUrl: '/items',
          viewport: { width: 1440, height: 900 },
          selector: '#hero-card',
          domSubtreeHtml: '<section id="hero-card">Hello</section>',
          boundingBox: { x: 0, y: 0, width: 400, height: 200 },
          note: 'Align header badge',
        }),
      });
      expect(createPinRes.status).toBe(201);

      const snapRes = await dispatchInMemory({
        method: 'GET',
        path: '/v1/studio/snapshot',
        headers: { authorization: `Bearer ${daemon.sessionToken}` },
      });
      expect(snapRes.status).toBe(200);
      const snap = JSON.parse(snapRes.text());
      expect(snap.pins).toHaveLength(1);
      expect(snap.telemetry.badgeLabel).toBe('Warm Edit: 6.4s');

      await sseRes.close();
    } finally {
      await daemon?.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('(e) validates DOM pin overlay packets, warm-edit waterfall, DX-2 diagnostics, manifest linker checklist, and zero elkjs', async () => {
    const pkgManifest = JSON.parse(await readFile(join(pkgRoot, 'package.json'), 'utf8'));
    expect(pkgManifest.dependencies?.elkjs).toBeUndefined();
    expect(pkgManifest.sideEffects).toBe(false);

    // Overlay dev-only guard.
    expect(isStudioOverlayEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(isStudioOverlayEnabled({ NODE_ENV: 'development' })).toBe(true);

    // Source location + selector helpers.
    expect(extractSourceLocationFromValue('src/components/Card.tsx:42:7')).toEqual({
      file: 'src/components/Card.tsx',
      line: 42,
      column: 7,
    });
    expect(extractSourceLocationFromValue({ fileName: 'src/Filter.tsx', lineNumber: 18, columnNumber: 3 })).toEqual({
      file: 'src/Filter.tsx',
      line: 18,
      column: 3,
    });
    expect(buildCssSelectorPath([
      { tag: 'main', classes: ['catalog'] },
      { tag: 'article', testId: 'card-42' },
    ])).toBe('main.catalog > [data-testid="card-42"]');

    // Warm-edit waterfall + V8 heap sparkline.
    const waterfall = buildWarmEditWaterfallFromObservation({
      observation: {
        elapsedMs: 6400,
        phases: [
          { phase: 'preflight-lexical', durationMs: 5 },
          { phase: 'esbuild-cached', durationMs: 0, cached: true },
          { phase: 'member-links-hit', durationMs: 18, cached: true },
          { phase: 'agent-patch-hmr', durationMs: 4100 },
          { phase: 'playwright-verify', durationMs: 2200 },
        ],
        heapSamples: [
          { timestampMs: 0, usedMiB: 980, limitMiB: 4096 },
          { timestampMs: 3000, usedMiB: 1210.4, limitMiB: 4096 },
        ],
      },
    });
    expect(waterfall.badgeLabel).toBe('Warm Edit: 6.4s');
    expect(waterfall.phases).toHaveLength(5);
    expect(waterfall.latestHeapMiB).toBe(1210.4);

    // DX-2 diagnostic click-to-editor card.
    const diag = parseActionableDiagnosticForStudio(
      [
        'EXECUTION_SERVICE_IDENTITY_MISMATCH: Stream processor cannot admit envelope.',
        '  at: src/features/dispatch/coordinator.ts:42:3',
        '  why: Service identity is missing Ticket.update.',
        '  fix: Grant WorkerIdentity Ticket.update via WorkerIdentity.can(...).',
        '  example:',
        '    WorkerIdentity.can(Ticket.update);',
      ].join('\n'),
      '/workspace/demo',
    );
    expect(diag.code).toBe('EXECUTION_SERVICE_IDENTITY_MISMATCH');
    expect(diag.file).toBe('src/features/dispatch/coordinator.ts');
    expect(diag.line).toBe(42);
    expect(diag.editorLinks?.vscode).toBe('vscode://file/workspace/demo/src/features/dispatch/coordinator.ts:42:3');
    expect(diag.why).toContain('Ticket.update');
    expect(diag.fix).toContain('WorkerIdentity.can');
    expect(diag.example).toContain('WorkerIdentity.can(Ticket.update)');

    // Guardrail #1 Manifest Linker checklist.
    const checklist = buildManifestLinkerChecklist([
      { code: 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH', message: 'Two Secrets mounted in namespace.' },
    ]);
    expect(checklist.find((item) => item.code === 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH')?.status).toBe('fail');
    expect(checklist.find((item) => item.code === 'MANIFEST_LINK_UNSAFE_RUNTIME_URL')?.status).toBe('pass');
  });
});
