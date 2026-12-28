import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ApplicationOperationCatalog, ApplicationStaticAuthorityManifest } from '@archimancy/core';
import {
  type ApplicationDeploymentGraph,
  type ApplicationExternalProviderDeploymentNode,
  type ApplicationOperationCatalogActivationDocument,
  applicationOperationCatalogActivationConfiguration,
  isApplicationOperationCatalogActivationNode,
} from '@archimancy/deployment-contract';
import {
  type ApplicationAuthorityPostgresSql,
  ApplicationCatalogError,
  PostgresApplicationOperationCatalogRepository,
  createApplicationOperationAuthorityRuntime,
} from '@archimancy/operations';
import * as Diff from 'alchemy/Diff';
import * as Provider from 'alchemy/Provider';
import {
  type Resource as AlchemyResource,
  Resource as defineAlchemyResource,
} from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';

export interface ApplicationOperationCatalogActivationProps {
  readonly revision: string;
  readonly catalogDigest: string;
  readonly authorityManifestDigest?: string;
  readonly databases: readonly string[];
  /** The deploy's activation intent for this revision. */
  readonly sequence: string;
  readonly prerequisites?: readonly unknown[];
}

export interface ApplicationOperationCatalogActivationAttributes {
  readonly revision: string;
  /** The intent the catalog was activated with; every workload of the deploy carries it. */
  readonly sequence: string;
}

type ApplicationOperationCatalogActivationResource = AlchemyResource<
  'Archimancy.OperationCatalogActivation',
  ApplicationOperationCatalogActivationProps,
  ApplicationOperationCatalogActivationAttributes
>;

/**
 * The deploy step that activates the operation catalog, after the database
 * migrations and before any workload of the deploy starts.
 */
export const ApplicationOperationCatalogActivation =
  defineAlchemyResource<ApplicationOperationCatalogActivationResource>(
    'Archimancy.OperationCatalogActivation',
    { defaultRemovalPolicy: 'retain' },
  );

export function applicationOperationCatalogActivationProvider(options: {
  readonly activate: (
    props: ApplicationOperationCatalogActivationProps,
  ) => Promise<ApplicationOperationCatalogActivationAttributes | void>;
}): Layer.Layer<Provider.Provider<ApplicationOperationCatalogActivationResource>, never, never> {
  return Provider.succeed(ApplicationOperationCatalogActivation, {
    version: 1,
    read: ({ output }) => Effect.succeed(output),
    list: () => Effect.succeed([]),
    // An earlier activation is no evidence for this apply: a restored or
    // replaced database must be activated again. Activation of an active
    // revision is a read, so every apply enters reconcile. When the desired
    // revision and activation intent sequence match the prior output, mark
    // them stable so downstream application resources plan as no-ops.
    // typecast: keep Alchemy's update decision discriminated through Effect inference.
    diff: ({ news, output }) => {
      const stable = output !== undefined
        && Diff.isResolved(news)
        && news.revision === output.revision
        && (() => {
          const newsIntent = parseActivationIntent(news.sequence);
          const outputIntent = parseActivationIntent(output.sequence);
          return newsIntent !== undefined && outputIntent !== undefined && outputIntent >= newsIntent;
        })();
      return Effect.succeed({
        action: 'update' as const,
        ...(stable ? { stables: ['revision', 'sequence'] } : {}),
      });
    },
    // Activation holds database transactions; let it finish rather than
    // interrupt it when a sibling resource fails.
    reconcile: ({ news }) => Effect.uninterruptible(Effect.tryPromise({
      try: async () => {
        const result = await options.activate(news);
        return Object.freeze(result ?? { revision: news.revision, sequence: news.sequence });
      },
      catch: cause => cause instanceof Error ? cause : new Error(String(cause)),
    })),
    // Catalog history stays in the database; a later deploy drains and retires it.
    delete: () => Effect.void,
  });
}

export function operationCatalogActivationNodes(
  graph: ApplicationDeploymentGraph,
): readonly ApplicationExternalProviderDeploymentNode[] {
  return graph.nodes.filter(isApplicationOperationCatalogActivationNode);
}

export function operationCatalogActivationProps(
  node: ApplicationExternalProviderDeploymentNode,
  sequence: string,
  prerequisites: readonly unknown[],
): ApplicationOperationCatalogActivationProps {
  const configuration = applicationOperationCatalogActivationConfiguration(node);
  return {
    revision: configuration.revision,
    catalogDigest: configuration.catalog.digest,
    ...(configuration.authorityManifest ? { authorityManifestDigest: configuration.authorityManifest.digest } : {}),
    databases: configuration.databases,
    sequence,
    prerequisites,
  };
}

export interface ApplicationOperationCatalogActivationDatabase {
  readonly sql: ApplicationAuthorityPostgresSql;
  close(): Promise<void>;
}

/**
 * Activate the compiled catalog and reconcile its static authority in each
 * database of the activation node, with the deploy's intent. A refusal (an
 * incompatible change, a superseded intent) throws, so the deploy stops
 * before its workloads replace the ones serving the active revision.
 */
