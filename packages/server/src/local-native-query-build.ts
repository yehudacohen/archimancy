import { randomUUID } from 'node:crypto';
import type { LocalDevQueryBuildRunner } from '@archimancy/compiler/local-query-qualification';
import { reconcileLocalApplicationBuild } from '@archimancy/deployment-alchemy/local-application-build';

type BuildProps = Parameters<typeof reconcileLocalApplicationBuild>[1];
type BuildLease = Parameters<typeof reconcileLocalApplicationBuild>[3];

/** @internal Schedule the selected warm emission under the running application's
 * lease. A previous Build result is not a compiler candidate or a verified
 * dependency snapshot. Only the current invocation can issue its candidate. */
export function createLocalNativeQueryBuildRunner(privateRoot: string, props: BuildProps, lease: BuildLease,
  assertCurrent: () => Promise<void>): LocalDevQueryBuildRunner {
  return async (input, emit, published) => {
    const sources = new Map<string, string>();
    const targets = input.targets.map(target => {
      return {
        id: target.id,
        fingerprint: input.compilerBinding,
        inputs: target.inputs.map(({ id, digest }) => {
          const previous = sources.get(id);
          if (previous !== undefined && previous !== digest) throw new Error('LOCAL_QUERY_BUILD_INPUT_CHANGED');
          sources.set(id, digest);
          return id;
        }),
      };
    });
    const current = {
      globalFingerprint: input.compilerBinding,
      closed: false,
      inputs: Array.from(sources, ([id, fingerprint]) => ({ id, fingerprint, dependencies: [] })),
      targets,
    };
    let prepared = false, emitted = false;
    let result: { readonly value: Awaited<ReturnType<typeof emit>>; readonly baselineReference: string } | undefined;
    const output = await reconcileLocalApplicationBuild(privateRoot, props, {
      async prepare() {
        if (prepared) throw new Error('LOCAL_QUERY_BUILD_PREPARATION_INVALID');
        prepared = true;
        return {
          current,
          verifiedOutputs: [],
          assertCurrent,
          async compile(plan) {
            const affected = targets.map(target => target.id);
            if (plan.compileTargets.length !== affected.length || plan.reuseTargets.length || plan.retiredTargets.length
              || !plan.compileTargets.every(id => affected.includes(id))) throw new Error('LOCAL_QUERY_BUILD_PLAN_CHANGED');
            if (emitted) throw new Error('LOCAL_QUERY_BUILD_ALREADY_EMITTED');
            emitted = true;
            const value = await emit();
            const remaining = new Set(affected);
            const artifacts = published(value).map(({ nodeId, reference, digest, inputFingerprint, members }) => {
              if (!remaining.delete(nodeId)) throw new Error('LOCAL_QUERY_BUILD_PUBLICATION_MISMATCH');
              return { nodeId, reference, digest, ...(inputFingerprint ? { inputFingerprint } : {}), ...(members ? { members } : {}) };
            }).sort((a, b) => a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0);
            const artifactReference = artifacts[0]?.reference;
            if (remaining.size || !artifactReference) throw new Error('LOCAL_QUERY_BUILD_PUBLICATION_MISMATCH');
            return { async commit() {
              const baselineReference = randomUUID();
              result = { value, baselineReference };
              return { baselineReference, artifactReference, artifacts };
            } };
          },
        };
      },
    }, lease, assertCurrent);
    if (!result || result.baselineReference !== output.baselineReference) {
      throw new Error('LOCAL_QUERY_BUILD_RESULT_UNAVAILABLE');
    }
    return result.value;
  };
}
