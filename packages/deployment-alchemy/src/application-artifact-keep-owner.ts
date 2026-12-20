import * as Effect from 'effect/Effect';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import { applicationAlchemyOperationalStateService, inspectApplicationAlchemyOperationalArtifactKeepSet,
  assertApplicationAlchemyOperationalArtifactKeepSetCurrent, type ApplicationAlchemyOperationalArtifactKeepSet } from './operational-state.js';

interface Scope { readonly active: boolean; readonly complete: boolean; readonly generation: number; }
const unavailable = () => new Error('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');

/** One metadata slot on the ORIGINAL native lifetime, not another state store,
 * lease, registry or cleanup owner. Real keys come from its existing StateService.
 * Capture is optional preservation work: it cannot turn a successful apply into
 * an application failure. Its caller retains the ordinary post-apply authority
 * check. No error body, graph/configuration or private result is logged. */
export function createApplicationArtifactKeepOwner(lease: ApplicationAlchemyBorrowedOperationalLease,
  scope: () => Scope) {
  const service = applicationAlchemyOperationalStateService(lease);
  let phase: 'open' | 'closing' | 'closed' = 'open';
  let latest: { readonly generation: number; readonly snapshot: ApplicationAlchemyOperationalArtifactKeepSet } | undefined;
  let state: 'not-captured' | 'capturing' | 'captured' | 'unavailable' = 'not-captured';
  let pending: Promise<void> = Promise.resolve(), closing: Promise<void> | undefined;
  const selected = (generation: number) => {
    const now = scope();
    if (phase !== 'open' || !now.active || !now.complete || now.generation !== generation) throw unavailable();
  };
  return Object.freeze({
    /** Passive path-free state only. Captured does not mean revalidated/current. */
    observation() { return Object.freeze({ state: phase === 'closed' ? 'closed' : phase === 'closing' ? 'closing' : state,
      ...(latest ? { generation: latest.generation } : {}) }); },
    capture(generation: number): Promise<void> {
      if (phase !== 'open') return Promise.resolve();
      const operation = pending.then(async () => {
        state = 'capturing';
        try {
          selected(generation); await lease.assertCurrent();
          const resourceFqns = await Effect.runPromise(service.list({ stack: lease.identity.key, stage: 'resources' }));
          selected(generation);
          const snapshot = await inspectApplicationAlchemyOperationalArtifactKeepSet(lease, { stage: 'resources', resourceFqns });
          selected(generation); await lease.assertCurrent(); selected(generation);
          latest = Object.freeze({ generation, snapshot }); state = 'captured';
        } catch {
          // Only this optional metadata task is caught, never application apply,
          // provider readiness or the caller's existing final authority check.
          latest = undefined; state = 'unavailable';
        }
      });
      pending = operation; return operation;
    },
    read(): Promise<ApplicationAlchemyOperationalArtifactKeepSet> {
      if (phase !== 'open') return Promise.reject(unavailable());
      const operation = pending.then(async () => {
        if (phase !== 'open' || state !== 'captured' || !latest) throw unavailable();
        const captured = latest; selected(captured.generation);
        await assertApplicationAlchemyOperationalArtifactKeepSetCurrent(captured.snapshot);
        selected(captured.generation);
        if (latest !== captured || state !== 'captured') throw unavailable();
        return captured.snapshot;
      });
      // Preserve the caller's read failure while joining all metadata work before
      // original-owner retirement. A rejected read cannot poison future capture.
      pending = operation.then(() => undefined, () => undefined);
      return operation;
    },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing';
      closing = pending.then(() => { latest = undefined; phase = 'closed'; });
      return closing;
    },
  });
}
