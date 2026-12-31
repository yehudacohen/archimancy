import {
  type ApplicationAwsPlatformFinalBackup,
  type ApplicationAwsPlatformPostgresBackup,
  type ApplicationAwsPlatformStateLocation,
  applicationAwsPlatformStateLocation,
} from "@archimancy/deployment-compiler";
import { type ApplicationAwsDeploymentPlan, applicationEksProductMachineCredentialStatusTag } from "@archimancy/deployment-contract";
import type { ApplicationTypeKroPlatformComposition } from "@archimancy/deployment-typekro";
import { fromIni } from "@aws-sdk/credential-providers";
import type { Credentials } from "@distilled.cloud/aws/Credentials";
import type { Region } from "@distilled.cloud/aws/Region";
import * as eks from "@distilled.cloud/aws/eks";
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as ssm from "@distilled.cloud/aws/ssm";
import * as sts from "@distilled.cloud/aws/sts";
import type { AWSEnvironment } from "alchemy/AWS";
import { makeS3State } from "alchemy/AWS/StateStore";
import { State } from "alchemy/State/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import type { HttpClient } from "effect/unstable/http/HttpClient";
import {
  type ApplicationAwsDeployment,
  type ApplicationAwsDeploymentOptions,
  type ApplicationAwsDeploymentState,
  createApplicationAwsDeployment,
} from "./aws-deployment.js";
import {
  type ApplicationAwsCredentialProvider,
  type ApplicationAwsNativeProviderOptions,
  applicationAwsNativeAuthority,
} from "./aws-native-resources.js";
import {
  type ApplicationCnpgFinalBackupResult,
  type ApplicationEksClusterConnection,
  type ApplicationKubernetesApiTransport,
  applicationCnpgArchiveIsReady,
  applicationEksApiTransport,
  retireApplicationAcmeChallenges,
  runApplicationCnpgFinalBackup,
  switchApplicationEksPostgresWal,
} from "./aws-platform-final-backup.js";
import {
  type ApplicationBarmanArchive,
  type ApplicationPostgresBackupCatalog,
  applicationS3BarmanArchive,
  catalogApplicationBarmanBackups,
  verifyApplicationBarmanBackup,
} from "./aws-platform-postgres-backups.js";
import {
  reconcileApplicationStatefulSetNodeSelectors,
  reconcileApplicationStatefulSetVolumeExpansions,
} from "./aws-platform-statefulset-expansion.js";
import { assertApplicationAwsTypeKroCompositionsRegistered } from "./aws-typekro-composition.js";
import type { ApplicationAlchemyLeaseRelease } from "./lease.js";

type S3StateRequirements = AWSEnvironment | Credentials | Region | HttpClient;

/**
 * Alchemy state in an S3 bucket, under the same explicit AWS authority as the
 * native providers. Alchemy's S3 store creates the bucket (versioned,
 * encrypted) on first use; nothing touches AWS until the first state call.
 */
export function applicationAwsS3State(
  options: ApplicationAwsNativeProviderOptions & ApplicationAwsPlatformStateLocation,
): Layer.Layer<State, never, never> {
  const store = Layer.effect(State, Effect.gen(function* () {
    const context = yield* Effect.context<S3StateRequirements>();
    return yield* Effect.cached(makeS3State({ bucketName: options.bucket, prefix: options.prefix }).pipe(
      Effect.orDie,
      Effect.provideContext(context),
    ));
  }));
  // typecast: the S3 calls' HTTP client is supplied by the Archimancy Alchemy runtime that runs every effect.
  return store.pipe(Layer.provide(applicationAwsNativeAuthority(options)), Layer.orDie) as unknown as Layer.Layer<State, never, never>;
}

/** Takes the final backup; injected in tests, otherwise CloudNativePG through the cluster's API. */
export type ApplicationAwsPlatformFinalBackupRunner = (request: {
  readonly connection: ApplicationEksClusterConnection;
  readonly namespace: string;
  readonly cluster: string;
  readonly name: string;
  readonly report: (line: string) => void;
}) => Promise<ApplicationCnpgFinalBackupResult>;

