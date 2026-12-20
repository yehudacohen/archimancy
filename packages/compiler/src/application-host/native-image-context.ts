import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeRuntimeInstallation, nativeRuntimeInstallSelector, type NativeRuntimeInstallPackage } from '../bundling/native-runtime-installation.js';
import { inspectInstalledRuntimePackages, packageImportName } from '../bundling/native-runtime-package.js';
import { captureNativeImportAnchors, capturedServerRuntimeModules, rewriteCapturedNativeImports } from './native-external-imports.js';

export function isCapturedApplicationModule(path: string): boolean {
  return /\.[cm]?js$/u.test(path) && !path.split('/').includes('node_modules');
}

export async function capturedApplicationNativeImage(entrypoint: string,
  files: readonly { readonly path: string; readonly content: Buffer }[], sourceEntrypoint: string) {
  const directory = dirname(entrypoint);
  const server = new Set(files.flatMap(file => directory === '.' || file.path.startsWith(directory + '/') ? [file.path] : []));
  const modules = new Set(capturedServerRuntimeModules(files, server, new Set(), entrypoint));
  const sources = files.filter(file => modules.has(file.path));
  const selector = nativeRuntimeInstallSelector(sourceEntrypoint);
  const anchors = (await captureNativeImportAnchors(sources, sourceEntrypoint,
    selector.hasPlatformOptionalDependency)).filter(anchor => !anchor.closureMember);
  if (!anchors.length) return undefined;

  const packages = inspectInstalledRuntimePackages();
  const selected = new Map<string, NativeRuntimeInstallPackage>();
  const imports = new Map(anchors.map(anchor => {
    const name = packageImportName(anchor.specifier);
    const pkg = packages.containing(fileURLToPath(anchor.fileUrl), name);
    const locked = pkg && selector.select(pkg);
    if (!name || !locked) throw new Error('NATIVE_RUNTIME_IMAGE_INSTALLATION_REQUIRED: package=' + (name ?? 'captured addon'));
    selected.set(locked.alias, locked);
    return [anchor, locked.alias + anchor.specifier.slice(name.length)];
  }));
  const installation = nativeRuntimeInstallation([...selected.values()]);
  if (!installation) throw new Error('NATIVE_RUNTIME_LOCK_SELECTION_MISSING');
  const rewritten = new Map<string, string>();
  for (const file of sources) {
    const code = rewriteCapturedNativeImports(file.content, anchors, anchor => {
      const reference = imports.get(anchor);
      if (!reference) throw new Error('NATIVE_RUNTIME_LOCK_SELECTION_MISSING');
      return reference;
    });
    if (code !== file.content.toString('utf8')) rewritten.set(file.path, code);
  }
  return { installation, rewritten };
}
