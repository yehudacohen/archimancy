import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Result } from '@archimancy/core';
import { canonicalSatelliteWitWorld } from '@archimancy/runtime-contract';
import { type HandlerBundlePortabilityPolicy, bundleHandlerEntrypoint } from '../bundling/index.js';
import { emitSatelliteWitArtifact } from '../runtime-contract/index.js';

export interface WasmComponentArtifactOptions {
  readonly javascriptBundlePath: string;
  readonly witPath: string;
  readonly outDir: string;
  readonly fileName?: string;
  readonly worldName?: string;
  readonly disableFeatures?: readonly ('stdio' | 'random' | 'clocks' | 'http' | 'fetch-event')[];
}

export interface WasmComponentArtifact {
  readonly path: string;
  readonly digest: string;
  readonly imports: readonly unknown[];
  readonly backend: 'componentize-js';
}

export interface SatelliteWasmComponentArtifactOptions {
  /** TypeScript or JavaScript module exporting `handle(inputJson: string): string`. */
  readonly entrypoint: string;
  readonly outDir: string;
  readonly fileName?: string;
  readonly portability?: HandlerBundlePortabilityPolicy;
  readonly portabilitySourceRoot?: string;
}

export interface SatelliteWasmComponentArtifact extends WasmComponentArtifact {
  readonly javascriptBundlePath: string;
  readonly witPath: string;
  readonly witDigest: string;
}

/**
 * Bundles a satellite entrypoint and builds it into an `archimancy:satellite`
 * component. The component has no HTTP or fetch support: a satellite reaches
 * the network only through the host's `host-tls` and `host-tunnel`.
 */
export async function emitSatelliteWasmComponentArtifact(options: SatelliteWasmComponentArtifactOptions): Promise<Result<SatelliteWasmComponentArtifact>> {
  const bundle = await bundleHandlerEntrypoint({
    entrypoint: options.entrypoint,
    outDir: join(options.outDir, 'bundle'),
    ...(options.portability ? { portability: options.portability } : {}),
    ...(options.portabilitySourceRoot ? { portabilitySourceRoot: options.portabilitySourceRoot } : {}),
  });
  if (!bundle.ok) return bundle;

  const wit = await emitSatelliteWitArtifact({ outDir: join(options.outDir, 'contract') });
  if (!wit.ok) return wit;

  const component = await emitWasmComponentArtifact({
    javascriptBundlePath: bundle.value.javascriptBundlePath,
    witPath: wit.value.path,
    outDir: options.outDir,
    fileName: options.fileName ?? 'satellite.wasm',
    worldName: canonicalSatelliteWitWorld,
    disableFeatures: ['http', 'fetch-event'],
  });
  if (!component.ok) return component;

  return {
    ok: true,
    value: { ...component.value, javascriptBundlePath: bundle.value.javascriptBundlePath, witPath: wit.value.path, witDigest: wit.value.digest },
  };
}

export async function emitWasmComponentArtifact(options: WasmComponentArtifactOptions): Promise<Result<WasmComponentArtifact>> {
  const path = join(options.outDir, options.fileName ?? 'handler.wasm');

  try {
    await mkdir(dirname(path), { recursive: true });
    const witWorld = await readFile(options.witPath, 'utf8');
    const componentizeOptions = {
      sourcePath: options.javascriptBundlePath,
      witWorld,
      worldName: options.worldName ?? 'handler',
      disableFeatures: [...(options.disableFeatures ?? [])],
      env: false,
    };
    // Keep this optional backend out of ordinary Local/query compiler startup.
    // Its native/opaque dependencies are selected only for actual WASM emission.
    // static-import-exception: optional heavy dependency, loaded only for a component build.
    const { componentize } = await import('@bytecodealliance/componentize-js');
    const output = await componentize(componentizeOptions);

    await writeFile(path, output.component);

    return {
      ok: true,
      value: {
        path,
        digest: `sha256:${createHash('sha256').update(output.component).digest('hex')}`,
        imports: output.imports,
        backend: 'componentize-js',
      },
    };
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'BUNDLE_INVALID',
        message: cause instanceof Error ? cause.message : 'ComponentizeJS failed to emit a WASM component.',
        severity: 'error',
        context: {},
      },
    };
  }
}
