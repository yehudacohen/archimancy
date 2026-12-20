import { expect, it } from 'vitest';
import { type ApplicationRevisionNode, diffApplicationRevisions } from '../src/application-revision.js';

function node(id: string, digest: string, prerequisites: readonly string[] = []): ApplicationRevisionNode {
  return { id, digest, prerequisites };
}

it('keeps dependents on the same binding and orders changed nodes and retired nodes', () => {
  const database = node('database', 'original');
  const worker = node('worker', 'current', [database.id]);
  const route = node('route', 'current', [worker.id]);
  const observer = node('observer', 'current', [worker.id, database.id]);
  const retiringWorker = node('old-worker', 'original', [database.id]);
  const retiringRoute = node('old-route', 'original', [retiringWorker.id]);
  const added = node('new-route', 'new', [route.id]);
  const serving = [retiringWorker, worker, route, database, observer, retiringRoute];
  const candidate = [added, { ...route, digest: 'new' }, { ...worker, digest: 'new' }, database,
    { ...observer, prerequisites: [...observer.prerequisites].reverse() }];
  expect(diffApplicationRevisions(serving, candidate)).toEqual([
    { id: worker.id, action: 'update' },
    { id: route.id, action: 'update' },
    { id: added.id, action: 'add' },
    { id: retiringRoute.id, action: 'remove' },
    { id: retiringWorker.id, action: 'remove' },
  ]);
});

it('reports incompatible migration changes and changed prerequisite identities', () => {
  const schema = { ...node('schema', 'v1'), replacementOnly: 'schema-migration' as const };
  const worker = node('worker', 'same-code', ['original-provider', schema.id]);
  expect(diffApplicationRevisions([schema, worker], [
    { ...worker, prerequisites: [schema.id, 'replacement-provider'] }, { ...schema, digest: 'v2' },
  ])).toEqual([
    { id: schema.id, action: 'update', replacementOnly: 'schema-migration' },
    { id: worker.id, action: 'update' },
  ]);
});

it('refuses ambiguous or cyclic node identities', () => {
  expect(() => diffApplicationRevisions([], [node('a', '1'), node('a', '2')])).toThrow('APPLICATION_REVISION_DUPLICATE_NODE');
  expect(() => diffApplicationRevisions([], [node('a', '1', ['b']), node('b', '2', ['a'])])).toThrow('APPLICATION_REVISION_DEPENDENCY_CYCLE');
});
