import { isAbsolute, resolve } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import { digestLocalRuntimeValue as digestApplicationDeploymentValue } from './local-runtime-value-digest.js';
import { createLocalDevModuleBodyTracker, type LocalDevBodySourceCandidate } from './local-dev-body-source-tracker.js';
import { observeLocalDevBodyModuleCurrent } from './local-dev-body-module-currentness.js';
import { prepareLocalDevQueryBodyCandidate } from './local-dev-query-body.js';
import { localDevQueryRequestCause, localDevQueryRequestFailure as failure } from './local-dev-query-protocol.js';

/** Parent syntax/current-file observation only, NOT graph origin, selected
 * authority, executable/capture completion or native generation admission. */
export interface LocalDevQueryParentBodyCandidate {
  readonly kind: 'parent-query-body-source-candidate'; readonly queryNodeId: string;
  readonly baselineSourceDigest: string; readonly nextSourceDigest: string;
  readonly artifactNodeIds: readonly string[]; readonly remainingChecks: readonly string[];
}

/** @internal Independently derives body metadata in the parent from its own
 * captured baseline. No child-supplied callback/capture/graph/paths are accepted.
 * This tracker retains only its current source-candidate record; underlying
 * compiler caches/lifetime policy remain separate. Superseded tokens refuse. No source import/evaluation or filesystem write is performed. */
export function createLocalDevQueryParentBodyTracker(input: {
  readonly graph: ApplicationGraph; readonly modulePath: string; readonly baselineSource: string; readonly queryNodeId: string;
}) {
  const { graph, modulePath, baselineSource, queryNodeId } = input;
  if (typeof modulePath !== 'string' || !isAbsolute(modulePath) || resolve(modulePath) !== modulePath || /[\r\n\0]/u.test(modulePath)) throw failure('parent-body-input');
  const matches = graph.nodes.filter(node => node.id === queryNodeId), query = matches[0];
  if (matches.length !== 1 || query?.kind !== 'query' || query.handlerLocation?.file !== modulePath) throw failure('parent-body-member');
  const tracker = createLocalDevModuleBodyTracker({ sourceName: modulePath, source: baselineSource, callbacks: [query.handlerLocation] });
  if (tracker.kind !== 'captured') throw failure('parent-body-capture');
  const graphDigest = digestApplicationDeploymentValue(graph), records = new WeakMap<LocalDevQueryParentBodyCandidate, LocalDevBodySourceCandidate>();
  let phase: 'open' | 'closing' | 'closed' = 'open', current: LocalDevQueryParentBodyCandidate | undefined;
  let observing: Promise<Awaited<ReturnType<typeof observeLocalDevBodyModuleCurrent>>> | undefined, closing: Promise<void> | undefined;
  const assertGraph = () => { if (digestApplicationDeploymentValue(graph) !== graphDigest) throw failure('generation'); };
  const assertOpen = () => { if (phase !== 'open') throw failure('closed'); assertGraph(); };
  return Object.freeze({
    prepare(source: string): LocalDevQueryParentBodyCandidate {
      assertOpen(); if (observing) throw failure('busy');
      const body = tracker.inspect(source); if (body.kind !== 'body-candidate') throw failure('parent-body');
      const prepared = prepareLocalDevQueryBodyCandidate(graph, queryNodeId, body);
      if (prepared.kind !== 'query-body-candidate') throw failure('parent-body-capture');
      assertOpen();
      const result: LocalDevQueryParentBodyCandidate = Object.freeze({ kind: 'parent-query-body-source-candidate', queryNodeId,
        baselineSourceDigest: prepared.baselineSourceDigest, nextSourceDigest: prepared.nextSourceDigest,
        artifactNodeIds: Object.freeze([...prepared.artifactNodeIds]), remainingChecks: prepared.remainingChecks });
      if (current) records.delete(current); records.set(result, body); current = result; return result;
    },
    observeCurrent(candidate: LocalDevQueryParentBodyCandidate) {
      try { assertOpen(); if (observing) throw failure('busy'); } catch (cause) { return Promise.reject(localDevQueryRequestCause(cause)); }
      const body = records.get(candidate);
      if (!body || current !== candidate) return Promise.reject(failure('parent-body-candidate'));
      const run = Promise.resolve().then(async () => {
        const observed = await observeLocalDevBodyModuleCurrent(body); assertOpen();
        if (current !== candidate) throw failure('parent-body-candidate'); return observed;
      }).catch(cause => { throw localDevQueryRequestCause(cause); }).finally(() => { observing = undefined; });
      observing = run; return run;
    },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing';
      closing = (async () => {
        await observing?.catch(() => {}); if (current) records.delete(current); current = undefined; phase = 'closed';
      })(); return closing;
    },
  });
}
