import { isNativeError, isProxy } from 'node:util/types';

// Closed negative diagnostics only. These strings grant no execution,
// eligibility, file read, lifecycle completion or authority. Keep raw messages,
// paths, stacks and causes out of the existing startup IPC channel.
export const compilerCheckpointTimeoutSteps = Object.freeze([
  'layout', 'static-bundle', 'runtime-assets', 'module-assets', 'literal-asset-bundle', 'seal', 'reproof',
] as const);
export type CompilerCheckpointTimeoutStep = typeof compilerCheckpointTimeoutSteps[number];

const families = [
  { prefix: 'COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE', phase: 'checkpoint', checks: ['capacity', 'timeout', 'bundle', 'external', 'member', 'link', 'ownership', 'changed', 'asset', 'asset-toolchain', 'asset-url-literal', 'asset-url-literal-empty', 'asset-url-literal-file', 'asset-url-literal-rooted', 'asset-url-literal-other-scheme', 'asset-url-literal-relative-form', 'asset-url-literal-relative-query', 'asset-url-literal-relative-fragment', 'asset-url-literal-relative-encoding', 'asset-url-literal-relative-control', 'asset-url-literal-relative-whitespace', 'asset-url-literal-relative-backslash', 'asset-url-literal-relative-directory', 'asset-input'] },
  { prefix: 'COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE', phase: 'installed-bootstrap', checks: ['hook-install', 'api-import', 'entry-import', 'entry-validate', 'guard-before', 'seal-before', 'checkpoint-call', 'guard-after', 'seal-after', 'seal', 'busy', 'member', 'cache', 'format', 'source', 'program', 'version', 'install-incomplete', 'retirement-incomplete'] },
  { prefix: 'COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE', phase: 'owned-toolchain', checks: ['input', 'publication', 'package', 'toolchain', 'source', 'changed', 'storage', 'closed', 'busy', 'timeout', 'close-incomplete', 'capacity'] },
  { prefix: 'COMPILER_INSTALLATION_LAYOUT_UNAVAILABLE', phase: 'installation-layout', checks: ['root', 'capacity', 'timeout', 'link', 'ownership', 'changed', 'package', 'dependency', 'workspace-files', 'application-overlap'] },
  { prefix: 'COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE', phase: 'module-witness', checks: ['input', 'busy', 'install-incomplete', 'retirement-incomplete', 'unqualified-unit'] },
  { prefix: 'LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED', phase: 'runtime-footprint', checks: ['baseline-replaced', 'busy', 'closed', 'cold-baseline', 'currentness', 'load-bytes', 'unsupported', 'root'] },
  { prefix: 'COMPILER_OWNED_API_UNAVAILABLE', phase: 'owned-api', checks: ['busy', 'input', 'member', 'source', 'api', 'version', 'cache', 'closed', 'currentness', 'retirement', 'unsupported'] },
] as const;
for (const row of families) { Object.freeze(row.checks); Object.freeze(row); }
Object.freeze(families);
export const compilerBootstrapFailurePhases = Object.freeze([
  ...families.flatMap(row => row.checks.map(check => `${row.phase}-${check}` as const)),
  ...compilerCheckpointTimeoutSteps.map(step => `checkpoint-timeout-${step}` as const),
]);
const slot = 'compilerBootstrapFailurePhase';
function data(error: unknown, key: string): unknown {
  if (isProxy(error) || !isNativeError(error)) return;
  const field = Object.getOwnPropertyDescriptor(error, key);
  return field && Object.hasOwn(field, 'value') ? field.value : undefined;
}
/** First carried inner label wins; otherwise recognize one exact fixed own
 * NativeError message. No coercion, accessors, proxy hooks or cause traversal.
 * A matching authored label is still only negative diagnostic DATA. */
export function readCompilerBootstrapFailurePhase(cause: unknown): typeof compilerBootstrapFailurePhases[number] | undefined {
  const carried = data(cause, slot);
  const prior = compilerBootstrapFailurePhases.find(phase => phase === carried);
  if (prior) return prior;
  const message = data(cause, 'message');
  if (typeof message !== 'string' || message.length > 160) return;
  for (const family of families) for (const check of family.checks) {
    if (message === `${family.prefix} check=${check}`) return `${family.phase}-${check}`;
  }
  return;
}
/** Preserve a closed inner label on this wrapper without copying the original
 * Error/cause/text. Failure to annotate cannot replace the fatal outcome. */
export function retainCompilerBootstrapFailurePhase<T extends Error>(error: T, cause: unknown): T {
  const phase = readCompilerBootstrapFailurePhase(cause);
  if (phase && !isProxy(error) && isNativeError(error)) {
    try { if (!Object.hasOwn(error, slot)) Object.defineProperty(error, slot, { value: phase, enumerable: false, configurable: false, writable: false }); }
    catch { /* Passive diagnostics only. */ }
  }
  return error;
}
