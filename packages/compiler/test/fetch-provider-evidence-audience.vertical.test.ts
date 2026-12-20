import { expect, it, vi } from 'vitest';
import ts from 'typescript';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import type { ApplicationPrincipal, ApplicationRequestAdmission } from '@archimancy/core';
import { createApplicationOAuthResourceIdentityEvidence } from '@archimancy/identity/server';
import { admitApplicationProviderIdentityEvidence, ApplicationAuthorityService, InMemoryApplicationAuthorityRepository,
  type ApplicationPrincipalAdmission } from '@archimancy/operations';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';

it('the actual fetch admission projects verified resource evidence only to its compiled application and preserves verifier refusals', async () => {
  const application = app('neutral-fetch-audience');
  const rows = pgTable('neutral_fetch_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('application', { schema: { rows } });
  application.model(rows, { name: 'Record', database });
  // Labelled test seam: the emitted callback invokes the real verifier through
  // a VM-owned symbol. No production global, provider proof or installed patch.
  application.provide(IdentityProvider, IdentityProvider.fromEvidence(async request => {
    const verify = Reflect.get(globalThis, Symbol.for('archimancy.test.neutral-fetch-verifier'));
    if (typeof verify !== 'function') throw new Error('Neutral verifier not installed');
    return verify(request);
  }));
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('Missing genuine graph');
  const modules = generatedApplicationFetchGatewayModules(graph);
  const source = modules?.files['gateway.generated.ts'];
  if (!source) throw new Error('Missing actual Fetch source');
  const parsed = ts.createSourceFile('gateway.generated.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const node = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'admitApplicationIdentity');
  if (!node) throw new Error('Missing complete emitted Fetch admission');
  const catalog = { ...compileApplicationOperationCatalog(graph), state: 'active' as const };
  const repository = new InMemoryApplicationAuthorityRepository(); const authority = new ApplicationAuthorityService(repository);
  const admitPrincipal = vi.fn(async (input: ApplicationPrincipalAdmission, digest: string): Promise<ApplicationPrincipal> => {
    if (!input.identity || input.kind !== 'workload' || !input.authenticationMethod) throw new Error('Fixture requires verified workload identity');
    return { ...input, id: input.id, identity: input.identity, kind: input.kind, authenticationMethod: input.authenticationMethod,
      audience: input.audience ?? [], catalogRevision: catalog.revision, authorityRevision: (await repository.snapshot()).revision,
      trustedContextDigest: digest, admittedAt: new Date().toISOString() };
  });
  const resource = 'https://neutral-fetch.example.test'; const otherResource = 'https://other-resource.example.test';
  let active = true, audience = [resource], scope = ['records:read'], expiresAt = Math.floor(Date.now() / 1000) + 3600;
  let resourceContext = { resource, audience: resource, requiredScopes: ['records:read'] };
  const verify = createApplicationOAuthResourceIdentityEvidence({ issuer: 'https://neutral-issuer.example.test',
    provider: { introspectToken: async () => ({ active, audience, scope, expiresAt, clientId: 'neutral-client', subject: 'neutral-client' }) } });
  let legacy: ApplicationRequestAdmission | undefined;
  const vmGlobal = { [Symbol.for('archimancy.test.neutral-fetch-verifier')]: (request: Request) => legacy ?? verify(request, resourceContext) };
  const observations: unknown[] = [];
  const callbackImport = parsed.statements.find(node => ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
    && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)
    && node.importClause.namedBindings.elements.some(element => element.name.text.startsWith('createCallback_identity_')));
  if (!callbackImport || !ts.isImportDeclaration(callbackImport) || !ts.isStringLiteral(callbackImport.moduleSpecifier)
    || !callbackImport.importClause?.namedBindings || !ts.isNamedImports(callbackImport.importClause.namedBindings)) throw new Error('Missing generated identity callback import');
  const importedName = callbackImport.importClause.namedBindings.elements[0]?.name.text;
  const fileName = callbackImport.moduleSpecifier.text.replace(/^\.\//u, '');
  const factorySource = modules?.files[fileName.replace(/\.js$/u, '.ts')];
  if (!importedName || !factorySource) throw new Error('Missing complete generated factory file');
  const factoryParsed = ts.createSourceFile(fileName, factorySource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const factoryDeclaration = factoryParsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createCallback');
  if (!factoryDeclaration || !ts.isFunctionDeclaration(factoryDeclaration)) throw new Error('Missing genuine emitted factory');
  const printer = ts.createPrinter();
  const callableDeclaration = ts.factory.updateFunctionDeclaration(factoryDeclaration,
    factoryDeclaration.modifiers?.filter(modifier => modifier.kind !== ts.SyntaxKind.ExportKeyword), factoryDeclaration.asteriskToken,
    factoryDeclaration.name, factoryDeclaration.typeParameters, factoryDeclaration.parameters, factoryDeclaration.type, factoryDeclaration.body);
  const factory = new Function('globalThis', printer.printNode(ts.EmitHint.Unspecified, callableDeclaration, factoryParsed)
    + '\nreturn createCallback;')(vmGlobal);
  // typecast: Complete emitted factory and admission declarations execute unchanged except the factory export modifier.
  const admit = new Function(importedName, 'admitApplicationProviderIdentityEvidence', 'operationAuthority', 'observeApplicationCapability',
    node.getText(parsed) + '\nreturn admitApplicationIdentity;')(factory, admitApplicationProviderIdentityEvidence, { admitPrincipal },
      async (...args: unknown[]) => { observations.push(args); }) as (request: Request) => Promise<ApplicationRequestAdmission>;
  const request = new Request(resource, { headers: { authorization: 'Bearer neutral-fixture' } });
  const evidence = await verify(request, resourceContext); const admitted = await admit(request);
  expect(evidence.principal.audience).toEqual([resource]); expect(admitted.principal.audience).toEqual([graph.metadata.name]);
  expect(admitted.principal.identity).toEqual(evidence.principal.identity); expect(admitted.trustedContext).toEqual(evidence.trustedContext);
  expect(admitted.principal).not.toHaveProperty('roles'); expect(observations).toHaveLength(1);
  const operation = catalog.operations[0]; if (!operation) throw new Error('Missing real catalog operation');
  const decision = await authority.authorize({ application: graph.metadata.name, catalog, operation, principal: admitted.principal,
    target: { kind: 'all' }, audience: 'other-application', transport: 'http', inputDigest: 'sha256:neutral-input',
    trustedContextDigest: admitted.principal.trustedContextDigest, applicationPolicyAllowed: true });
  expect(decision).toMatchObject({ allowed: false, code: 'AUTHORIZATION_AUDIENCE_DENIED' });
  for (const [condition, code] of [['wrong-audience', 'OAUTH_AUDIENCE_DENIED'], ['wrong-resource-context', 'OAUTH_AUDIENCE_DENIED'],
    ['wrong-scope', 'OAUTH_SCOPE_DENIED'], ['revoked', 'OAUTH_TOKEN_INACTIVE'], ['expired', 'OAUTH_TOKEN_EXPIRED']] as const) {
    active = condition !== 'revoked'; audience = condition === 'wrong-audience' ? [otherResource] : [resource];
    scope = condition === 'wrong-scope' ? [] : ['records:read']; expiresAt = Math.floor(Date.now() / 1000) + (condition === 'expired' ? -60 : 3600);
    resourceContext = { resource: condition === 'wrong-resource-context' ? otherResource : resource,
      audience: condition === 'wrong-resource-context' ? otherResource : resource, requiredScopes: ['records:read'] };
    const calls = admitPrincipal.mock.calls.length, observed = observations.length;
    await expect(admit(request)).rejects.toMatchObject({ code });
    expect(admitPrincipal).toHaveBeenCalledTimes(calls); expect(observations).toHaveLength(observed);
  }
  legacy = { principal: { ...admitted.principal, audience: [resource] }, trustedContext: admitted.trustedContext };
  expect((await admit(request)).principal.audience).toEqual([resource]);
  expect((await repository.snapshot()).permissions).toEqual([]); expect((await repository.snapshot()).grants).toEqual([]);
});
