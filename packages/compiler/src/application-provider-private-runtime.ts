interface ManagedPrivateProviderBinding {
  readonly identifier: string;
  readonly privateRuntime?: true;
  readonly projection?: 'binding' | 'implementation' | 'token';
  readonly operation?: { readonly member: string };
}

/**
 * Validates server-private bindings captured by a typed HTTP route before its
 * callback is emitted. A private constructor is selected once per workload,
 * so a public runtime operation must never silently reuse its alias.
 */
export function assertHttpPrivateProviderBindings(
  routeId: string,
  bindings: readonly ManagedPrivateProviderBinding[],
): void {
  const privacyByIdentifier = new Map<string, boolean>();
  for (const binding of bindings) {
    const previous = privacyByIdentifier.get(binding.identifier);
    if (previous !== undefined && previous !== Boolean(binding.privateRuntime)) {
      throw new Error(
        `Typed HTTP route ${routeId} captures ${binding.identifier} as both a public operation and a provider-private runtime. Split the aliases before compilation.`,
      );
    }
    privacyByIdentifier.set(binding.identifier, Boolean(binding.privateRuntime));
    if (
      binding.privateRuntime
      && !binding.operation
      && binding.projection !== 'implementation'
      && binding.projection !== 'binding'
    ) {
      throw new Error(
        `Typed HTTP route ${routeId} private provider ${binding.identifier} must capture its implementation or binding.`,
      );
    }
  }
}

/** Avoid a duplicate ESM readFile import when workflow and HTTP coexist. */
export function httpPrivateProviderNeedsReadFileImport(
  hasPrivateProvider: boolean,
  hasNonLocalWorkflowGateway: boolean,
): boolean {
  return hasPrivateProvider && !hasNonLocalWorkflowGateway;
}

/**
 * Fetch gateway actors and schedules are public/browser-facing callbacks.
 * They have no selected-workload Secret projection, so reject a private
 * constructor explicitly instead of treating it as a missing public operation.
 */
export function assertFetchGatewayDoesNotCapturePrivateProvider(
  label: string,
  binding: ManagedPrivateProviderBinding,
): void {
  if (!binding.privateRuntime) return;
  throw new Error(
    `${label} provider binding ${binding.identifier} requires selected server-private execution; Fetch gateway actors, schedules, and query callbacks cannot project provider Secrets or databases. Use a typed HTTP/native route or workflow worker.`,
  );
}
