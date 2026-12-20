import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DevelopmentStudioMount } from '@archimancy/dev';
import { type CreateStudioDomPinInput, createStudioDomPinPacket } from './overlay/index.js';
import type {
  StudioDiagnosticCard,
  StudioManifestLinkerCheckItem,
  StudioWarmEditWaterfall,
} from './telemetry.js';
import type {
  StartWorkbenchRunInput,
  StudioWorkbenchController,
} from './workbench/index.js';

export interface CreateStudioMountOptions {
  readonly workbench: StudioWorkbenchController;
  readonly getTelemetry?: () => Promise<StudioWarmEditWaterfall | undefined> | StudioWarmEditWaterfall | undefined;
  readonly getDiagnostics?: () => Promise<readonly StudioDiagnosticCard[]> | readonly StudioDiagnosticCard[];
  readonly getManifestChecks?: () => Promise<readonly StudioManifestLinkerCheckItem[]> | readonly StudioManifestLinkerCheckItem[];
  /** Optional custom directory containing pre-built Studio client assets (`index.html`, `studio.css`, `studio.js`). */
  readonly clientDir?: string;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function defaultClientDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const adjacent = join(here, 'client');
  if (existsSync(adjacent)) return adjacent;
  const srcFallback = resolve(here, '..', 'src', 'client');
  if (existsSync(srcFallback)) return srcFallback;
  return adjacent;
}

function safeAssetFilePath(rootDir: string, pathname: string): string | undefined {
  const relative = pathname === '/' || pathname === '' ? 'index.html' : pathname.replace(/^\/+/u, '');
  const normalized = normalize(relative);
  if (normalized.startsWith('..') || normalized.includes('\0')) return undefined;
  const target = resolve(rootDir, normalized);
  if (!target.startsWith(resolve(rootDir))) return undefined;
  return target;
}

/**
 * Creates a `DevelopmentStudioMount` ready to pass directly into
 * `@archimancy/dev`'s `createDevelopmentDaemon({ ..., studio })`, serving
 * pre-built Studio client assets under `/__studio` and authenticated Workbench
 * & Telemetry REST endpoints under `/v1/studio/*`.
 */
export function createStudioMount(options: CreateStudioMountOptions): DevelopmentStudioMount {
  const assetRoot = resolve(options.clientDir ?? defaultClientDir());

  const mount: DevelopmentStudioMount = {
    async serveAsset(pathname, context) {
      const filePath = safeAssetFilePath(assetRoot, pathname);
      if (!filePath) return undefined;
      try {
        const raw = await readFile(filePath);
        const ext = extname(filePath).toLowerCase();
        const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
        if (ext === '.html') {
          const rendered = raw
            .toString('utf8')
            .replaceAll('__ARCHIMANCY_STUDIO_NONCE__', context.scriptNonce)
            .replaceAll('__ARCHIMANCY_STUDIO_APP_ORIGIN__', context.appOrigin ?? '');
          return { status: 200, contentType, body: rendered };
        }
        return { status: 200, contentType, body: raw };
      } catch {
        return undefined;
      }
    },

    async handleApi(request) {
      const { method, pathname } = request;

      if (method === 'GET' && (pathname === '/snapshot' || pathname === '/')) {
        const [telemetry, diagnostics, manifestChecks] = await Promise.all([
          options.getTelemetry?.(),
          options.getDiagnostics?.(),
          options.getManifestChecks?.(),
        ]);
        return {
          status: 200,
          body: {
            apiVersion: 'archimancy.studioSnapshot/v1alpha1',
            workspace: options.workbench.workspace,
            pins: options.workbench.getPins(),
            thread: options.workbench.getThread(),
            runs: options.workbench.listRuns(),
            ...(telemetry ? { telemetry } : {}),
            diagnostics: diagnostics ?? [],
            manifestChecks: manifestChecks ?? [],
          },
        };
      }

      if (method === 'GET' && pathname === '/workspace') {
        return { status: 200, body: { workspace: options.workbench.workspace } };
      }

      if (method === 'GET' && pathname === '/pins') {
        return { status: 200, body: { pins: options.workbench.getPins() } };
      }

      if (method === 'POST' && pathname === '/pins') {
        // typecast: createStudioDomPinPacket validates every required field at runtime.
        const pin = createStudioDomPinPacket(request.body as CreateStudioDomPinInput);
        options.workbench.addPin(pin);
        return { status: 201, body: { pin } };
      }

      const deletePinMatch = /^\/pins\/([^/]+)$/u.exec(pathname);
      if (method === 'DELETE' && deletePinMatch?.[1]) {
        const removed = options.workbench.removePin(decodeURIComponent(deletePinMatch[1]));
        return { status: removed ? 200 : 404, body: { removed } };
      }

      if (method === 'GET' && pathname === '/runs') {
        return { status: 200, body: { runs: options.workbench.listRuns() } };
      }

      if (method === 'POST' && pathname === '/runs') {
        // typecast: startRun validates prompt, repo IDs, and pin IDs at runtime.
        const run = await options.workbench.startRun(request.body as StartWorkbenchRunInput);
        return { status: 201, body: { run } };
      }

      const remediateMatch = /^\/runs\/([^/]+)\/remediate$/u.exec(pathname);
      if (method === 'POST' && remediateMatch?.[1]) {
        const bodyObj = request.body as Readonly<Record<string, unknown>> | undefined; // typecast: guarded check next line
        const prompt = typeof bodyObj?.prompt === 'string' ? bodyObj.prompt : '';
        const run = await options.workbench.remediateAndRereview(
          decodeURIComponent(remediateMatch[1]),
          prompt,
        );
        return { status: 200, body: { run } };
      }

      const acceptMatch = /^\/runs\/([^/]+)\/accept$/u.exec(pathname);
      if (method === 'POST' && acceptMatch?.[1]) {
        const run = options.workbench.acceptRun(decodeURIComponent(acceptMatch[1]));
        return { status: 200, body: { run } };
      }

      const discardMatch = /^\/runs\/([^/]+)\/discard$/u.exec(pathname);
      if (method === 'POST' && discardMatch?.[1]) {
        const run = options.workbench.discardRun(decodeURIComponent(discardMatch[1]));
        return { status: 200, body: { run } };
      }

      if (method === 'GET' && pathname === '/telemetry') {
        const [telemetry, diagnostics, manifestChecks] = await Promise.all([
          options.getTelemetry?.(),
          options.getDiagnostics?.(),
          options.getManifestChecks?.(),
        ]);
        return {
          status: 200,
          body: {
            ...(telemetry ? { telemetry } : {}),
            diagnostics: diagnostics ?? [],
            manifestChecks: manifestChecks ?? [],
          },
        };
      }

      return undefined;
    },
  };
  return Object.freeze(mount);
}
