import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { ApplicationAuthorityManifestNode, ApplicationGraph, ApplicationIdentityReference } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { withLocalWebArtifacts } from '../src/application-host/index.js';
import { generatedLocalWebAuthorityRead, localWebAuthorityDeclarationDigest, localWebAuthorityManifestFile } from '../src/application-host/local-web-authority.js';
import { emitGeneratedLocalApplicationHost } from '../src/application-host/local.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const application = 'neutral-web-authority';
const roleId = `role:${application}:operator`;
const profile = { id: 'local', digest: `sha256:${sha('neutral-local-profile')}` };
const identities: readonly ApplicationIdentityReference[] = ['one', 'two'].map(subject => ({
  kind: 'human', id: `identity:neutral:${subject}`, issuer: 'https://identity.invalid', subject,
}));

function selectedGraph(identity: ApplicationIdentityReference): ApplicationGraph {
  const issuedBy: ApplicationIdentityReference = { kind: 'service', id: `identity:${application}:application`,
    issuer: `archimancy://${application}`, subject: 'application-authority' };
  const permission = `permission:${application}:read`;
  const authority: ApplicationAuthorityManifestNode = {
    id: 'authority.manifest', kind: 'authorityManifest', name: 'authority', stability: 'stable',
    profileRoleBootstrapDeclarations: [{ apiVersion: 'archimancy.profileRoleBootstrap/v1alpha1', profile: 'local', roleId,
      identityProviderNodeId: 'provider.identity', reason: 'Neutral Local operator',
      identity: { kind: 'human', idReference: 'NEUTRAL_OPERATOR_ID', subjectReference: 'NEUTRAL_OPERATOR_SUBJECT', issuerReference: 'NEUTRAL_OPERATOR_ISSUER' } }],
    manifest: {
      apiVersion: 'archimancy.authorityManifest/v1alpha1', application, revision: `sha256:${sha(identity.id)}`,
      identities: [identity, issuedBy], permissions: [{ id: permission, name: 'read',
        operationIds: ['archimancy://query/local-authority/read'], scope: { kind: 'all' }, grantable: false }],
      roles: [{ id: roleId, name: 'operator', permissionIds: [permission] }], grants: [], outcomes: [],
      roleBootstraps: [{ id: `bootstrap:${application}:role:operator`, roleId, identity, issuedBy, reason: 'Neutral Local operator' }],
    },
  };
  return { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: application },
    nodes: [authority, { id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
      interface: 'ApplicationHost', implementation: 'managed-application-host',
      config: { host: { kind: 'managed-application-host', port: 3000 } } }],
    edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  };
}

it('starts the same web publication with two selected authorities and rejects foreign or changed bytes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-web-authority-')));
  const workspace = join(root, 'source');
  const publication = join(root, 'publication');
  const entrypoint = join(workspace, 'app.ts');
  const execute = promisify(execFile);
  try {
    const [firstIdentity, secondIdentity] = identities;
    if (!firstIdentity || !secondIdentity) throw new Error('NEUTRAL_IDENTITIES_REQUIRED');
    const first = selectedGraph(firstIdentity), second = selectedGraph(secondIdentity);
    const declaration = localWebAuthorityDeclarationDigest(first, profile);
    if (!declaration) throw new Error('NEUTRAL_DECLARATION_REQUIRED');
    expect(localWebAuthorityDeclarationDigest(second, profile)).toBe(declaration);
    const source = `import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from './authority.js';
${generatedLocalWebAuthorityRead(declaration)}
const manifest = readLocalWebAuthorityManifest();
const service = new ApplicationAuthorityService(new InMemoryApplicationAuthorityRepository());
await service.reconcileStaticAuthorityManifest(manifest, 'neutral-catalog', []);
const assigned = [];
for (const identity of ${JSON.stringify(identities)}) {
  await service.bootstrapDeclaredRole(manifest.roleBootstraps[0], identity);
  assigned.push(await service.grantedRolesForIdentity(identity));
}
console.log(JSON.stringify(assigned));`;
    const bundle = await build({ stdin: { contents: source, sourcefile: 'neutral-authority.mjs', resolveDir: resolve('packages/operations/dist') },
      bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' });
    const published = bundle.outputFiles[0]?.text;
    if (!published) throw new Error('NEUTRAL_AUTHORITY_BUNDLE_REQUIRED');
    const artifacts = [{ path: 'index.mjs', bytes: Buffer.byteLength(published), digest: sha(published) }];
    await mkdir(join(publication, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(publication, 'dist'));
    await mkdir(workspace);
    await writeFile(entrypoint, 'export {};');
    await writeFile(join(publication, 'dist/index.mjs'), published);
    const manifest = { apiVersion: 'archimancy.webArtifact/v1alpha1', queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      application: 'app.ts', target: 'server', output: 'dist', entrypoint: 'index.mjs', localWebAuthorityDeclaration: declaration,
      artifacts, digest: `sha256:${sha(JSON.stringify(artifacts))}` };
    await writeFile(join(publication, '.archimancy/web-artifacts/server.json'), JSON.stringify(manifest));
    const emit = (graph: ApplicationGraph, directory: string, selected = profile) => withLocalWebArtifacts({ root: publication, workspace }, () =>
      emitGeneratedLocalApplicationHost({ graph, entrypoint, profile: selected, outDir: directory }));
    const run = (source: string) => execute(process.execPath, [source], {
      env: { HOST: '127.0.0.1', PORT: '3000' }, timeout: 8_000,
    });
    await expect(run(join(publication, 'dist/index.mjs'))).rejects.toThrow('LOCAL_WEB_AUTHORITY_BINDING_INVALID');
    await expect(emit(first, join(root, 'different-profile'), { ...profile, digest: `sha256:${sha('another-local-profile')}` }))
      .rejects.toThrow('LOCAL_WEB_AUTHORITY_BINDING_INVALID');
    const firstRoot = join(root, 'first'), secondRoot = join(root, 'second');
    const [firstHost, secondHost] = await Promise.all([emit(first, firstRoot), emit(second, secondRoot)]);
    if (!firstHost || !secondHost) throw new Error('NEUTRAL_WEB_HOST_REQUIRED');
    expect(JSON.parse((await run(firstHost.source)).stdout)).toEqual([['operator'], []]);
    expect(JSON.parse((await run(secondHost.source)).stdout)).toEqual([[], ['operator']]);
    const path = join(firstRoot, localWebAuthorityManifestFile);
    const firstManifest = await readFile(path, 'utf8');
    await writeFile(path, await readFile(join(secondRoot, localWebAuthorityManifestFile)));
    await expect(run(firstHost.source)).rejects.toThrow('LOCAL_WEB_AUTHORITY_BINDING_INVALID');
    await writeFile(path, firstManifest.replace('identity:neutral:one', 'identity:neutral:bad'));
    await expect(run(firstHost.source)).rejects.toThrow('LOCAL_WEB_AUTHORITY_BINDING_INVALID');
    await unlink(path);
    await expect(run(firstHost.source)).rejects.toThrow('LOCAL_WEB_AUTHORITY_BINDING_INVALID');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