export interface ApplicationAwsPlatformDeploymentOptions {
  readonly plan: ApplicationAwsDeploymentPlan;
  /** What a destroy backs up first, from `applicationAwsPlatformFinalBackup`. */
  readonly finalBackup: ApplicationAwsPlatformFinalBackup;
  readonly postgresBackup?: ApplicationAwsPlatformPostgresBackup;
  /** Local directory for the deployment lease; state is in S3. */
  readonly leaseRoot: string;
  /**
   * The AWS CLI profile whose credentials apply, destroy and status use,
   * loaded from the shared config files as the AWS SDK loads a named profile.
   */
  readonly awsProfile: string;
  /** Process environment; it is not a credential source when `awsProfile` is used. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly typeKroCompositions?: Readonly<Record<string, ApplicationTypeKroPlatformComposition>>;
  readonly owner?: string;
  /** Progress lines, for example interrupted creates repaired before a plan. */
  readonly report?: (line: string) => void;
}

export interface ApplicationAwsPlatformDeploymentDependencies {
  /** The Alchemy lifecycle; defaults to {@link createApplicationAwsDeployment}. */
  readonly lifecycle?: (options: ApplicationAwsDeploymentOptions) => Pick<ApplicationAwsDeployment, "apply" | "destroyDisposable" | "status" | "readState" | "releaseExitedLease">;
  readonly finalBackup?: ApplicationAwsPlatformFinalBackupRunner;
  readonly archive?: (authority: ApplicationAwsNativeProviderOptions, bucket: string) => ApplicationBarmanArchive;
  readonly kubernetes?: (connection: ApplicationEksClusterConnection) => ApplicationKubernetesApiTransport;
  readonly switchWal?: typeof switchApplicationEksPostgresWal;
  /** Retires cert-manager's ACME challenges before teardown; defaults to {@link retireApplicationAcmeChallenges} through the cluster's API. */
  readonly acmeRetirement?: (request: { readonly connection: ApplicationEksClusterConnection; readonly report: (line: string) => void }) => Promise<{ readonly certificates: number }>;
  readonly now?: () => Date;
  /** The profile's credential provider; defaults to the AWS SDK's `fromIni({ profile })`. */
  readonly credentials?: (profile: string) => ApplicationAwsCredentialProvider;
  /** The account the credentials belong to; defaults to STS GetCallerIdentity. */
  readonly callerAccount?: (authority: ApplicationAwsNativeProviderOptions) => Promise<string>;
  /** The EKS cluster's endpoint and CA from AWS, or undefined when it does not exist; defaults to EKS DescribeCluster. */
  readonly eksCluster?: (authority: ApplicationAwsNativeProviderOptions, clusterName: string) => Promise<{ readonly endpoint: string; readonly certificateAuthorityData: string } | undefined>;
}

/** EKS DescribeCluster under the given authority: the cluster's endpoint and CA, or undefined when it does not exist. */
export async function applicationAwsEksCluster(
  authority: ApplicationAwsNativeProviderOptions,
  clusterName: string,
): Promise<{ readonly endpoint: string; readonly certificateAuthorityData: string } | undefined> {
  // typecast: once the authority layer is provided the call needs nothing else; only the endpoint and CA are read.
  const response = await Effect.runPromise(eks.describeCluster({ name: clusterName }).pipe(
    // typecast: only the endpoint and CA of the generated response shape are read.
    Effect.map((described) => described as { readonly cluster?: { readonly endpoint?: string; readonly certificateAuthority?: { readonly data?: string } } } | undefined),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
    // typecast: the authority layer supplies the credentials and region the EKS call signs with.
    Effect.provide(Layer.mergeAll(applicationAwsNativeAuthority(authority), FetchHttpClient.layer) as never),
  ) as Effect.Effect<{ readonly cluster?: { readonly endpoint?: string; readonly certificateAuthority?: { readonly data?: string } } } | undefined>);
  const endpoint = response?.cluster?.endpoint;
  const certificateAuthorityData = response?.cluster?.certificateAuthority?.data;
  if (!response) return undefined;
  if (!endpoint || !certificateAuthorityData) throw new Error(`EKS cluster ${clusterName} exists but reports no endpoint or certificate authority yet.`);
  return { endpoint, certificateAuthorityData };
}

