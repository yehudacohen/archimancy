import type { ApplicationAlchemyDeploymentOptions } from '@archimancy/deployment-alchemy';
import type { StagedApplicationInstance } from './application-deployment-instance-files.js';

export interface ApplicationDeploymentCommandIo {
  readonly cwd: string;
  stdout(message: string): void;
  stderr(message: string): void;
}

/** Alchemy state in S3 instead of this host's disk, so more than one host can apply the installation. */
export interface ApplicationDeployStateOptions {
  readonly bucket: string;
  /** One prefix per product and environment. */
  readonly prefix: string;
  /** Credentials and region for a workload deploy; a product deploy uses its platform plan's. */
  readonly awsProfile?: string;
  readonly region?: string;
  readonly accountId?: string;
  /** Take the writer lock from this named holder instead of refusing. */
  readonly breakLock?: string;
}

export interface ApplicationDeployCommandOptions {
  /** Shared Alchemy state; absent means local state under the project root. */
  readonly state?: ApplicationDeployStateOptions;
  readonly context: string;
  /** Canonical v0.9 assembly profile; independent of installation capacity/profile fields. */
  readonly profile?: string;
  readonly strategy?: 'direct' | 'kro';
  readonly outDir?: string;
  /** Existing deployed artifact root consulted before a fresh plan-only run. */
  readonly priorOutDir?: string;
  readonly compositionName?: string;
  readonly connectionBindings?: string;
  readonly instance?: string;
  readonly skipAppBuild?: boolean;
  readonly skipImageBuild?: boolean;
  /** Rebuild and push container images even when content-addressed tags already exist. */
  readonly forceRebuild?: boolean;
  readonly planOnly?: boolean;
  /** Canonical ApplicationPlan rendering selected by `archimancy plan`. */
  readonly planFormat?: 'text' | 'json' | 'graph';
  /** Previous canonical ApplicationPlan used for a categorized plan diff. */
  readonly planDiff?: string;
  /** Replace the generated ApplicationHost through a TypeKro dev aspect. */
  readonly development?: boolean;
  /**
   * Permit one reviewed TypeKro root-schema migration during this deployment.
   *
   * This is deliberately invocation-scoped rather than a project default:
   * subsequent deployments return to fail-closed compatibility.
   */
  readonly allowBreakingChanges?: boolean;
  /** Exact released deployment lineage acknowledged for active-state migration. */
  readonly migrateFrom?: '0.7.1';
  readonly runtimeEntrypoint?: string;
  readonly acknowledge?: readonly string[];
}

export interface ApplicationDeleteCommandOptions {
  /** Shared Alchemy state; absent means local state under the project root. */
  readonly state?: ApplicationDeployStateOptions;
  readonly context: string;
  /** Assembly profile recorded by the deployment being observed or destroyed. */
  readonly profile?: string;
  readonly outDir?: string;
  readonly compositionName?: string;
  readonly instanceName?: string;
  readonly controlPlaneNamespace?: string;
  /**
   * 3-tier teardown mode for `archimancy destroy`:
   * - `safe` (default): removes stateless workloads, preserves stateful data
   * - `unsafe`: removes application-owned data/PVCs/DBs/namespaces via TypeKro
   * - `nuke`: runs `unsafe`, then strips stuck finalizers on managed namespaces
   */
  readonly mode?: 'safe' | 'unsafe' | 'nuke';
  /** Explicitly acknowledge permanent data loss for `--mode unsafe`. */
  readonly acknowledgeUnsafeTeardown?: boolean;
  /** Orphaned namespace(s) to remove directly with `--mode nuke` without an Alchemy state file. */
  readonly namespaces?: readonly string[];
}

export interface ApplicationStatusCommandOptions
  extends ApplicationDeleteCommandOptions {
  readonly json?: boolean;
}

export interface ApplicationDeploymentCommandRuntime {
  readonly eksProduct?: NonNullable<ApplicationAlchemyDeploymentOptions['eksProduct']> & {
    readonly manifest: string;
    readonly instance: StagedApplicationInstance;
    readonly repositoryUri: string;
  };
  runChild(options: {
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
  }): Promise<number>;
  runBuild(
    entrypoint: string,
    options: {
      readonly outDir?: string;
      readonly outputRetention?: 'ephemeral' | 'retained';
      readonly typekro?: boolean;
      readonly compositionName?: string;
      readonly connectionBindings?: string;
      readonly production?: boolean;
      readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
      readonly profile?: string;
      /**
       * Authored installation manifest used to concretize schema.spec values
       * before profile-specific artifact validation. The isolated compiler
       * receives the path, never the manifest contents, in its process argv.
       */
      readonly installationSpecPath?: string;
    },
    io: ApplicationDeploymentCommandIo,
  ): Promise<number>;
}

export type ApplicationDeploymentPhase =
  | 'application-build'
  | 'composition-compile'
  | 'instance-selection'
  | 'profile-transition'
  | 'deployment-plan'
  | 'deployment-migration'
  | 'registry-resolution'
  | 'pull-secret-verification'
  | 'alchemy-plan'
  | 'alchemy-apply'
  | 'alchemy-destroy'
  | 'authoritative-readiness'
  | 'exposure-verification';

export const applicationDeploymentPhaseRemediation: Readonly<
  Record<ApplicationDeploymentPhase, string>
> = {
  'application-build': 'Run the application package build directly and fix its first reported error.',
  'composition-compile': 'Run archimancy build --typekro and inspect the compiler diagnostic.',
  'instance-selection': 'Provide exactly one authored root Application CR with --instance <path>.',
  'profile-transition': 'Inspect the current and desired installation profiles, then supply only the exact acknowledgement printed by the plan when a reviewed destructive transition is intentional.',
  'deployment-plan': 'Inspect application-deployment-graph.json and fix the first invalid identity, dependency, output, ownership, or lifecycle diagnostic.',
  'deployment-migration': 'Inspect the generated migration proposal and persisted migration run; resume the same deployment, or follow its explicit forward-recovery diagnostic.',
  'registry-resolution': 'Verify the selected Kubernetes context, registry Service, and provider endpoint.',
  'pull-secret-verification': 'Ensure the graph-created pull Secret is present in every authored workload namespace.',
  'alchemy-plan': 'Inspect the portable deployment graph and TypeKro semantic diagnostics.',
  'alchemy-apply': 'Inspect the failed Alchemy resource and retry only after its dependency is healthy.',
  'alchemy-destroy': 'Inspect the failed resource/finalizer and resume the same Alchemy destroy transaction.',
  'authoritative-readiness': 'Inspect the root Application status and the pending provider or workload named by it.',
  'exposure-verification': 'Inspect the projected URL and the selected exposure provider.',
};