export async function activateApplicationOperationCatalog(input: {
  readonly node: ApplicationExternalProviderDeploymentNode;
  readonly props: ApplicationOperationCatalogActivationProps;
  readonly openDatabase: (databaseArtifactId: string) => Promise<ApplicationOperationCatalogActivationDatabase>;
  readonly assertLeaseCurrent: () => Promise<void>;
  /**
   * Explicitly authorize reviving a draining or retired revision even when the
   * database's active revision carries a strictly newer deploy intent.
   * Defaults to `false` so stale concurrent deploys still fail closed with
   * `CATALOG_SUPERSEDED`.
   */
  readonly reviveSuperseded?: boolean;
  readonly now?: () => number;
}): Promise<ApplicationOperationCatalogActivationAttributes> {
  const configuration = applicationOperationCatalogActivationConfiguration(input.node);
  if (input.props.revision !== configuration.revision || input.props.catalogDigest !== configuration.catalog.digest
    || input.props.authorityManifestDigest !== configuration.authorityManifest?.digest
    || input.props.databases.join('\0') !== configuration.databases.join('\0')) {
    throw new Error('OPERATION_CATALOG_ACTIVATION_MISMATCH: the activation step does not match its deployment node.');
  }
  const activationIntent = parseActivationIntent(input.props.sequence);
  if (activationIntent === undefined) {
    throw new Error('OPERATION_CATALOG_ACTIVATION_INTENT_INVALID: the activation step requires the deploy intent sequence.');
  }
  const catalog = await readDocument<ApplicationOperationCatalog>(configuration.catalog, 'catalog');
  if (catalog.apiVersion !== 'archimancy.operationCatalog/v1alpha1' || catalog.revision !== configuration.revision
    || !Array.isArray(catalog.operations)) {
    throw new Error(`OPERATION_CATALOG_ACTIVATION_DOCUMENT_INVALID: ${configuration.catalog.path} is not catalog ${configuration.revision}.`);
  }
  const authorityManifest = configuration.authorityManifest
    ? await readDocument<ApplicationStaticAuthorityManifest>(configuration.authorityManifest, 'authority manifest')
    : undefined;
  const now = input.now ?? Date.now;
  let effectiveIntent = activationIntent;
  for (const database of configuration.databases) {
    await input.assertLeaseCurrent();
    const session = await input.openDatabase(database);
    try {
      const prepareWithIntent = (intent: number) => createApplicationOperationAuthorityRuntime({
        sql: session.sql,
        application: catalog.application,
        catalog,
        ...(authorityManifest ? { authorityManifest } : {}),
        // The migration this step follows installed the schema.
        schemaMode: 'verify',
        catalogActivation: 'activate',
        activationIntent: intent,
        catalogHeaderCacheTtlMs: 0,
      }).prepare();
      try {
        const prepared = await prepareWithIntent(activationIntent);
        if (prepared.activationIntent !== undefined) {
          effectiveIntent = Math.max(effectiveIntent, prepared.activationIntent);
        }
      } catch (error) {
        if (!(error instanceof ApplicationCatalogError) || error.code !== 'CATALOG_SUPERSEDED') {
          throw error;
        }
        const repository = new PostgresApplicationOperationCatalogRepository(
          session.sql,
          undefined,
          undefined,
          { headerCacheTtlMs: 0 },
        );
        const catalogs = await repository.relevantCatalogs(catalog.application, [catalog.revision]);
        const active = catalogs.find((candidate) => candidate.state === 'active');
        const existing = catalogs.find((candidate) => candidate.revision === catalog.revision);
        if (!existing || (existing.state !== 'draining' && existing.state !== 'retired')
          || !active || active.revision === catalog.revision || active.activationIntent === undefined) {
          throw error;
        }
        // Automatic revival only handles equal-intent out-of-band drift (for example
        // another revision inheriting this revision's intent without a newer deploy).
        // A strictly newer active deploy intent still fails closed unless opted in.
        const equalIntentDrift = active.activationIntent === activationIntent
          && existing.activationIntent === activationIntent;
        const explicitRollback = input.reviveSuperseded === true && active.activationIntent > activationIntent;
        if (!equalIntentDrift && !explicitRollback) {
          throw error;
        }
        const floor = active.activationIntent + 1;
        const reviveIntent = Math.max(Math.trunc(now()), floor);
        if (!Number.isSafeInteger(reviveIntent) || reviveIntent <= active.activationIntent) {
          throw new Error(
            `OPERATION_CATALOG_ACTIVATION_INTENT_INVALID: cannot compute a safe revival intent above ${active.activationIntent}.`,
          );
        }
        await input.assertLeaseCurrent();
        const revived = await prepareWithIntent(reviveIntent);
        effectiveIntent = Math.max(effectiveIntent, reviveIntent, revived.activationIntent ?? 0);
      }
    } finally {
      await session.close();
    }
  }
  return Object.freeze({ revision: configuration.revision, sequence: String(effectiveIntent) });
}

function parseActivationIntent(value: string): number | undefined {
  if (!/^(0|[1-9][0-9]{0,15})$/u.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

async function readDocument<T>(document: ApplicationOperationCatalogActivationDocument, label: string): Promise<T> {
  const bytes = await readFile(document.path);
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (digest !== document.digest) {
    throw new Error(`OPERATION_CATALOG_ACTIVATION_DOCUMENT_CHANGED: the compiled ${label} ${document.path} no longer has digest ${document.digest}.`);
  }
  // typecast: the compiler wrote this document; its shape is checked by the caller and the authority runtime.
  return JSON.parse(bytes.toString('utf8')) as T;
}