/** STS GetCallerIdentity under the given authority: the account its credentials belong to. */
export async function applicationAwsCallerAccount(authority: ApplicationAwsNativeProviderOptions): Promise<string> {
  // typecast: once the authority layer is provided the call needs nothing else; only its Account is read.
  const response = await Effect.runPromise(sts.getCallerIdentity({}).pipe(
    // typecast: the authority layer supplies the credentials and region the STS call signs with.
    Effect.provide(Layer.mergeAll(applicationAwsNativeAuthority(authority), FetchHttpClient.layer) as never),
  ) as Effect.Effect<{ readonly Account?: string }>);
  if (!response.Account) throw new Error("STS GetCallerIdentity returned no account.");
  return response.Account;
}

/** Checks the retained metadata before a stale deployment can re-register a retired client. */
export async function assertApplicationAwsMachineCredentialRevisions(
  authority: ApplicationAwsNativeProviderOptions,
  plan: ApplicationAwsDeploymentPlan,
  readStatus = readApplicationAwsMachineCredentialStatus,
): Promise<void> {
  for (const resource of plan.resources) {
    const tags = resource.configuration.tags;
    const isSecretResource = (resource.service === 'secrets-manager' || resource.service === 'ssm')
      && resource.resourceType === 'retained-generated-secret';
    if (!isSecretResource || !tags || typeof tags !== 'object'
      || Reflect.get(tags, applicationEksProductMachineCredentialStatusTag) !== 'active') continue;
    const status = resource.service === 'ssm' && readStatus === readApplicationAwsMachineCredentialStatus
      ? await readApplicationAwsSsmMachineCredentialStatus(authority, resource.physicalName)
      : await readStatus(authority, resource.physicalName);
    if (status === 'retired') {
      throw new Error(`PRODUCT_MACHINE_REVISION_RETIRED: ${resource.physicalName} is retired in ${resource.service === 'ssm' ? 'SSM Parameter Store' : 'Secrets Manager'} and requires a fresh higher revision.`);
    }
  }
}

function readApplicationAwsMachineCredentialStatus(authority: ApplicationAwsNativeProviderOptions, name: string): Promise<string | undefined> {
  // The authority layer supplies the AWS credentials. DescribeSecret reads only metadata.
  return Effect.runPromise(secretsmanager.describeSecret({ SecretId: name }).pipe(
    Effect.map(({ Tags }) => Tags?.find(({ Key }) => Key === applicationEksProductMachineCredentialStatusTag)?.Value),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
    Effect.provide(Layer.mergeAll(applicationAwsNativeAuthority(authority), FetchHttpClient.layer)),
  ));
}

function readApplicationAwsSsmMachineCredentialStatus(authority: ApplicationAwsNativeProviderOptions, name: string): Promise<string | undefined> {
  return Effect.runPromise(ssm.listTagsForResource({ ResourceType: "Parameter", ResourceId: name }).pipe(
    Effect.map(({ TagList }) => TagList?.find(({ Key }) => Key === applicationEksProductMachineCredentialStatusTag)?.Value),
    Effect.catchTag("InvalidResourceId", () => Effect.succeed(undefined)),
    Effect.provide(Layer.mergeAll(applicationAwsNativeAuthority(authority), FetchHttpClient.layer)),
  ));
}

