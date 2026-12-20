import { localPrivateCredentialBindingsEnvironment } from '@archimancy/deployment-contract';

/** Fixed generated Local query dependency. Its body and name are independent
 * of any file path, credential metadata or configuration value. */
export const nativeQueryPrivateProviderFilesMember = 'shared/chunk-PRIVATEPROVIDERFILES.mjs';
export const nativeQueryPrivateProviderFilesImport = '../' + nativeQueryPrivateProviderFilesMember;

export function generatedNativeQueryPrivateProviderFiles(): string {
  return `import { readFile as privateProviderReadFile } from 'node:fs/promises';
const privateProviderFileWatches = new Map();
${generatedPrivateProviderFileReaders(true)}
export { privateProviderFileWatches, requiredPrivateProviderFile, privateProviderConfiguration, privateProviderConfigurationFromFile, requiredNativePrivateProviderCredential };
`;
}

/** The fixed file-reader implementation used by provider startup. It owns
 * validation and revocation watches independently of authored query code. */
export function generatedPrivateProviderFileReaders(nativeCredentials: boolean): string {
  return `async function requiredPrivateProviderFile(path, label) {
  let value;
  try { value = await privateProviderReadFile(path, 'utf8'); }
  catch (cause) { throw new Error('Missing provider-private ' + label + '.', { cause }); }
  if (!value) throw new Error('Provider-private ' + label + ' must not be empty.');
  watchPrivateProviderFile(path, label, value);
  return value;
}${nativeCredentials ? '\n' + generatedNativePrivateCredentialReaderSource() : ''}
function watchPrivateProviderFile(path, label, expected, verify) {
  if (privateProviderFileWatches.has(path)) return;
  const watch = setInterval(async () => {
    try {
      if (verify) await verify();
      else if (await privateProviderReadFile(path, 'utf8') !== expected) {
        throw new Error('Provider-private credential projection changed or was revoked.');
      }
    } catch (cause) {
      console.error(JSON.stringify({ event: 'archimancy-provider-private-restart', label, error: cause instanceof Error ? cause.message : String(cause) }));
      process.exit(1);
    }
  }, 5_000);
  watch.unref();
  privateProviderFileWatches.set(path, watch);
}
let privateProviderGenerationRoot;
async function privateProviderConfigurationFromFile(member, digest, implementationId, alias, reference, valueType) {
  const fs = await import('node:fs/promises');
  const constants = (await import('node:fs')).constants;
  const crypto = await import('node:crypto');
  const paths = await import('node:path');
  const failure = () => new Error('Provider-private configuration file is unavailable or changed.');
  let handle;
  try {
    // Generations are root-relative: Local fixes this worker's working directory
    // to the generation root that owns private-configuration/. Captured once.
    privateProviderGenerationRoot ??= process.cwd();
    const root = privateProviderGenerationRoot;
    if (typeof member !== 'string' || !/^private-configuration\\/[a-f0-9]{64}\\.json$/u.test(member)
      || typeof root !== 'string' || !paths.isAbsolute(root) || paths.resolve(root) !== root) throw failure();
    const path = paths.join(root, member);
    const parent = await fs.lstat(paths.dirname(path));
    if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o777) !== 0o700
      || (process.getuid && parent.uid !== process.getuid()) || await fs.realpath(paths.dirname(path)) !== paths.dirname(path)) throw failure();
    handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat();
    if (!before.isFile() || (before.mode & 0o777) !== 0o600 || before.nlink !== 1 || before.size > 131072
      || (process.getuid && before.uid !== process.getuid())) throw failure();
    const bytes = await handle.readFile();
    if ('sha256:' + crypto.createHash('sha256').update(bytes).digest('hex') !== digest) throw failure();
    const after = await handle.stat(), named = await fs.lstat(path), parentAfter = await fs.lstat(paths.dirname(path));
    const same = (left, right) => left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
      && left.uid === right.uid && left.gid === right.gid && left.nlink === right.nlink && left.size === right.size
      && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
    if (!same(before, after) || !same(after, named) || named.isSymbolicLink()
      || parentAfter.dev !== parent.dev || parentAfter.ino !== parent.ino || parentAfter.mode !== parent.mode
      || parentAfter.uid !== parent.uid || parentAfter.isSymbolicLink()
      || await fs.realpath(paths.dirname(path)) !== paths.dirname(path) || await fs.realpath(path) !== path) throw failure();
    let document; try { document = JSON.parse(bytes.toString('utf8')); } catch { throw failure(); }
    if (!document || typeof document !== 'object' || Array.isArray(document)
      || Object.keys(document).sort().join(',') !== 'implementationId,runtimeDigest,slots'
      || document.implementationId !== implementationId || !Array.isArray(document.slots)) throw failure();
    const matches = document.slots.filter(slot => slot && slot.alias === alias);
    if (matches.length !== 1) throw failure();
    const slot = matches[0];
    if (Object.keys(slot).sort().join(',') !== 'alias,reference,value,valueType'
      || slot.reference !== reference || slot.valueType !== valueType || typeof slot.value !== 'string' || slot.value.includes(String.fromCharCode(0))) throw failure();
    watchPrivateProviderFile(path, 'configuration', undefined,
      () => privateProviderConfigurationFromFile(member, digest, implementationId, alias, reference, valueType));
    return coercePrivateProviderConfiguration(slot.value, reference, valueType, true, undefined);
  } catch { throw failure(); }
  finally { if (handle) await handle.close(); }
}
function privateProviderConfiguration(reference, valueType, required, fallback) {
  return coercePrivateProviderConfiguration(process.env[reference], reference, valueType, required, fallback);
}
function coercePrivateProviderConfiguration(value, reference, valueType, required, fallback) {
  if ((value === undefined || value === '') && required && fallback === undefined) {
    throw new Error('Missing provider-private configuration ' + reference + '.');
  }
  const resolved = value === undefined || value === '' ? fallback : value;
  if (resolved === undefined) return undefined;
  if (valueType === 'integer') {
    const parsed = Number(resolved);
    if (!Number.isInteger(parsed)) throw new Error('Provider-private configuration ' + reference + ' must be an integer.');
    return parsed;
  }
  if (valueType === 'boolean') {
    if (resolved !== true && resolved !== false && resolved !== 'true' && resolved !== 'false') throw new Error('Provider-private configuration ' + reference + ' must be boolean.');
    return resolved === true || resolved === 'true';
  }
  if (valueType === 'url') {
    try { return new URL(String(resolved)).toString(); }
    catch { throw new Error('Provider-private configuration ' + reference + ' must be a URL.'); }
  }
  return String(resolved ?? '');
}`;
}

