import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { StudioDomBoundingBox, StudioDomPinPacket } from '../overlay/index.js';
import type { WorkbenchPerPinVisualDiff } from './index.js';

export interface StudioProofViewport {
  readonly name: 'desktop' | 'laptop' | 'mobile' | string;
  readonly width: number;
  readonly height: number;
}

export const STUDIO_PROOF_VIEWPORTS: readonly StudioProofViewport[] = Object.freeze([
  Object.freeze({ name: 'desktop', width: 1440, height: 900 }),
  Object.freeze({ name: 'laptop', width: 1280, height: 800 }),
  Object.freeze({ name: 'mobile', width: 390, height: 844 }),
]);

export interface StudioProofPageDriver {
  setViewportSize(size: { readonly width: number; readonly height: number }): Promise<void>;
  goto(url: string): Promise<void>;
  screenshotFullPage(outputPath: string): Promise<void>;
  /**
   * Captures a tight element screenshot for `selector`, optionally falling back
   * to `fallbackClip` if the selector is absent or replaced during the edit.
   */
  screenshotElement(
    selector: string,
    outputPath: string,
    fallbackClip?: StudioDomBoundingBox,
  ): Promise<{ readonly matchedSelector: boolean }>;
  close(): Promise<void>;
}

export interface StudioProofContextDriver {
  startTracing(options: { readonly screenshots: boolean; readonly snapshots: boolean }): Promise<void>;
  stopTracing(options: { readonly path: string }): Promise<void>;
  newPage(): Promise<StudioProofPageDriver>;
  close(): Promise<void>;
}

export interface StudioProofBrowserDriver {
  newContext(options?: { readonly viewport?: { readonly width: number; readonly height: number } }): Promise<StudioProofContextDriver>;
  close?(): Promise<void>;
}

export interface CaptureWorkbenchVisualProofOptions {
  readonly runId: string;
  readonly artifactDir: string;
  /** Loopback preview base URL (e.g. `http://127.0.0.1:5173`). Strictly loopback-only. */
  readonly baseUrl: string;
  readonly phase: 'before' | 'after';
  readonly pins: readonly StudioDomPinPacket[];
  readonly driver: StudioProofBrowserDriver;
  readonly viewports?: readonly StudioProofViewport[];
  readonly traceFileName?: string;
}

export interface StudioCapturedViewportScreenshot {
  readonly viewport: string;
  readonly width: number;
  readonly height: number;
  readonly routeUrl: string;
  readonly filePath: string;
}

export interface StudioCapturedPinScreenshot {
  readonly pinId: string;
  readonly pinNumber: number;
  readonly viewport: string;
  readonly width: number;
  readonly height: number;
  readonly selector: string;
  readonly matchedSelector: boolean;
  readonly filePath: string;
}

export interface StudioVisualProofCapture {
  readonly apiVersion: 'archimancy.studioVisualProof/v1alpha1';
  readonly runId: string;
  readonly phase: 'before' | 'after';
  readonly proofDir: string;
  readonly tracePath: string;
  readonly durationMs: number;
  readonly fullPageScreenshots: readonly StudioCapturedViewportScreenshot[];
  readonly perPinScreenshots: readonly StudioCapturedPinScreenshot[];
}

export interface PlaywrightLikePage {
  setViewportSize(size: { readonly width: number; readonly height: number }): Promise<void>;
  goto(url: string, options?: { readonly waitUntil?: string }): Promise<unknown>;
  screenshot(options: { readonly path: string; readonly fullPage?: boolean; readonly clip?: StudioDomBoundingBox }): Promise<unknown>;
  locator(selector: string): {
    first(): {
      count(): Promise<number>;
      screenshot(options: { readonly path: string }): Promise<unknown>;
    };
  };
  close(): Promise<void>;
}

export interface PlaywrightLikeContext {
  readonly tracing: {
    start(options: { readonly screenshots?: boolean; readonly snapshots?: boolean }): Promise<void>;
    stop(options: { readonly path: string }): Promise<void>;
  };
  newPage(): Promise<PlaywrightLikePage>;
  close(): Promise<void>;
}