export interface ApplicationAwsPlatformDeployment {
  readonly state: ApplicationAwsPlatformStateLocation;
  apply(): Promise<ApplicationAwsDeploymentState>;
  postgresBackups(generation?: number, report?: (line: string) => void): Promise<ApplicationPostgresBackupCatalog>;
  /**
   * Verifies the final Postgres backup and WAL archive, then destroys the
   * disposable tier. `skipFinalBackup` must be stated by the caller.
   */
  destroy(options: { readonly skipFinalBackup: boolean; readonly report?: (line: string) => void }): Promise<{ readonly finalBackup?: ApplicationCnpgFinalBackupResult }>;
  status(): Promise<ApplicationAwsDeploymentState | undefined>;
  /** Releases the local deployment lease of an apply whose process has exited. Calls no cloud API. */
  releaseExitedLease(): Promise<ApplicationAlchemyLeaseRelease>;
}

/**
 * The platform profile's apply path: the same Alchemy lifecycle as every AWS
 * plan, with its state in S3 and a final backup before destroy. Approval is
 * checked by the caller before this is constructed; constructing it calls no
 * cloud API.
 */
export function createApplicationAwsPlatformDeployment(
  options: ApplicationAwsPlatformDeploymentOptions,
  dependencies: ApplicationAwsPlatformDeploymentDependencies = {},
): ApplicationAwsPlatformDeployment {
  assertApplicationAwsTypeKroCompositionsRegistered(options.plan, options.typeKroCompositions);
  const accountId = options.plan.accountId;
  if (!accountId) throw new Error("An AWS platform plan must name its account.");
  const state = applicationAwsPlatformStateLocation(options.plan);
  const profile = options.awsProfile;
  if (!profile) throw new Error("PLATFORM_AWS_PROFILE_MISSING: set awsProfile in the platform spec. Nothing was applied and no cloud API was called.");
  const credentials = (dependencies.credentials ?? ((name: string) => fromIni({ profile: name })))(profile);
  const authority: ApplicationAwsNativeProviderOptions = { accountId, region: options.plan.region, environment: options.environment, credentials };
  // The first step of apply, destroy and status, before any create, delete or state read.
  let verified: Promise<void> | undefined;
  const verifyAccount = () => verified ??= (async () => {
    let account: string;
    try {
      account = await (dependencies.callerAccount ?? applicationAwsCallerAccount)(authority);
    } catch (cause) {
      verified = undefined;
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`PLATFORM_AWS_CREDENTIALS_MISSING: AWS CLI profile ${profile} has no usable credentials (${reason}). Sign in with \`aws login --profile ${profile}\` and retry. Nothing was changed.`);
    }
    if (account !== accountId) {
      throw new Error(`PLATFORM_AWS_ACCOUNT_MISMATCH: AWS CLI profile ${profile} is signed in to account ${account}, but this platform is for account ${accountId}. Nothing was changed.`);
    }
  })();
  const lifecycleOptions: ApplicationAwsDeploymentOptions = {
    plan: options.plan,
    stateRoot: options.leaseRoot,
    stateStore: applicationAwsS3State({ ...authority, ...state }),
    environment: options.environment,
    credentials,
    awsProfile: profile,
    ...(options.typeKroCompositions ? { typeKroCompositions: options.typeKroCompositions } : {}),
    ...(options.owner ? { owner: options.owner } : {}),
    ...(options.report ? { report: options.report } : {}),
  };
  const lifecycle = (dependencies.lifecycle ?? createApplicationAwsDeployment)(lifecycleOptions);
  const final = options.finalBackup;
  const auth = { environment: options.environment, awsProfile: profile };
  const kubernetes = dependencies.kubernetes ?? ((connection) => applicationEksApiTransport(connection, auth));
  const archiveLocation = () => {
    if (final.kind !== "backup") throw new Error("POSTGRES_BACKUP_UNAVAILABLE: this platform has no Postgres archive configured.");
    const destination = new URL(final.destination);
    const serverPrefix = destination.pathname.slice(1);
    const prefix = serverPrefix.slice(0, serverPrefix.lastIndexOf("/"));
    const archive = (dependencies.archive ?? applicationS3BarmanArchive)(authority, destination.hostname);
    return { archive, prefix, serverPrefix };
  };
  const catalog = (generation: number | undefined, backupId: string | undefined, report: (line: string) => void) => {
    if (final.kind !== "backup") throw new Error("POSTGRES_BACKUP_UNAVAILABLE: this platform has no Postgres archive configured.");
    const { archive, prefix } = archiveLocation();
    const excluded = options.postgresBackup?.excludedBackups;
    return catalogApplicationBarmanBackups({
      archive, prefix, cluster: final.cluster, report,
      ...(generation !== undefined ? { generation } : {}),
      ...(backupId !== undefined ? { backupId } : {}),
      ...(excluded ? { excluded } : {}),
    });
  };
  const runFinalBackup = dependencies.finalBackup ?? (async ({ connection, namespace, cluster, name, report }) => {
    if (final.kind !== "backup") throw new Error("FINAL_BACKUP_UNAVAILABLE: this platform has no Postgres archive configured.");
    const { archive, serverPrefix } = archiveLocation();
    return runApplicationCnpgFinalBackup({
      transport: kubernetes(connection), namespace, cluster, name, report, destination: final.destination,
      switchWal: (primary) => (dependencies.switchWal ?? switchApplicationEksPostgresWal)(connection, namespace, primary, auth),
      verifyArchive: (backup) => verifyApplicationBarmanBackup(archive, serverPrefix, backup.backupId, backup),
    });
  });
  // The plan issues ACME certificates when it installs cert-manager.
  const acmeIssuance = options.plan.resources.some(({ id }) => id === "incluster.cert-manager");
  const retireAcme = dependencies.acmeRetirement ?? (async ({ connection, report }) =>
    retireApplicationAcmeChallenges({ transport: applicationEksApiTransport(connection, { environment: options.environment, awsProfile: profile }), report }));
  const now = dependencies.now ?? (() => new Date());
  const liveClusterConnection = async (): Promise<ApplicationEksClusterConnection | undefined> => {
    const clusterName = options.plan.resources.find(({ id }) => id === "cluster")?.physicalName;
    if (!clusterName) return undefined;
    const live = await (dependencies.eksCluster ?? applicationAwsEksCluster)(authority, clusterName);
    return live ? { clusterName, ...live, region: options.plan.region } : undefined;
  };
  const verifyRestore = async () => {
    const restore = options.postgresBackup?.restoreFromGeneration;
    if (restore === undefined || final.kind !== "backup") return;
    const live = await liveClusterConnection();
    // A healthy or degraded-but-live database already archiving to this generation does not need to
    // replay a base backup again, including older generation-only profiles.
    if (live && await applicationCnpgArchiveIsReady(kubernetes(live), final.namespace, final.cluster, final.destination)) return;
    const id = options.postgresBackup?.restoreFromBackupId;
    if (id === undefined) {
      throw new Error("POSTGRES_RESTORE_ID_REQUIRED: run archimancy postgres-backups and pin its restoreFromGeneration and restoreFromBackupId before bootstrapping.");
    }
    if (!(await catalog(restore, id, options.report ?? (() => undefined))).newest) {
      throw new Error(`POSTGRES_RESTORE_UNVERIFIED: generation ${restore} backup ${id} failed archive verification. Select another verified backup before bootstrapping.`);
    }
  };
  const reconcileStatefulSetExpansions = async () => {
    const live = await liveClusterConnection();
    if (!live) return;
    await reconcileApplicationStatefulSetVolumeExpansions({
      transport: kubernetes(live),
      plan: options.plan,
      ...(options.report ? { report: options.report } : {}),
    });
    await reconcileApplicationStatefulSetNodeSelectors({
      transport: kubernetes(live),
      plan: options.plan,
      ...(options.report ? { report: options.report } : {}),
    });
  };
  return {
    state,
    apply: async () => {
      await verifyAccount();
      return (await lifecycle.apply(async () => {
        await verifyRestore();
        await reconcileStatefulSetExpansions();
      })).aws;
    },
    postgresBackups: async (generation, report = () => undefined) => {
      await verifyAccount();
      return catalog(generation, undefined, report);
    },
    status: async () => {
      await verifyAccount();
      return lifecycle.status();
    },
    releaseExitedLease: () => lifecycle.releaseExitedLease(),
    destroy: async ({ skipFinalBackup, report = () => undefined }) => {
      let finalBackup: ApplicationCnpgFinalBackupResult | undefined;
      if (!skipFinalBackup && options.finalBackup.kind === "unconfigured") {
        throw new Error("FINAL_BACKUP_UNAVAILABLE: Postgres has no backups configured, so a destroy would delete its data. Configure postgres.backup, or state --skip-final-backup. Nothing was deleted.");
      }
      await verifyAccount();
      const backingUp = !skipFinalBackup && options.finalBackup.kind === "backup";
      try {
        // Keep the same deployment lease from the final backup through deletion.
        await lifecycle.destroyDisposable(async () => {
          // If a failed apply left no state, ask AWS whether the cluster is running.
          const connection = backingUp || acmeIssuance
            ? clusterConnection(await lifecycle.readState(), options.plan.region) ?? await liveClusterConnection()
            : undefined;
          if (backingUp && final.kind === "backup") {
            if (!connection) {
              report("Final backup: no EKS cluster exists, so there is no Postgres to back up.");
            } else {
              const name = `final-${now().toISOString().replace(/[^0-9]/gu, "").slice(0, 14)}`;
              finalBackup = await runFinalBackup({ connection, namespace: final.namespace, cluster: final.cluster, name, report });
              report(finalBackup.phase === "no-cluster"
                ? `Final backup: Postgres ${final.namespace}/${final.cluster} is not installed in the cluster, so there is nothing to back up.`
                : `Final backup ${finalBackup.backupId} verified to ${final.destination}.`);
            }
          }
          // Keep cert-manager and its DNS role available while it retires its challenges.
          if (acmeIssuance && connection) await retireAcme({ connection, report });
        });
      } catch (cause) {
        throw nodeClassFinalizerStall(cause, options.plan.region, options.plan.resources.find(({ id }) => id === "cluster")?.physicalName, profile) ?? cause;
      }
      return finalBackup ? { finalBackup } : {};
    },
  };
}

