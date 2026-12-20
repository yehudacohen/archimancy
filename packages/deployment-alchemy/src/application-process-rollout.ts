import type * as Plan from 'alchemy/Plan';

/** Actual Ready process custody from the Local process provider. */
export interface PreparedApplicationProcessListener {
  prepareCutover(): () => void;
  discard(): Promise<void>;
  retirePrevious(): Promise<void>;
}

/** Stage a group when the native plan contains only eligible listener changes.
 * A new listener has no incumbent to stage. Reapplying the serving declarations
 * retires it if another candidate fails. */
export function selectApplicationProcessRollout(
  plan: Plan.Plan,
  resourceType: string,
  eligible: ReadonlySet<string>,
  additions?: ReadonlySet<string>,
) {
  const count = eligible.size + (additions?.size ?? 0);
  if (!count || Object.values(plan.deletions).some(Boolean)
    || Object.values(plan.actionDeletions).some(Boolean)
    || Object.values(plan.actions).some(action => action.action !== 'noop')) return;
  const effects = Object.values(plan.resources).filter(resource => resource.action !== 'noop');
  if (effects.length !== count || effects.some(({ action, resource }) => resource.Type !== resourceType
    || !(action === 'update' && eligible.has(resource.LogicalId)
      || action === 'create' && additions?.has(resource.LogicalId)))) return;

  const staged = new Map<string, PreparedApplicationProcessListener>();
  return {
    ids: [...eligible],
    stage(id: string, listener: PreparedApplicationProcessListener): boolean {
      if (!eligible.has(id)) return false;
      if (staged.has(id)) throw new Error('LOCAL_APPLICATION_PROCESS_ROLLOUT_DUPLICATE');
      staged.set(id, listener);
      return true;
    },
    cutover() {
      if (staged.size !== eligible.size) throw new Error('LOCAL_APPLICATION_PROCESS_ROLLOUT_UNREADY');
      const listeners = [...staged.values()];
      const commit = listeners.map(listener => listener.prepareCutover());
      for (const publish of commit) publish();
      return listeners;
    },
    async discard() {
      const results = await Promise.allSettled([...staged.values()].map(listener => listener.discard()));
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
      if (failures.length) throw new AggregateError(failures, 'LOCAL_APPLICATION_PROCESS_ROLLOUT_DISCARD_FAILED');
    },
  };
}
