import{createLocalDevQueryRootBodyTable}from'./local-dev-query-root-body-table.js';
import { createHash } from 'node:crypto';
import type { ApplicationGraph } from '@archimancy/core';
import type { ArtifactOutputPublisherPolicy } from '../bundling/artifact-output-publisher.js';
import { createLocalDevQueryPublicationOwner } from './local-dev-query-publication.js';
import { createLocalDevQueryStagePlan, readLocalDevQueryStagedFrame } from './local-dev-query-stage.js';
import { isLocalDevQueryPublicationAdvance, localDevQueryRequestCause, localDevQueryExchangeFailure, localDevQueryRequestFailure as failure,
  localDevQueryStageExchange, maximumLocalDevQueryRequests, readLocalDevQueryRootBodyRequest,readLocalDevQueryBodyRequest, readLocalDevQuerySession, readLocalDevQueryStageExchange,
  type LocalDevQueryRootBodyRequest,type LocalDevQueryBodyRequest, type LocalDevQueryPublicationFrame, type LocalDevQuerySession } from './local-dev-query-protocol.js';

/** @internal Parent-only receiver and byte-storage owner. The fixed selected
 * plan is constructed here; no child frame selects paths or supplies nominal
 * compositions/pins. The trusted transport must keep the exact child alive and
 * paused through staged()/advance/post-advance validation. This state machine
 * correlates data only, not that independent process-lifecycle proof. */