export interface PlaywrightLikeBrowser {
  newContext(options?: { readonly viewport?: { readonly width: number; readonly height: number } }): Promise<PlaywrightLikeContext>;
  close(): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function validateLoopbackBaseUrl(baseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`STUDIO_PROOF_BASE_URL_INVALID: Invalid proof baseUrl ${JSON.stringify(baseUrl)}.`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `STUDIO_PROOF_BASE_URL_NON_LOOPBACK: Studio visual proof capture is restricted to loopback URLs; received ${JSON.stringify(baseUrl)}.`,
    );
  }
  return parsed;
}

function sanitizeSegment(raw: string, label: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    throw new Error(`STUDIO_PROOF_INVALID_SEGMENT: Invalid ${label} segment ${JSON.stringify(raw)}.`);
  }
  return cleaned;
}

function resolveRouteUrl(base: URL, routeUrl: string): string {
  const normalized = routeUrl.startsWith('/') ? routeUrl : `/${routeUrl}`;
  return new URL(normalized, base).toString();
}

/**
 * Wraps a real Playwright `Browser` instance into a `StudioProofBrowserDriver`
 * without introducing a hard compile-time dependency on `playwright`.
 */
export function createPlaywrightProofDriver(browser: PlaywrightLikeBrowser): StudioProofBrowserDriver {
  return {
    async newContext(options) {
      const ctx = await browser.newContext(options);
      return {
        startTracing: (traceOpts) => ctx.tracing.start(traceOpts),
        stopTracing: (traceOpts) => ctx.tracing.stop(traceOpts),
        async newPage() {
          const page = await ctx.newPage();
          return {
            setViewportSize: (size) => page.setViewportSize(size),
            async goto(url) {
              await page.goto(url, { waitUntil: 'networkidle' });
            },
            async screenshotFullPage(outputPath) {
              await page.screenshot({ path: outputPath, fullPage: true });
            },
            async screenshotElement(selector, outputPath, fallbackClip) {
              const target = page.locator(selector).first();
              const count = await target.count();
              if (count > 0) {
                await target.screenshot({ path: outputPath });
                return { matchedSelector: true };
              }
              await page.screenshot({
                path: outputPath,
                ...(fallbackClip && fallbackClip.width > 0 && fallbackClip.height > 0
                  ? { clip: fallbackClip }
                  : { fullPage: false }),
              });
              return { matchedSelector: false };
            },
            close: () => page.close(),
          };
        },
        close: () => ctx.close(),
      };
    },
    close: () => browser.close(),
  };
}

/**
 * Captures full-page + per-pin element screenshots across viewports (`1440px`,
 * `1280px`, `390px` by default) along with a Playwright trace ZIP archive into
 * `<artifactDir>/<runId>/proof/`.
 */
