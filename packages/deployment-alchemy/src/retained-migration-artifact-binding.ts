import * as Diff from 'alchemy/Diff';
import * as Provider from 'alchemy/Provider';
import {
  type Resource as AlchemyResource,
  Resource as defineAlchemyResource,
} from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';

export interface ApplicationRetainedMigrationArtifactBindingProps {
  readonly deploymentNodeId: string;
  readonly digest: string;
  readonly immutableReference: string;
  readonly prerequisites?: readonly unknown[];
}

export interface ApplicationRetainedMigrationArtifactBindingAttributes {
  readonly deploymentNodeId: string;
  readonly digest: string;
  readonly immutableReference: string;
  readonly ready: true;
}

type ApplicationRetainedMigrationArtifactBindingResource = AlchemyResource<
  'Archimancy.RetainedMigrationArtifactBinding',
  ApplicationRetainedMigrationArtifactBindingProps,
  ApplicationRetainedMigrationArtifactBindingAttributes
>;

/**
 * Internal Alchemy state binding for an already-reconciled retained migration.
 * It carries dependency identity only; the selected executor owns every effect.
 */
export const ApplicationRetainedMigrationArtifactBinding =
  defineAlchemyResource<ApplicationRetainedMigrationArtifactBindingResource>(
    'Archimancy.RetainedMigrationArtifactBinding',
    { defaultRemovalPolicy: 'retain' },
  );

export function applicationRetainedMigrationArtifactBindingProvider(options: {
  readonly reconcile: (deploymentNodeId: string) => Promise<{
    readonly artifactId: string;
    readonly executed: string;
    readonly ready: boolean;
  }>;
}): Layer.Layer<
  Provider.Provider<ApplicationRetainedMigrationArtifactBindingResource>,
  never,
  never
> {
  return Provider.succeed(ApplicationRetainedMigrationArtifactBinding, {
    version: 2,
    read: ({ output }) => Effect.succeed(output),
    list: () => Effect.succeed([]),
    // Persisted READY state is evidence of an earlier apply, never authority
    // for the current one. Planning remains effect-free, but every apply must
    // enter reconcile and re-observe the current lease, selected Secret,
    // immutable sources, and database ledger. This also makes a desired
    // digest/reference transition explicit instead of comparing output only
    // with the old props. When the desired migration identity matches the
    // already-converged output, declare those output attributes stable so
    // downstream workloads remain no-ops during unchanged plans.
    // typecast: keep Alchemy's update decision discriminated through Effect inference.
    diff: ({ news, output }) => Effect.succeed({
      action: 'update' as const,
      ...(output
        && Diff.isResolved(news)
        && news.deploymentNodeId === output.deploymentNodeId
        && news.digest === output.digest
        && news.immutableReference === output.immutableReference
        ? { stables: ['deploymentNodeId', 'digest', 'immutableReference', 'ready'] }
        : {}),
    }),
    // A retained migration may own a live psql child. Alchemy evaluates
    // sibling resources concurrently and interrupts remaining provider
    // effects when one sibling fails. Deferring interruption until the
    // reconcile promise reaches its own retirement barrier keeps the outer
    // deployment operation (and therefore its heartbeat lease) alive until
    // the child has conclusively closed or the operation finishes normally.
    reconcile: ({ news }) => Effect.uninterruptible(Effect.tryPromise({
      try: async () => {
        const result = await options.reconcile(news.deploymentNodeId);
        if (!result.ready) {
          throw new Error(`POSTGRES_RETAINED_MIGRATION_PROGRESS_RECORDED:${result.artifactId}:${result.executed}`);
        }
        return Object.freeze({
          deploymentNodeId: news.deploymentNodeId,
          digest: news.digest,
          immutableReference: news.immutableReference,
          // typecast: only the already-validated ready branch may issue this output.
          ready: true as const,
        });
      },
      catch: cause => cause instanceof Error ? cause : new Error(String(cause)),
    })),
    delete: () => Effect.void,
  });
}
