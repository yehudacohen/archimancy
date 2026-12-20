// typecast-file-boundary: Closed compiler-authored credential names are preserved as literals while lowering validated execution requirements.
import type {
  ApplicationFrameworkCredentialDependency,
  ApplicationFrameworkCredentialKind,
} from '@archimancy/deployment-contract';
import { applicationFrameworkCredentialEnvironmentIsValid, applicationRuntimeSecretRequestKeyOf } from '@archimancy/deployment-contract';

const FRAMEWORK_CREDENTIAL_ENVIRONMENTS = {
  ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET: 'agent-query-context',
  ARCHIMANCY_CONTEXT_SECRET: 'context',
  ARCHIMANCY_CURSOR_SECRET: 'cursor',
  ARCHIMANCY_HTTP_CONTEXT_SECRET: 'http-context',
  ARCHIMANCY_INTERNAL_OPERATION_SECRET: 'internal-operation',
  ARCHIMANCY_LOCAL_RESOURCE_TOKEN: 'local-resource',
  ARCHIMANCY_TASK_OPERATION_CONTEXT_SECRET: 'task-operation-context',
  ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET: 'task-query-context',
} as const satisfies Readonly<Record<string, ApplicationFrameworkCredentialKind>>;

/**
 * Captures the exact framework credential names referenced by one generated
 * executable. This runs on compiler-owned output, not arbitrary application
 * source, and produces the portable authority contract consumed by every
 * deployment target.
 *
 * `additional` covers compiler-supported renamed credentials such as a
 * lakehouse cursor key. Callers must still assign one of the closed semantic
 * kinds; arbitrary ambient environment access cannot enter this contract.
 */
export function applicationFrameworkCredentialDependencies(
  generatedSource: string,
  additional: Readonly<Record<string, ApplicationFrameworkCredentialKind>> = {},
): readonly ApplicationFrameworkCredentialDependency[] {
  // esbuild may honor its lineLimit by inserting JavaScript line
  // continuations inside long string literals. Credential names are still
  // identical at runtime, but a raw substring scan would miss, for example,
  // `ARCHIMANCY_CONTEXT_SECR\\\nET` and omit the Secret projection from the
  // workload. Collapse only JavaScript line continuations before inspecting
  // the compiler-owned bundle; ordinary whitespace and authored strings are
  // otherwise left untouched.
  const inspectableSource = generatedSource.replace(/\\\r?\n/gu, '');
  // Per-secret request keys are named after their runtime secret, so the
  // generated reader of each one is the record of which secret it needs.
  const runtimeSecretKeys = Object.fromEntries([...inspectableSource.matchAll(/ARCHIMANCY_RUNTIME_SECRET_[A-Z0-9_]+_(?:WRITER|CUSTODIAN)_KEY/gu)]
    .flatMap(([name]) => {
      const key = applicationRuntimeSecretRequestKeyOf(name);
      return key ? [[name, key.kind]] : [];
    }));
  const candidates: Readonly<Record<string, ApplicationFrameworkCredentialKind>> = {
    ...FRAMEWORK_CREDENTIAL_ENVIRONMENTS,
    ...runtimeSecretKeys,
    ...additional,
  };
  const dependencies = Object.entries(candidates)
    .filter(([environmentName]) => inspectableSource.includes(environmentName))
    .map(([environmentName, kind]) => ({ kind, environmentName }))
    .sort((left, right) => left.environmentName.localeCompare(right.environmentName));
  for (const dependency of dependencies) {
    if (!applicationFrameworkCredentialEnvironmentIsValid(dependency)) {
      throw new Error(`Generated framework credential ${dependency.kind} uses unsafe environment name ${JSON.stringify(dependency.environmentName)}.`);
    }
  }
  return dependencies;
}
// typecast-file-boundary: Closed compiler-authored credential names are preserved as literals while lowering validated execution requirements.