export async function captureWorkbenchVisualProof(
  options: CaptureWorkbenchVisualProofOptions,
): Promise<StudioVisualProofCapture> {
  const startedAt = Date.now();
  const baseUrl = validateLoopbackBaseUrl(options.baseUrl);
  const safeRunId = sanitizeSegment(options.runId, 'runId');
  const viewports = options.viewports && options.viewports.length > 0
    ? options.viewports
    : STUDIO_PROOF_VIEWPORTS;
  const proofDir = resolve(options.artifactDir, safeRunId, 'proof');
  await mkdir(proofDir, { recursive: true });

  const traceFileName = sanitizeSegment(options.traceFileName ?? `${options.phase}-trace.zip`, 'traceFileName');
  const tracePath = join(proofDir, traceFileName);
  const routes = options.pins.length > 0
    ? [...new Set(options.pins.map((pin) => pin.routeUrl || '/'))]
    : ['/'];

  const fullPageScreenshots: StudioCapturedViewportScreenshot[] = [];
  const perPinScreenshots: StudioCapturedPinScreenshot[] = [];

  const firstViewport = viewports[0] ?? STUDIO_PROOF_VIEWPORTS[0];
  const context = await options.driver.newContext(
    firstViewport ? { viewport: { width: firstViewport.width, height: firstViewport.height } } : undefined,
  );

  try {
    await context.startTracing({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    try {
      for (const viewport of viewports) {
        const safeViewport = sanitizeSegment(`${viewport.name}-${viewport.width}px`, 'viewport');
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        for (let routeIndex = 0; routeIndex < routes.length; routeIndex += 1) {
          const routeUrl = routes[routeIndex] ?? '/';
          await page.goto(resolveRouteUrl(baseUrl, routeUrl));
          const routeSuffix = routes.length > 1 ? `-r${routeIndex + 1}` : '';
          const fullPath = join(proofDir, `${options.phase}-full-${safeViewport}${routeSuffix}.png`);
          await page.screenshotFullPage(fullPath);
          fullPageScreenshots.push(Object.freeze({
            viewport: viewport.name,
            width: viewport.width,
            height: viewport.height,
            routeUrl,
            filePath: fullPath,
          }));

          const matchingPins = options.pins.filter((pin) => (pin.routeUrl || '/') === routeUrl);
          for (const pin of matchingPins) {
            const pinFile = join(proofDir, `${options.phase}-pin-${pin.pinNumber}-${safeViewport}.png`);
            const shot = await page.screenshotElement(pin.selector, pinFile, pin.boundingBox);
            perPinScreenshots.push(Object.freeze({
              pinId: pin.id,
              pinNumber: pin.pinNumber,
              viewport: viewport.name,
              width: viewport.width,
              height: viewport.height,
              selector: pin.selector,
              matchedSelector: shot.matchedSelector,
              filePath: pinFile,
            }));
          }
        }
      }
    } finally {
      await page.close();
    }
    await context.stopTracing({ path: tracePath });
  } finally {
    await context.close();
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  const manifestPath = join(proofDir, `${options.phase}-manifest.json`);
  const capture: StudioVisualProofCapture = Object.freeze({
    apiVersion: 'archimancy.studioVisualProof/v1alpha1' as const,
    runId: safeRunId,
    phase: options.phase,
    proofDir,
    tracePath,
    durationMs,
    fullPageScreenshots: Object.freeze(fullPageScreenshots),
    perPinScreenshots: Object.freeze(perPinScreenshots),
  });
  await writeFile(manifestPath, `${JSON.stringify(capture, null, 2)}\n`, 'utf8');
  return capture;
}

/**
 * Pairs Before and After visual proof captures into `WorkbenchPerPinVisualDiff[]`
 * ready to plug directly into `WorkbenchAgentRunOutput.perPinVisualDiffs` and
 * `evaluateWorkbenchDeliverableGates`.
 */
export function assemblePerPinVisualDiffs(
  pins: readonly StudioDomPinPacket[],
  beforeCapture: StudioVisualProofCapture,
  afterCapture: StudioVisualProofCapture,
  options: { readonly primaryViewport?: string } = {},
): readonly WorkbenchPerPinVisualDiff[] {
  const primaryViewport = options.primaryViewport ?? 'desktop';
  const totalDurationSeconds = ((beforeCapture.durationMs + afterCapture.durationMs) / 1000).toFixed(1);

  return Object.freeze(
    pins.map((pin) => {
      const beforeMatch = beforeCapture.perPinScreenshots.find(
        (item) => item.pinId === pin.id && item.viewport === primaryViewport,
      ) ?? beforeCapture.perPinScreenshots.find((item) => item.pinId === pin.id);
      const afterMatch = afterCapture.perPinScreenshots.find(
        (item) => item.pinId === pin.id && item.viewport === primaryViewport,
      ) ?? afterCapture.perPinScreenshots.find((item) => item.pinId === pin.id);

      const label = pin.sourceLocation
        ? `${pin.sourceLocation.file}:${pin.sourceLocation.line}`
        : pin.selector;

      return Object.freeze({
        pinId: pin.id,
        pinNumber: pin.pinNumber,
        label,
        note: pin.note,
        beforeSnapshot: beforeMatch?.filePath ?? '',
        afterSnapshot: afterMatch?.filePath ?? '',
        playwrightTraceUrl: afterCapture.tracePath,
        durationLabel: `${totalDurationSeconds}s`,
      });
    }),
  );
}