/** Generated into the existing private-provider runtime. Never imports a host capability or lease. */
export function generatedNativePrivateCredentialReaderSource(): string {
  return `let nativePrivateCredentialSources;
async function requiredNativePrivateProviderCredential(reference) {
  const failure = () => new Error('Provider-private credential source is unavailable or changed.');
  let matches;
  try {
    nativePrivateCredentialSources ??= JSON.parse(process.env[${JSON.stringify(localPrivateCredentialBindingsEnvironment)}] ?? '[]');
    matches = nativePrivateCredentialSources.filter(source => source.reference.apiVersion === reference.apiVersion
      && source.reference.kind === reference.kind && source.reference.namespace === reference.namespace
      && source.reference.name === reference.name && source.reference.key === reference.key);
  } catch { throw failure(); }
  if (matches.length !== 1) throw failure();
  const [source] = matches;
  const value = await readNativePrivateProviderCredential(source);
  if (!value) throw failure();
  watchPrivateProviderFile(source.identity.path, 'native credential', undefined,
    () => readNativePrivateProviderCredential(source));
  return value;
}
async function readNativePrivateProviderCredential(source) {
  const fs = await import('node:fs/promises');
  const constants = (await import('node:fs')).constants;
  const paths = await import('node:path');
  const failure = () => new Error('Provider-private credential source is unavailable or changed.');
  const expected = source?.identity, path = expected?.path;
  const uid = process.getuid?.();
  let handle, value, failed = false;
  const identity = stat => ({ device: String(stat.dev), inode: String(stat.ino), uid: String(stat.uid),
    gid: String(stat.gid), mode: String(stat.mode) });
  const fileIdentity = stat => ({ ...identity(stat), links: String(stat.nlink), size: String(stat.size),
    modifiedNs: String(stat.mtimeNs), changedNs: String(stat.ctimeNs) });
  const same = (left, right) => Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every(key => left[key] === right[key]);
  const parent = async () => {
    const state = await fs.lstat(paths.dirname(path), { bigint: true });
    if (!state.isDirectory() || state.isSymbolicLink() || (state.mode & 0o7777n) !== 0o700n
      || state.uid !== BigInt(uid) || !same(expected.parent, identity(state))
      || await fs.realpath(paths.dirname(path)) !== paths.dirname(path)) throw failure();
    return identity(state);
  };
  const inspect = async () => {
    const state = await handle.stat({ bigint: true }), named = await fs.lstat(path, { bigint: true });
    const valid = stat => stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o7777n) === 0o600n
      && stat.uid === BigInt(uid) && stat.nlink === 1n && stat.size >= 0n && stat.size <= 65536n;
    if (!valid(state) || !valid(named) || !same(expected.file, fileIdentity(state))
      || !same(fileIdentity(state), fileIdentity(named)) || await fs.realpath(path) !== path) throw failure();
    return fileIdentity(state);
  };
  try {
    if (source?.apiVersion !== 'archimancy.localProtectedCredentialSource/v1alpha1'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(source.revision)
      || source.reference.apiVersion !== 'v1' || source.reference.kind !== 'Secret'
      || (source.entry !== undefined && (typeof source.entry !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(source.entry)))
      || uid === undefined || !Number.isSafeInteger(uid) || uid < 0
      || typeof path !== 'string' || !paths.isAbsolute(path) || paths.resolve(path) !== path || path === paths.sep) throw failure();
    const beforeParent = await parent();
    handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await inspect();
    const bytes = Buffer.alloc(65537);
    let count = 0;
    while (count < bytes.length) {
      const result = await handle.read(bytes, count, bytes.length - count, count);
      if (result.bytesRead === 0) break;
      count += result.bytesRead;
    }
    if (count > 65536 || BigInt(count) !== BigInt(expected.file.size)) throw failure();
    if (!same(before, await inspect()) || !same(beforeParent, await parent())) throw failure();
    value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count));
  } catch { failed = true; }
  finally {
    if (handle) { try { await handle.close(); } catch { failed = true; } }
  }
  if (failed || value === undefined) throw failure();
  // Named custody is rechecked after the awaited descriptor close, before handoff.
  try {
    const final = await fs.lstat(path, { bigint: true });
    if (!same(expected.file, fileIdentity(final)) || await fs.realpath(path) !== path) throw failure();
    await parent();
  } catch { throw failure(); }
  return source.entry === undefined ? value : nativePrivateProviderCredentialEntry(value, source.entry);
}
${generatedNativePrivateCredentialEntrySource()}`;
}

