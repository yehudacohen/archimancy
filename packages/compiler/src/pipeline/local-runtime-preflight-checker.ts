import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installedCompilerEsbuildNativeAsset } from '../bundling/compiler-execution-toolchain-assets.js';

/** Bind positive lexical proofs to the fixed checker and its loaded parsers.
 * The parser child uses the original esbuild supplier and a closed environment.
 * Re-observe the file identities across the joined child before keeping a
 * proof. The actual artifact bytes and imports are checked on every request. */
export async function localRuntimePreflightCheckerIdentity(entry: URL): Promise<string | undefined> {
  try {
    const core = new URL('./local-runtime-preflight-core.js', entry);
    const sdk = new URL('../bundling/compiler-esbuild-api.js', entry);
    const require = createRequire(sdk);
    const files = [fileURLToPath(entry), fileURLToPath(core),
      fileURLToPath(new URL('./generated-runtime-binding-preflight.js', entry)),
      fileURLToPath(sdk), fileURLToPath(new URL('../bundling/compiler-owned-api-port.js', entry)),
      createRequire(core).resolve('typescript'), require.resolve('esbuild'), installedCompilerEsbuildNativeAsset(sdk).path,
      process.execPath];
    const observed = await Promise.all(files.map(async path => {
      const physical = await realpath(path), stamp = await lstat(physical, { bigint: true });
      if (!stamp.isFile() || await realpath(path) !== physical) throw new Error('LOCAL_RUNTIME_PREFLIGHT_CHECKER_UNAVAILABLE');
      return [path, physical, ...[stamp.dev, stamp.ino, stamp.size, stamp.mode, stamp.mtimeNs, stamp.ctimeNs].map(String)];
    }));
    return createHash('sha256').update(JSON.stringify([process.version, process.versions.v8,
      process.arch, process.platform, observed])).digest('hex');
  } catch {
    return undefined;
  }
}
