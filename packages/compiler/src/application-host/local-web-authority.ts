import { createHash } from 'node:crypto';
import { type ApplicationGraph, type ApplicationImplementationPlan, canonicalJsonV1String } from '@archimancy/core';
import { applicationProfileRoleBootstrapDeclarations } from '../application-profile-role-bootstrap.js';

const bindingSymbol = 'archimancy.localWebAuthority/v1';
export const localWebAuthorityManifestFile = 'local-web-authority.json';
export const localWebAuthorityBindingInvalid = 'LOCAL_WEB_AUTHORITY_BINDING_INVALID';

/** The publication binds the authored declarations and profile. The launcher
 * separately binds the byte digest of the selected manifest for this start. */
export function localWebAuthorityDeclarationDigest(graph: ApplicationGraph,
  profile: Pick<ApplicationImplementationPlan['profile'], 'id' | 'digest'> | undefined): string | undefined {
  if (profile === undefined) return undefined;
  const declarations = applicationProfileRoleBootstrapDeclarations(graph).filter(row => row.profile === profile.id);
  if (!declarations.length) return undefined;
  const source = canonicalJsonV1String({ application: graph.metadata.name, profile: profile.id, profileDigest: profile.digest, declarations });
  return `sha256:${createHash('sha256').update(source).digest('hex')}`;
}

export function generatedLocalWebAuthorityRead(declaration: string): string {
  return `function readLocalWebAuthorityManifest() {
  const binding = Object.getOwnPropertyDescriptor(globalThis, Symbol.for(${JSON.stringify(bindingSymbol)}))?.value;
  if (binding?.declaration !== ${JSON.stringify(declaration)} || typeof binding.manifest !== 'string') {
    throw new Error(${JSON.stringify(localWebAuthorityBindingInvalid)});
  }
  return JSON.parse(binding.manifest);
}`;
}

/** Source for the generated Local launcher, which already owns the exact
 * runtime artifact and its admitted on-disk output. */
export function generatedLocalWebAuthorityBinding(declaration: string, digest: string, bytes: number): string {
  return `try {
  const path = new URL(${JSON.stringify(`./${localWebAuthorityManifestFile}`)}, import.meta.url);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size !== ${bytes}) throw new Error('authority manifest size');
    const data = Buffer.alloc(${bytes});
    let length = 0;
    while (length < data.byteLength) {
      const { bytesRead } = await file.read(data, length, data.byteLength - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const after = await file.stat();
    if (length !== data.byteLength || before.size !== after.size || before.ctimeMs !== after.ctimeMs
      || createHash('sha256').update(data).digest('hex') !== ${JSON.stringify(digest)}) throw new Error('authority manifest changed');
    const symbol = Symbol.for(${JSON.stringify(bindingSymbol)});
    if (Object.hasOwn(globalThis, symbol)) throw new Error('authority manifest already bound');
    Object.defineProperty(globalThis, symbol, { value: Object.freeze({
      declaration: ${JSON.stringify(declaration)}, manifest: data.toString('utf8'),
    }) });
  } finally { await file.close(); }
} catch {
  throw new Error(${JSON.stringify(localWebAuthorityBindingInvalid)});
}`;
}
