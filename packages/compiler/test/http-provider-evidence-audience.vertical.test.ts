import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ApplicationPrincipal, ApplicationRequestAdmission } from '@archimancy/core';
import { applicationAdmittedContextDigest } from '@archimancy/archimancy';
import { createApplicationOAuthResourceIdentityEvidence } from '@archimancy/identity/server';
import { admitApplicationProviderIdentityEvidence, ApplicationAuthorityService, InMemoryApplicationAuthorityRepository,
  type ApplicationPrincipalAdmission } from '@archimancy/operations';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('binds verified OAuth resource facts to the exact emitted HTTP application audience without relaxing verification or grants', async () => {
  const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value.graph;
  const catalog = { ...compileApplicationOperationCatalog(graph), state: 'active' as const };
  const root = await mkdtemp(join(tmpdir(), 'neutral-http-evidence-audience-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph, entrypoint, outDir: root, executionTarget: 'local' });
    const artifact = artifacts[0]; if (!artifact) throw new Error('Missing emitted HTTP artifact');
    const source = await readFile(join(root, artifact.name, 'http.generated.ts'), 'utf8');
    const parsed = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const declaration = (name: string) => {
      const node = parsed.statements.find(node => (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name);
      if (!node) throw new Error('Missing exact emitted declaration ' + name); return node.getText(parsed);
    };
    const repository = new InMemoryApplicationAuthorityRepository();
    const authorityService = new ApplicationAuthorityService(repository);
    // Only catalog/SQL admission persistence is inert. OAuth verification,
    // evidence validation, emitted HTTP admission and authority checks are real.
    const admitPrincipal = vi.fn(async (input: ApplicationPrincipalAdmission, digest: string): Promise<ApplicationPrincipal> => {
      if (!input.identity || input.kind !== 'workload' || !input.authenticationMethod) throw new Error('Fixture requires verified identity fields');
      return { ...input, id: input.id, identity: input.identity, kind: input.kind, authenticationMethod: input.authenticationMethod,
        audience: input.audience ?? [], catalogRevision: catalog.revision, authorityRevision: (await repository.snapshot()).revision,
        trustedContextDigest: digest, admittedAt: new Date().toISOString() };
    });
    const resource = 'https://neutral-resource.example.test';
    let active = true, audiences = [resource], scopes = ['records:read'];
    const authenticateOAuth = createApplicationOAuthResourceIdentityEvidence({ issuer: 'https://neutral-issuer.example.test',
      provider: { introspectToken: async () => ({ active, clientId: 'neutral-client', subject: 'neutral-client',
        issuer: 'https://neutral-issuer.example.test', audience: audiences, scope: scopes }) } });
    const resourceContext = { resource, audience: resource, requiredScopes: ['records:read'] };
    const request = new Request(resource, { headers: { authorization: 'Bearer neutral-opaque-fixture' } });
    const verified = await authenticateOAuth(request, resourceContext);
    let legacy: ApplicationRequestAdmission | undefined;
    const bindings = { authenticate: async (request: Request) => legacy ?? authenticateOAuth(request, resourceContext),
      applicationAdmittedContextDigest, contextSecret: 'neutral-context-digest-key', admitApplicationProviderIdentityEvidence,
      operationAuthority: { admitPrincipal }, contract: { application: graph.metadata.name } };
    // typecast: The complete unmodified emitted admission declarations are executed with the checked public request-admission contract.
    const admit = new Function(...Object.keys(bindings), declaration('HttpFailure') + '\n'
      + declaration('applicationAdmissionHttpRejection') + '\n' + declaration('admitApplicationIdentity') + '\nreturn admitApplicationIdentity;')
      (...Object.values(bindings)) as (request: Request) => Promise<ApplicationRequestAdmission>;
    const admitted = await admit(request);
    expect(verified.principal.audience).toEqual([resource]);
    expect(admitted.principal.audience).toEqual([graph.metadata.name]);
    expect(admitted.principal.identity).toEqual(verified.principal.identity);
    expect(admitted.trustedContext).toEqual(verified.trustedContext);
    expect(admitted.principal).not.toHaveProperty('roles');
    expect(admitPrincipal).toHaveBeenCalledWith(expect.objectContaining({ audience: [graph.metadata.name] }), expect.stringMatching(/^[a-f0-9]{64}$/));
    const operation = catalog.operations.find(operation => operation.kind === 'http.route');
    if (!operation) throw new Error('Missing real HTTP catalog operation');
    const authorize = (principal: ApplicationPrincipal) => authorityService.authorize({ application: graph.metadata.name,
      catalog, operation, principal, target: { kind: 'all' }, audience: graph.metadata.name, transport: 'http',
      inputDigest: 'sha256:neutral-input', trustedContextDigest: principal.trustedContextDigest, applicationPolicyAllowed: true });
    expect(await authorize(admitted.principal)).toMatchObject({ allowed: true });
    expect(await authorize({ ...admitted.principal, audience: [resource] })).toMatchObject({ allowed: false, code: 'AUTHORIZATION_AUDIENCE_DENIED' });
    const foreign = 'different-application';
    expect(await authorityService.authorize({ application: foreign, catalog, operation, principal: admitted.principal,
      target: { kind: 'all' }, audience: foreign, transport: 'http', inputDigest: 'sha256:neutral-input',
      trustedContextDigest: admitted.principal.trustedContextDigest, applicationPolicyAllowed: true }))
      .toMatchObject({ allowed: false, code: 'AUTHORIZATION_AUDIENCE_DENIED' });
    const grantableOperation = { ...operation, authority: { ...operation.authority, classification: 'runtime-grantable' as const, grantable: true } };
    const grantableCatalog = { ...catalog, operations: [grantableOperation] };
    expect(await authorityService.authorize({ application: graph.metadata.name, catalog: grantableCatalog, operation: grantableOperation,
      principal: admitted.principal, target: { kind: 'all' }, audience: graph.metadata.name, transport: 'http',
      inputDigest: 'sha256:neutral-input', trustedContextDigest: admitted.principal.trustedContextDigest, applicationPolicyAllowed: true }))
      .toMatchObject({ allowed: false, code: 'AUTHORIZATION_NO_GRANT' });
    for (const [condition, code] of [['audience', 'OAUTH_AUDIENCE_DENIED'], ['scope', 'OAUTH_SCOPE_DENIED'], ['revoked', 'OAUTH_TOKEN_INACTIVE']] as const) {
      audiences = condition === 'audience' ? ['https://foreign-resource.example.test'] : [resource];
      scopes = condition === 'scope' ? [] : ['records:read']; active = condition !== 'revoked';
      const priorCalls = admitPrincipal.mock.calls.length;
      await expect(admit(request)).rejects.toMatchObject({ code });
      expect(admitPrincipal).toHaveBeenCalledTimes(priorCalls);
    }
    active = true; audiences = [resource]; scopes = ['records:read'];
    legacy = { principal: { ...admitted.principal, audience: [resource] }, trustedContext: admitted.trustedContext };
    expect((await admit(request)).principal.audience).toEqual([resource]); // Existing canonical-principal branch is unchanged.
    expect((await repository.snapshot()).grants).toEqual([]);
    expect((await repository.snapshot()).permissions).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);