export async function createLocalDevQueryParent(input: {
  readonly graph: ApplicationGraph; readonly privateRoot: string; readonly queryNodeId: string; readonly rootModules?:readonly Readonly<{modulePath:string;baselineSource:string}>[];
  readonly session: LocalDevQuerySession; readonly publicationPolicy: ArtifactOutputPublisherPolicy;
  readonly onPublication: (frame: LocalDevQueryPublicationFrame) => Promise<unknown>;
}) {
  const { graph, privateRoot, queryNodeId, onPublication } = input;
  if (typeof onPublication !== 'function') throw failure('input');
  const session = readLocalDevQuerySession(input.session);
  if (!session) throw failure('input');
  const root=input.rootModules?createLocalDevQueryRootBodyTable({graph,modules:input.rootModules}):undefined;
  if(root&&!root.queryNodeIds.includes(queryNodeId)){root.close();throw failure('capture');}
  const plans=new Map((root?.queryNodeIds??[queryNodeId]).map(id=>[id,createLocalDevQueryStagePlan(graph,id,privateRoot)]));
  const storage = await createLocalDevQueryPublicationOwner(privateRoot, input.publicationPolicy);
  type Publication = Awaited<ReturnType<typeof storage.publishStaged>>;
  interface Attempt {
    readonly request:LocalDevQueryBodyRequest|LocalDevQueryRootBodyRequest;readonly plan:ReturnType<typeof createLocalDevQueryStagePlan>; receiving: boolean; advanced: boolean; failed: boolean;
    stageWork?: Promise<unknown>; stageDigest?: string; publication?: Publication; frame?: LocalDevQueryPublicationFrame;
  }
  let phase: 'open' | 'checkpoint-required' | 'closing' | 'closed' = 'open';
  let revision = 0, completed = 0, waitingForAdvance = false;
  let active: Attempt | undefined, pending: Promise<unknown> | undefined, closing: Promise<void> | undefined;
  const refuse = (attempt: Attempt | undefined, cause: unknown): never => {
    if (attempt) attempt.failed = true;
    if (phase === 'open') phase = 'checkpoint-required';
    throw localDevQueryRequestCause(cause);
  };
  return Object.freeze({
    observation() { return Object.freeze({ state: phase, revision, completed, waitingForAdvance, busy: pending !== undefined, maximumRequests: maximumLocalDevQueryRequests }); },
    staged(value: unknown) {
      const attempt = active;
      if (!attempt || attempt.receiving || attempt.advanced || attempt.failed) {
        if (attempt) attempt.failed = true;
        if (phase === 'open') phase = 'checkpoint-required';
        return Promise.reject(localDevQueryExchangeFailure('parent-stage-order'));
      }
      // Mark before any await: an overlapping/replayed frame cannot race two
      // byte copies, even if a transport ignores the rejected second callback.
      attempt.receiving = true;
      const run = async () => {
        const {request,plan}=attempt;
        const expected = { nonce: session.nonce, binding: session.binding, revision: request.revision, sourceDigest: request.sourceDigest };
        const staged = readLocalDevQueryStagedFrame(plan, expected, value);
        attempt.stageDigest = staged.stageDigest;
        const publication = await storage.publishStaged(plan, expected, staged);
        attempt.publication = publication;
        await publication.assertCurrent();
        if (attempt.failed) throw localDevQueryExchangeFailure('parent-stage-invalidated');
        const frame: LocalDevQueryPublicationFrame = Object.freeze({ ...session, kind: 'quiescent-byte-publication', revision: request.revision,
          sourceDigest: request.sourceDigest, changedArtifactCount: staged.entries.length,
          outputDigest: `sha256:${createHash('sha256').update(JSON.stringify(publication.placements.map(row => [row.nodeId, row.placement.digest]))).digest('hex')}` });
        attempt.frame = frame;
        waitingForAdvance = true;
        let ack: unknown;
        try { ack = await onPublication(frame); } catch (cause) { throw localDevQueryExchangeFailure('parent-publication-callback', { cause }); }
        finally { waitingForAdvance = false; }
        if (attempt.failed) throw localDevQueryExchangeFailure('parent-publication-invalidated');
        if (!isLocalDevQueryPublicationAdvance(ack, frame)) throw failure('acknowledgement');
        attempt.advanced = true;
        return localDevQueryStageExchange('advance-stage', staged, frame.outputDigest);
      };
      const work = run().catch(cause => refuse(attempt, cause)).finally(() => { attempt.receiving = false; });
      attempt.stageWork = work; return work;
    },
    request(value: unknown, send:(request:LocalDevQueryBodyRequest|LocalDevQueryRootBodyRequest)=>Promise<unknown>) {
      if (phase !== 'open') return Promise.reject(failure('closed'));
      if (pending) return Promise.reject(failure('busy'));
      if (typeof send !== 'function') return Promise.reject(failure('input'));
      const request=root?readLocalDevQueryRootBodyRequest(value,session,root.modules.length):readLocalDevQueryBodyRequest(value,session);
      if (!request) return Promise.reject(failure('request'));
      if (request.revision !== revision + 1) return Promise.reject(failure('revision'));
      const plan=plans.get('queryNodeId'in request?request.queryNodeId:queryNodeId);if(!plan)return Promise.reject(failure('capture'));
      revision = request.revision;
      const attempt: Attempt = { request,plan, receiving: false, advanced: false, failed: false }; active = attempt;
      const run = Promise.resolve().then(() => send(request)).then(async reply => {
        const { publication, frame, stageDigest } = attempt;
        if (!publication || !frame || !stageDigest || !attempt.advanced || attempt.receiving || attempt.failed) throw localDevQueryExchangeFailure('parent-reply-order');
        readLocalDevQueryStageExchange(reply, { kind: 'validated-stage', nonce: session.nonce, binding: session.binding,
          revision: request.revision, sourceDigest: request.sourceDigest, stageDigest }, frame.outputDigest);
        await publication.assertCurrent();
        if (attempt.failed) throw localDevQueryExchangeFailure('parent-reply-invalidated');
        completed++;
        return Object.freeze({ kind: 'query-request-byte-publication-candidate', frame, publication });
      });
      const accepted = run.catch(async cause => {
        // A malformed/early terminal reply cannot abandon an already accepted
        // stage copy or release its pins before that copy has joined.
        attempt.failed = true; await attempt.stageWork?.catch(() => {});
        attempt.publication?.release(); return refuse(attempt, cause);
      }).finally(() => { active = undefined; pending = undefined; });
      pending = accepted; return accepted;
    },
    join(): Promise<void> { return pending?.then(() => {}, () => {}) ?? Promise.resolve(); },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing';
      closing = (async () => {
        await pending?.catch(() => {});
        try { await storage.close(); } catch { throw failure('close-incomplete'); }
        root?.close();plans.clear();phase = 'closed';
      })();
      return closing;
    },
  });
}