/**
 * Karpenter's EC2NodeClass holds a finalizer until its controller has removed the instance profile
 * and launch templates through IAM and EC2. When that never finishes, the destroy times out on the
 * NodeClass and skips everything that waits for it (the cluster, nodes and network). Says so, and what
 * a person can do, without doing any of it.
 */
function nodeClassFinalizerStall(cause: unknown, region: string, cluster: string | undefined, profile: string): Error | undefined {
  const reason = cause instanceof Error ? cause.message : String(cause);
  if (!/ec2nodeclass/iu.test(reason) || !/timeout|timed out|failed delete/iu.test(reason)) return undefined;
  const name = cluster ?? "<cluster>";
  return new Error(
    `PLATFORM_NODECLASS_FINALIZER_STUCK: Karpenter's EC2NodeClass did not finish deleting, so the cluster, nodes and network were left in place (they are still billed). `
    + `Its finalizer needs Karpenter's controller to reach IAM and EC2 through the NAT instance; check that the NAT group, the public and private default routes and the subnet associations still exist `
    + `(\`node scripts/platform.mjs down --resume\` prints what it finds and the manual steps without running them). `
    + `Once the NodeClass is gone or its finalizer is cleared by hand, run \`node scripts/platform.mjs down\` again; the destroy continues from where it stopped. `
    + `Cluster ${name} in ${region}, AWS CLI profile ${profile}. Original error: ${reason}`,
    { cause },
  );
}

function clusterConnection(state: ApplicationAwsDeploymentState | undefined, region: string): ApplicationEksClusterConnection | undefined {
  const cluster = state?.directOutputs.cluster;
  if (!cluster) return undefined;
  const { clusterName, endpoint, certificateAuthorityData } = cluster;
  if (typeof clusterName !== "string" || typeof endpoint !== "string" || typeof certificateAuthorityData !== "string") return undefined;
  return { clusterName, endpoint, certificateAuthorityData, region };
}
