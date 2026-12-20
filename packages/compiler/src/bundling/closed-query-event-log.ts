import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { OnResolveArgs, Plugin } from 'esbuild';

const publisher = '@archimancy/runtime-nats/event-log';
const namespace = 'archimancy-closed-query-event-log';
const builtinNamespace = namespace + '-node';
const marker = '__archimancyClosedEventLogResolution';

const publisherDependencies = new Map([
  ['@nats-io/transport-node', { name: '@nats-io/transport-node', version: '3.4.0', entry: 'index.js' }],
  ['@nats-io/jetstream', { name: '@nats-io/jetstream', version: '3.4.0', entry: 'lib/mod.js' }],
  ['@nats-io/nats-core', { name: '@nats-io/nats-core', version: '3.4.0', entry: 'lib/mod.js' }],
  ['@nats-io/nats-core/internal', { name: '@nats-io/nats-core', version: '3.4.0', entry: 'lib/internal_mod.js' }],
  ['@nats-io/nkeys', { name: '@nats-io/nkeys', version: '2.0.3', entry: 'lib/mod.js' }],
  ['@nats-io/nuid', { name: '@nats-io/nuid', version: '3.0.0', entry: 'lib/mod.js' }],
  ['tweetnacl', { name: 'tweetnacl', version: '1.0.3', entry: 'nacl-fast.js' }],
]);
const transport = '@nats-io/transport-node';
const jetstream = '@nats-io/jetstream';
const dependencies = new Map([
  [transport, new Set(['@nats-io/nats-core/internal'])],
  [jetstream, new Set(['@nats-io/nats-core', '@nats-io/nats-core/internal'])],
  ['@nats-io/nats-core', new Set(['@nats-io/nkeys', '@nats-io/nuid'])],
  ['@nats-io/nkeys', new Set(['tweetnacl'])],
]);
const transportBuiltins = new Set(['node:net', 'node:tls', 'node:dns', 'node:fs', 'node:path']);
const unsupported = () => ({ errors: [{ text: 'CLOSED_QUERY_EVENT_LOG_DEPENDENCY_UNSUPPORTED' }] });
const within = (root: string, file: string) => {
  const name = relative(root, file);
  return name !== '' && !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
};

async function sourceBytes(path: string, maximum = 1024 * 1024): Promise<string> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.size > BigInt(maximum)) throw new Error('CLOSED_QUERY_EVENT_LOG_MODULE');
  const descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same = (next: typeof before) => before.dev === next.dev && before.ino === next.ino
      && before.size === next.size && before.mode === next.mode && before.uid === next.uid
      && before.mtimeNs === next.mtimeNs && before.ctimeNs === next.ctimeNs;
    if (!same(await descriptor.stat({ bigint: true }))) throw new Error('CLOSED_QUERY_EVENT_LOG_MODULE');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let used = 0;
    while (used < bytes.length) {
      const result = await descriptor.read(bytes, used, bytes.length - used, null);
      if (!result.bytesRead) break;
      used += result.bytesRead;
    }
    if (BigInt(used) !== before.size || !same(await descriptor.stat({ bigint: true }))
      || !same(await lstat(path, { bigint: true }))) throw new Error('CLOSED_QUERY_EVENT_LOG_MODULE');
    return bytes.subarray(0, used).toString('utf8');
  } finally {
    await descriptor.close();
  }
}

/** The fixed gateway event publisher passes servers and inline authentication.
 * It does not expose client certificate filenames. Keep its known wire
 * transport, but give this instance static Node imports and no file reader. */
