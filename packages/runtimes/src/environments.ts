import {
  type ApplicationAssemblyProfileBuilder,
  type ApplicationAssemblyProfileDefinition,
  type ApplicationProfileFragment,
  profileFragment,
} from '@archimancy/archimancy';
import type {
  DatabaseBranchOptions,
  DatabaseBranchPlan,
  RuntimeDatabaseBranchingController,
} from './branching.js';
import { assertDnsLabel } from './overrides.js';
import {
  type NormalizedRuntimeSecretMetadata,
  normalizeRuntimeSecretDeclaration,
  type RuntimeSecretDeclaration,
  type RuntimeSecretInput,
} from './secrets.js';

export interface RuntimeEnvironmentApplicationHandle {
  readonly name: string;
  readonly namespace?: string | undefined;
  profile(
    name: string,
    configure: (profile: ApplicationAssemblyProfileBuilder) => void,
  ): ApplicationAssemblyProfileDefinition;
}

export interface RuntimeIdentityParityDeclaration {
  readonly schema: string;
  readonly provider?: 'ory' | 'deterministic' | 'custom';
}

export interface RuntimeObjectsParityDeclaration {
  readonly enabled?: boolean;
  readonly bucket?: string;
}

export interface RuntimeSharedApplicationContract {
  readonly application: string;
  readonly namespace: string;
  readonly databases: readonly string[];
  readonly identity?: RuntimeIdentityParityDeclaration;
  readonly secrets: readonly NormalizedRuntimeSecretMetadata[];
  readonly objects?: RuntimeObjectsParityDeclaration;
}

export interface RuntimeProviderExplanationEntry {
  readonly token: string;
  readonly kind: string;
  readonly detail: string;
}

export interface RuntimeEnvironmentExplanation {
  readonly apiVersion: 'archimancy.runtimeExplain/v1alpha1';
  readonly application: string;
  readonly environment: string;
  readonly target: 'local' | 'aws-eks';
  readonly releaseTrain: string;
  readonly pins: Readonly<Record<string, string>>;
  readonly databases: readonly string[];
  readonly secrets: readonly { readonly id: string; readonly keys: readonly string[]; readonly kind: string }[];
  readonly identity?: { readonly provider: string; readonly schemaConfigured: boolean };
  readonly providers: readonly RuntimeProviderExplanationEntry[];
  readonly defaults: Readonly<Record<string, unknown>>;
  readonly overrides: Readonly<Record<string, readonly string[]>>;
  readonly fragments: readonly string[];
  readonly branching: { readonly backend: 'postgres-template' | 'cnpg-snapshot' };
  formatText(): string;
}

