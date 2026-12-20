// typecast-file-boundary: test fixtures execute emitted source and narrow observed results that the assertions then check.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider, ObjectStorage } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationHttpQueryAdmissionExpiry, signApplicationHttpQueryAdmission, verifyApplicationHttpQueryAdmission } from '@archimancy/archimancy/query-runtime';
import { createApplicationRequestAdmissionContextV1 } from '@archimancy/core';
import { createDeterministicApplicationAdmission } from '@archimancy/identity';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';

const secret = 'internal-operation-secret-at-least-thirty-two-bytes';

describe('object publication lookups carry workload admission', () => {
  it('admits the emitted object-gateway lookup at the emitted internal query gateway', async () => {
    const rows = pgTable('publication', { id: text('id').primaryKey() });
    const application = app('object-publication-admission');
    application.provide(IdentityProvider, IdentityProvider.from(async () => { throw new Error('authentication-required'); }, {
      authenticateOptional: async () => ({ state: 'absent' }),
    }));
    application.provide(ObjectStorage, ObjectStorage.s3({ bucket: 'test-objects', region: 'us-east-1' }));
    const database = application.database.postgres('publications', { schema: { rows } });
    const Publication = application.model(rows, { name: 'Publication', database });
    const lookup = Publication.view('lookup', {
      input: type({ publicationId: 'string' }),
      output: type({ publicationId: 'string', audience: "'public' | 'private'", revision: 'string', key: 'string',
        size: 'number', contentType: 'string', sha256: 'string' }).or('null'),
      database, authorize: () => true, run: async () => null,
    }).lookup.public({ anonymous: true });
    application.objectStore('publications', { maxObjectBytes: 4096, contentTypes: ['image/png'], publication: lookup });
    application.gateway('publication-authority', {
      visibility: 'internal', queries: [lookup],
      deployment: { namespace: 'test', port: 8080, cursorSecret: { name: 'cursor', key: 'key' } },
    });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected an application graph.');

    const authority = graph.nodes.find(node => node.kind === 'gateway' && node.name === 'publication-authority');
    if (authority?.kind !== 'gateway') throw new Error('Expected the publication authority gateway.');

    // The emitted object gateway signs the lookup with the internal workload secret.
    const hostSource = generatedApplicationFetchGatewayModules(graph)?.files['gateway.generated.ts'] ?? '';
    const start = hostSource.indexOf('async function resolveObjectPublication');
    const resolveSource = hostSource.slice(start, hostSource.indexOf('\n}\n', start) + 3);
    expect(start).toBeGreaterThan(-1);
    const lookups: Request[] = [];
    const resolvePublication = new Function('remoteRoutes', 'forwardRemoteRequest', 'requiredEnv', 'signApplicationHttpQueryAdmission', 'applicationHttpQueryAdmissionExpiry',
      `${resolveSource}\nreturn resolveObjectPublication;`)(
      new Map([['publication-query:Publication.lookup', 'https://worker.example']]),
      async (request: Request) => { lookups.push(request); return new Response(null, { status: 403 }); },
      (name: string) => { expect(name).toBe('ARCHIMANCY_INTERNAL_OPERATION_SECRET'); return secret; },
      signApplicationHttpQueryAdmission, applicationHttpQueryAdmissionExpiry);
    const operation = 'archimancy://objects/publications/publication';
    const admission = createApplicationRequestAdmissionContextV1({
      admission: await createDeterministicApplicationAdmission({
        mode: 'starter', application: 'test', subject: 'reader', catalogRevision: 'catalog-test-v1',
        authorityRevision: 'authority-test-v1', trustedContext: {}, admittedAt: '2026-01-01T00:00:00.000Z',
      }),
      operation: { id: operation, transport: 'http' }, correlationId: 'request-1',
    });
    const inbound = new Request('https://app.example/__archimancy/v1/objects/publications/publications/one', { headers: { cookie: 'session=private', authorization: 'Bearer user' } });
    await resolvePublication('Publication.lookup', authority.id, 'publications', inbound, 'one', admission);
    await resolvePublication('Publication.lookup', authority.id, 'publications', inbound, 'one', undefined);
    const [signed, anonymous] = lookups;
    if (!signed || !anonymous) throw new Error('Expected two lookups.');
    // End-user credentials stay in the object gateway.
    expect(signed.headers.has('cookie')).toBe(false);
    expect(signed.headers.has('authorization')).toBe(false);
    expect(anonymous.headers.has('cookie')).toBe(false);
    // An unauthenticated reader is still signed for, so a public publication resolves.
    expect(anonymous.headers.has('x-archimancy-http-query')).toBe(true);

    // The emitted internal query gateway accepts exactly that admission, and nothing else.
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: await mkdtemp(join(tmpdir(), 'archimancy-object-publication-')), entrypoint: import.meta.filename });
    const gatewayArtifact = artifacts.find(candidate => candidate.kind === 'queryGateway');
    if (!gatewayArtifact) throw new Error('Expected query gateway');
    const generated = await readFile(join(dirname(gatewayArtifact.sourcePath), 'gateway.generated.ts'), 'utf8');
    const admitSource = generated.slice(generated.indexOf('function admitAnonymousHttpQuery('), generated.indexOf('const gateway = queries.length'));
    const admitQuery = new Function('requiredEnv', 'verifyApplicationHttpQueryAdmission', 'applicationOperationInputDigest', `${admitSource}; return admitQuery;`)(() => secret, verifyApplicationHttpQueryAdmission, (input: unknown) => JSON.stringify(input));
    const binding = { id: 'Publication.lookup' };
    await expect(admitQuery(signed, binding, { publicationId: 'one' })).resolves.toMatchObject({ principal: { id: admission.principal.id } });
    await expect(admitQuery(anonymous, binding, { publicationId: 'one' })).resolves.toMatchObject({
      kind: 'anonymous-query', operationId: expect.any(String), inputDigest: JSON.stringify({ publicationId: 'one' }),
    });
    // A request with no signed admission is still refused.
    await expect(admitQuery(new Request('https://worker.example/__archimancy/v1/queries/Publication.lookup/snapshot', { method: 'POST' }), binding, { publicationId: 'one' }))
      .rejects.toThrow('requires signed workload admission');
    await expect(admitQuery(anonymous.clone(), binding, { publicationId: 'other' })).rejects.toThrow('archimancy-http-query-admission-invalid');
    await expect(admitQuery(signed.clone(), binding, { publicationId: 'other' })).rejects.toThrow('archimancy-http-query-admission-invalid');
  });
});