export function closedQueryEventLogPlugin(entrypoint: string): Plugin {
  return { name: namespace, setup(build) {
    const factories = new Set<string>();
    const roles = new Map<string, { root: string; name: string }>();
    build.onStart(() => { factories.clear(); roles.clear(); });
    const resolve = async (args: OnResolveArgs) => {
      const result = await build.resolve(args.path, {
        importer: args.importer, resolveDir: args.resolveDir, kind: args.kind,
        namespace: 'file', pluginData: { [marker]: true },
      });
      return result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)
        ? undefined
        : { ...result, path: await realpath(result.path) };
    };
    const selectPackage = async (args: OnResolveArgs) => {
      const expected = publisherDependencies.get(args.path);
      const result = expected && await resolve(args);
      if (!expected || !result?.path.endsWith(sep + expected.entry)) return unsupported();
      const root = result.path.slice(0, -expected.entry.length - 1);
      const metadata = JSON.parse(await sourceBytes(join(root, 'package.json'), 64 * 1024));
      if (metadata.name !== expected.name || metadata.version !== expected.version) return unsupported();
      roles.set(result.path, { root, name: expected.name });
      return { path: result.path, namespace };
    };
    build.onResolve({ filter: /^@archimancy\/runtime-nats\/event-log$/, namespace: 'file' }, async args => {
      if (args.importer !== entrypoint || args.pluginData?.[marker]) return undefined;
      const result = await resolve(args);
      if (!result || !['event-log.ts', 'event-log.js'].some(member => result.path.endsWith(sep + member))) return unsupported();
      factories.add(result.path);
      return result;
    });
    build.onResolve({ filter: /^@nats-io\/(transport-node|jetstream|nats-core)$/, namespace: 'file' }, args =>
      factories.has(args.importer) && !args.pluginData?.[marker] ? selectPackage(args) : undefined,
    );
    build.onResolve({ filter: /.*/, namespace }, async args => {
      const role = roles.get(args.importer);
      if (!role) return unsupported();
      const member = relative(role.root, args.importer).split(sep).join('/');
      if (args.kind === 'require-call' && (role.name === transport && member === 'lib/node_transport.js' && transportBuiltins.has(args.path)
        || role.name === 'tweetnacl' && member === 'nacl-fast.js' && args.path === 'crypto')) {
        return { path: args.path === 'crypto' ? 'node:crypto' : args.path, namespace: builtinNamespace };
      }
      if (dependencies.get(role.name)?.has(args.path)) return selectPackage(args);
      if (!args.path.startsWith('./') && !args.path.startsWith('../')) return unsupported();
      const result = await resolve(args);
      if (!result || !result.path.endsWith('.js') || !within(role.root, result.path)) return unsupported();
      roles.set(result.path, role);
      return { path: result.path, namespace };
    });
    build.onLoad({ filter: /.*/, namespace }, async args => {
      const role = roles.get(args.path);
      if (!role) return unsupported();
      let contents = await sourceBytes(args.path);
      if (role.name === 'tweetnacl' && args.path === join(role.root, 'nacl-fast.js')) {
        // The crypto require is statically bound above. Select the same Node
        // RNG fallback without probing ambient require in the emitted module.
        const test = "typeof require !== 'undefined'";
        if (contents.split(test).length !== 2) return unsupported();
        contents = contents.replace(test, 'true');
      }
      if (role.name === '@nats-io/nats-core' && args.path === join(role.root, 'lib', 'semver.js')) {
        // Features.require compares versions. Keep the public class method
        // descriptor and name while emitting its property key as data.
        const method = '    require(v) {';
        const exportFeatures = 'exports.Features = Features;';
        if (contents.split(method).length !== 2 || contents.split(exportFeatures).length !== 2
          || contents.includes('requireServerVersion')) return unsupported();
        contents = contents.replace(method, '    requireServerVersion(v) {')
          .replace(exportFeatures, `const featureRequirement = Object.getOwnPropertyDescriptor(Features.prototype, 'requireServerVersion');
Object.defineProperty(featureRequirement.value, 'name', { value: 'require' });
Object.defineProperty(Features.prototype, 'require', featureRequirement);
delete Features.prototype.requireServerVersion;
${exportFeatures}`);
      }
      return { contents, loader: 'js', resolveDir: dirname(args.path), watchFiles: [args.path] };
    });
    build.onResolve({ filter: /^node:(net|tls|dns|crypto)$/, namespace: builtinNamespace }, args =>
      ({ path: args.path, external: true }),
    );
    build.onLoad({ filter: /.*/, namespace: builtinNamespace }, args => {
      if (args.path === 'node:fs' || args.path === 'node:path') return {
        loader: 'js',
        contents: `const denied = () => { throw new Error('The gateway event log does not accept certificate file paths.'); };
export { denied as existsSync, denied as readFile, denied as resolve };`,
      };
      // Node ESM exposes the same default object that CommonJS receives,
      // including the DNS default wrapper used by transport-node.
      return { loader: 'js', contents: `export * from '${args.path}'; export { default } from '${args.path}';` };
    });
  } };
}