/** The generated twin of Alchemy's localProtectedCredentialEntryValue: same
 * format and refusal codes, naming the entry or line number, never a value. */
export function generatedNativePrivateCredentialEntrySource(): string {
  return `function nativePrivateProviderCredentialEntry(text, entry) {
  const names = /^[A-Za-z_][A-Za-z0-9_]*$/u;
  const refuse = (code, detail) => Object.assign(new Error('LOCAL_PROTECTED_CREDENTIAL_SOURCE_' + code + ': ' + detail),
    { code: 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_' + code });
  let found;
  const lines = text.split('\\n');
  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? '').replace(/\\r$/u, '').trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.startsWith('export ') ? line.slice(7).trimStart() : line;
    const equals = body.indexOf('=');
    const name = equals < 0 ? '' : body.slice(0, equals).trim();
    if (!names.test(name)) throw refuse('FORMAT_INVALID', 'line ' + (index + 1));
    if (name !== entry) continue;
    if (found !== undefined) throw refuse('ENTRY_DUPLICATE', entry);
    const raw = body.slice(equals + 1).trim();
    found = raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") && raw.endsWith(raw[0]) ? raw.slice(1, -1) : raw;
  }
  if (found === undefined) throw refuse('ENTRY_MISSING', entry);
  if (!found) throw refuse('ENTRY_EMPTY', entry);
  return found;
}`;
}