export interface ResolvedRuntimeEnvironmentBinding {
  readonly name: string;
  readonly target: 'local' | 'aws-eks';
  readonly fragments: readonly ApplicationProfileFragment[];
  readonly fragment: ApplicationProfileFragment;
  readonly profile: ApplicationAssemblyProfileDefinition;
  readonly database: RuntimeDatabaseBranchingController;
  readonly explain: () => RuntimeEnvironmentExplanation;
  readonly variants?: Readonly<Record<string, ResolvedRuntimeEnvironmentBinding>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RuntimeEnvironmentRecipe {
  readonly kind: 'local' | 'aws-eks';
  readonly declaredDatabases?: readonly string[];
  readonly declaredIdentitySchema?: string;
  bind(
    environmentName: string,
    shared: RuntimeSharedApplicationContract,
    registerProfile: (
      name: string,
      fragments: readonly ApplicationProfileFragment[],
    ) => ApplicationAssemblyProfileDefinition,
  ): ResolvedRuntimeEnvironmentBinding;
}

export interface DefineEnvironmentsConfig {
  readonly databases: readonly string[];
  readonly identity?: RuntimeIdentityParityDeclaration;
  readonly secrets?: Readonly<Record<string, RuntimeSecretInput | RuntimeSecretDeclaration>>;
  readonly objects?: RuntimeObjectsParityDeclaration;
  readonly local?: RuntimeEnvironmentRecipe;
  readonly staging?: RuntimeEnvironmentRecipe;
  readonly production?: RuntimeEnvironmentRecipe;
  readonly environments?: Readonly<Record<string, RuntimeEnvironmentRecipe>>;
}

export interface DefinedEnvironments {
  readonly apiVersion: 'archimancy.environments/v1alpha1';
  readonly application: string;
  readonly namespace: string;
  readonly databases: readonly string[];
  readonly secrets: readonly NormalizedRuntimeSecretMetadata[];
  readonly environments: Readonly<Record<string, ResolvedRuntimeEnvironmentBinding>>;
  readonly providers: {
    readonly databases: readonly string[];
    readonly environmentNames: readonly string[];
  };
  readonly database: {
    branch(name: string, options: DatabaseBranchOptions): DatabaseBranchPlan;
  };
  explain(environmentName: string): RuntimeEnvironmentExplanation;
}

export function formatRuntimeEnvironmentExplanation(
  explanation: Omit<RuntimeEnvironmentExplanation, 'formatText'>,
): string {
  const lines = [
    `Runtime Environment: ${explanation.application} (${explanation.environment})`,
    `  target: ${explanation.target}`,
    `  releaseTrain: ${explanation.releaseTrain}`,
    `  databases: ${explanation.databases.join(', ')}`,
    `  branching: ${explanation.branching.backend}`,
    `  fragments: ${explanation.fragments.join(', ')}`,
    '  pins:',
    ...Object.entries(explanation.pins)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `    ${key}: ${value}`),
    '  providers:',
    ...explanation.providers.map((entry) => `    ${entry.token} -> ${entry.kind} (${entry.detail})`),
    '  overrides:',
  ];
  const overrideEntries = Object.entries(explanation.overrides)
    .filter(([, keys]) => keys.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (overrideEntries.length === 0) {
    lines.push('    (none — using release defaults)');
  } else {
    for (const [section, keys] of overrideEntries) {
      lines.push(`    ${section}: ${keys.join(', ')}`);
    }
  }
  return lines.join('\n');
}

export function combineProfileFragments(
  id: string,
  fragments: readonly ApplicationProfileFragment[],
): ApplicationProfileFragment {
  return profileFragment(id, (profile) => {
    for (const fragment of fragments) {
      profile.include(fragment);
    }
  });
}

function assertDatabaseParity(
  environmentName: string,
  sharedDatabases: readonly string[],
  recipeDatabases: readonly string[] | undefined,
): void {
  if (!recipeDatabases) return;
  const expected = [...sharedDatabases].sort();
  const actual = [...new Set(recipeDatabases)].sort();
  if (
    expected.length !== actual.length
    || expected.some((id, index) => id !== actual[index])
  ) {
    throw Object.assign(
      new Error(
        `RUNTIME_PARITY_DATABASE_MISMATCH: environment "${environmentName}" declares databases [${actual.join(', ')}], `
          + `which does not match shared databases [${expected.join(', ')}]. Declare databases once in defineEnvironments(...).`,
      ),
      { code: 'RUNTIME_PARITY_DATABASE_MISMATCH' },
    );
  }
}

function assertIdentityParity(
  environmentName: string,
  sharedIdentity: RuntimeIdentityParityDeclaration | undefined,
  recipeSchema: string | undefined,
): void {
  if (recipeSchema === undefined) return;
  if (!sharedIdentity || sharedIdentity.schema !== recipeSchema) {
    throw Object.assign(
      new Error(
        `RUNTIME_PARITY_IDENTITY_MISMATCH: environment "${environmentName}" declares an identity schema that disagrees with `
          + 'the shared identity.schema in defineEnvironments(...). Declare identity.schema once for Local and EKS parity.',
      ),
      { code: 'RUNTIME_PARITY_IDENTITY_MISMATCH' },
    );
  }
}

/**
 * Orchestrates Local and AWS EKS environments for one Archimancy application from a single
 * shared declaration of `databases`, `identity`, and branded `secrets`, compiling each
 * environment down to standard `profileFragment`s and `application.profile(...)` registrations.
 */
export function defineEnvironments(
  application: RuntimeEnvironmentApplicationHandle,
  config: DefineEnvironmentsConfig,
): DefinedEnvironments {
  const appName = assertDnsLabel(application.name, 'Application name');
  const namespace = application.namespace ?? `${appName}-system`;

  if (!Array.isArray(config.databases) || config.databases.length === 0) {
    throw new TypeError('defineEnvironments(...) requires at least one declared database id in `databases`.');
  }
  const seenDatabases = new Set<string>();
  const databases = config.databases.map((dbId) => {
    const valid = assertDnsLabel(dbId, 'Database id');
    if (seenDatabases.has(valid)) {
      throw new Error(`defineEnvironments(${appName}) declares database "${valid}" more than once.`);
    }
    seenDatabases.add(valid);
    return valid;
  });

  if (config.identity !== undefined && config.identity.schema.trim().length === 0) {
    throw new TypeError(`defineEnvironments(${appName}) identity.schema must be a non-empty schema string.`);
  }

  const normalizedSecrets: NormalizedRuntimeSecretMetadata[] = [];
  for (const [name, declaration] of Object.entries(config.secrets ?? {})) {
    normalizedSecrets.push(normalizeRuntimeSecretDeclaration(name, declaration));
  }
  normalizedSecrets.sort((left, right) => left.id.localeCompare(right.id));

  const shared: RuntimeSharedApplicationContract = Object.freeze({
    application: appName,
    namespace,
    databases: Object.freeze(databases),
    ...(config.identity ? { identity: Object.freeze({ ...config.identity }) } : {}),
    secrets: Object.freeze(normalizedSecrets),
    ...(config.objects ? { objects: Object.freeze({ ...config.objects }) } : {}),
  });

  const recipeEntries: [string, RuntimeEnvironmentRecipe][] = [];
  const addRecipe = (name: string, recipe: RuntimeEnvironmentRecipe | undefined) => {
    if (!recipe) return;
    const validName = assertDnsLabel(name, 'Environment name');
    if (recipeEntries.some(([existing]) => existing === validName)) {
      throw new Error(`defineEnvironments(${appName}) defines environment "${validName}" more than once.`);
    }
    recipeEntries.push([validName, recipe]);
  };
  addRecipe('local', config.local);
  addRecipe('staging', config.staging);
  addRecipe('production', config.production);
  for (const [name, recipe] of Object.entries(config.environments ?? {})) {
    addRecipe(name, recipe);
  }
  if (recipeEntries.length === 0) {
    throw new Error(`defineEnvironments(${appName}) requires at least one environment (for example \`local\` or \`staging\`).`);
  }

  const registerProfile = (
    profileName: string,
    fragments: readonly ApplicationProfileFragment[],
  ): ApplicationAssemblyProfileDefinition =>
    application.profile(profileName, (profile) => {
      for (const fragment of fragments) {
        profile.include(fragment);
      }
    });

  const resolvedEnvironments: Record<string, ResolvedRuntimeEnvironmentBinding> = {};
  for (const [envName, recipe] of recipeEntries) {
    assertDatabaseParity(envName, shared.databases, recipe.declaredDatabases);
    assertIdentityParity(envName, shared.identity, recipe.declaredIdentitySchema);
    const bound = recipe.bind(envName, shared, registerProfile);
    resolvedEnvironments[envName] = bound;
    if (bound.variants) {
      for (const [variantKey, variantBinding] of Object.entries(bound.variants)) {
        resolvedEnvironments[variantKey] = variantBinding;
      }
    }
  }

  const frozenEnvironments = Object.freeze(resolvedEnvironments);
  const environmentNames = Object.freeze(Object.keys(frozenEnvironments).sort());

  const lookupEnvironment = (name: string): ResolvedRuntimeEnvironmentBinding => {
    const found = frozenEnvironments[name];
    if (!found) {
      throw new Error(
        `RUNTIME_ENVIRONMENT_UNKNOWN: environment "${name}" is not defined for application "${appName}". `
          + `Available environments: ${environmentNames.join(', ')}.`,
      );
    }
    return found;
  };

  return Object.freeze({
    apiVersion: 'archimancy.environments/v1alpha1' as const,
    application: appName,
    namespace,
    databases: shared.databases,
    secrets: shared.secrets,
    environments: frozenEnvironments,
    providers: Object.freeze({
      databases: shared.databases,
      environmentNames,
    }),
    database: Object.freeze({
      branch(name: string, options: DatabaseBranchOptions): DatabaseBranchPlan {
        const source = lookupEnvironment(options.from);
        return source.database.branch(name, options);
      },
    }),
    explain(environmentName: string): RuntimeEnvironmentExplanation {
      return lookupEnvironment(environmentName).explain();
    },
  });
}
