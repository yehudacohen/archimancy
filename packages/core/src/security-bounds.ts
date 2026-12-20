import type { ConcurrencyConfig, OperatorManifest } from './types.js';

export interface BoundedResponseTextOptions {
  readonly cancelReason?: string;
  readonly createTooLargeError?: (bytes: number, source: 'declared' | 'stream') => Error;
}

/**
 * Validates and canonicalizes an HTTPS URI (allowing loopback HTTP only)
 * without embedded credentials or fragments.
 */
export function canonicalHttpsUri(value: string, fieldLabel: string): string {
  const url = new URL(value);
  if (
    url.hash
    || url.username
    || url.password
    || (url.protocol !== 'https:'
      && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  ) {
    throw new Error(
      `${fieldLabel} must be an HTTPS URI without credentials or fragment outside loopback.`,
    );
  }
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname === '/') url.pathname = '';
  return url.toString().replace(/\/$/u, '');
}

/**
 * Reads an HTTP `Response` body as UTF-8 text while enforcing a strict byte
 * ceiling against both the declared `content-length` header and streamed chunks.
 */
export async function readBoundedResponseText(
  response: Response,
  maximumBytes: number,
  options: BoundedResponseTextOptions = {},
): Promise<string> {
  const makeError = options.createTooLargeError
    ?? ((bytes: number, source: 'declared' | 'stream') =>
      new Error(
        source === 'declared'
          ? `HTTP response declared ${bytes} bytes, exceeding the ${maximumBytes}-byte limit.`
          : `HTTP response exceeded the ${maximumBytes}-byte limit (${bytes} bytes).`,
      ));
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maximumBytes) {
    throw makeError(declared, 'declared');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maximumBytes) {
        // Never await a hostile/stalled stream cancel before classifying overflow.
        void Promise.resolve(reader.cancel(options.cancelReason)).catch(() => undefined);
        throw makeError(bytes, 'stream');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/**
 * Validates operator host runtime concurrency bounds, returning an actionable
 * error message when an unsupported concurrency control is requested.
 */
export function unsupportedOperatorRuntimeConcurrency(
  concurrency: ConcurrencyConfig | undefined,
): string | undefined {
  if (!concurrency) {
    return undefined;
  }
  if (concurrency.workerCount !== 1) {
    return 'runtime.concurrency.workerCount greater than 1 is not supported until the operator host implements explicit worker concurrency semantics.';
  }
  if (concurrency.maxInFlightPerResource !== 1) {
    return 'runtime.concurrency.maxInFlightPerResource greater than 1 is not supported until the operator host implements per-resource concurrency control.';
  }
  if (concurrency.maxQueueDepth !== undefined) {
    return 'runtime.concurrency.maxQueueDepth is not supported until the operator host exposes trustworthy kube-runtime queue depth controls.';
  }
  return undefined;
}

/**
 * Emits the canonical security, portability, RBAC, and supply-chain audit
 * annotations shared by both Kubernetes YAML and TypeKro operator emitters.
 */
export function operatorAuditAnnotations(
  manifest: OperatorManifest,
): Readonly<Record<string, string>> {
  const portability = manifest.spec.security.portability;
  const storageVersions = manifest.spec.ownedCrds.map(
    (crd) => `${crd.apiVersion}/${crd.kind}=${crd.storageVersion}`,
  );
  const conversionStrategies = manifest.spec.ownedCrds.map(
    (crd) => `${crd.apiVersion}/${crd.kind}=${crd.conversionStrategy}`,
  );
  return {
    'archimancy.com/build-identity-digest': manifest.spec.bundle.buildIdentityDigest,
    'archimancy.com/source-digest': manifest.spec.bundle.sourceDigest,
    'archimancy.com/compiler-version': manifest.spec.bundle.compilerVersion,
    'archimancy.com/handler-abi': manifest.spec.handlerAbi,
    'archimancy.com/requires-runtime': manifest.spec.requiresRuntime,
    'archimancy.com/handler-timeout-seconds': String(manifest.spec.runtime?.handlerTimeoutSeconds ?? 30),
    'archimancy.com/crd-storage-versions': storageVersions.join(','),
    'archimancy.com/crd-conversion-strategies': conversionStrategies.join(','),
    'archimancy.com/crd-multi-version': manifest.spec.ownedCrds.some((crd) => crd.versioning.multiVersion !== 'singleVersion') ? 'unsupported' : 'singleVersion',
    'archimancy.com/crd-storage-migration': manifest.spec.ownedCrds.some((crd) => crd.versioning.storageMigration !== 'notRequired') ? 'unsupported' : 'notRequired',
    'archimancy.com/rollback-safety': manifest.spec.ownedCrds.every((crd) => crd.versioning.rollbackSafety === 'schemaCompatibleOnly') ? 'schemaCompatibleOnly' : 'unknown',
    'archimancy.com/uninstall-controller-domain-data': manifest.spec.lifecycle.uninstallController.domainDataPolicy.destructive ? 'destructive' : 'preserve',
    'archimancy.com/delete-domain-data-confirmation': manifest.spec.lifecycle.deleteDomainData.requiresExplicitConfirmation ? 'required' : 'notRequired',
    'archimancy.com/supply-chain-signing': manifest.spec.bundle.supplyChain.posture?.signing ?? 'unknown',
    'archimancy.com/supply-chain-sbom': manifest.spec.bundle.supplyChain.posture?.sbom ?? 'unknown',
    'archimancy.com/supply-chain-provenance': manifest.spec.bundle.supplyChain.posture?.provenance ?? 'unknown',
    'archimancy.com/admission-verification': manifest.spec.bundle.supplyChain.posture?.admission ?? 'unknown',
    'archimancy.com/security-enforcement': portability.enforcement,
    'archimancy.com/rbac-mode': manifest.spec.security.rbac.mode,
    'archimancy.com/rbac-least-privilege-reviewed': String(manifest.spec.security.rbac.leastPrivilegeReviewed),
    'archimancy.com/rbac-rule-count': String(manifest.spec.security.rbac.rules.length),
    'archimancy.com/host-imports': manifest.spec.adapterRequirements?.hostImports?.join(',') ?? '',
    'archimancy.com/capabilities': Object.keys(manifest.spec.capabilities ?? {}).join(','),
    'archimancy.com/capability-kinds': [...new Set(Object.values(manifest.spec.capabilities ?? {}).map((descriptor) => descriptor.kind))].join(','),
    'archimancy.com/capability-protocols': [...new Set(manifest.spec.security.capabilities.map((capability) => capability.execution.protocol))].join(','),
    'archimancy.com/capability-live-execution': manifest.spec.security.capabilities.some((capability) => capability.execution.liveExecution !== 'disabled') ? 'enabled' : 'disabled',
    'archimancy.com/capability-redaction': manifest.spec.security.capabilities.length > 0 ? 'payloads-redacted' : 'none',
    'archimancy.com/capability-idempotency': manifest.spec.security.capabilities.some((capability) => capability.execution.idempotency.requiredForMutations) ? 'requiredForMutations' : 'none',
    'archimancy.com/ambient-environment': portability.environmentAccess,
    'archimancy.com/ambient-filesystem': portability.filesystemAccess,
    'archimancy.com/ambient-network': portability.networkAccess,
    'archimancy.com/embedded-secret-material': portability.embeddedSecretMaterial,
    'archimancy.com/local-credential-paths': portability.localCredentialPaths,
    'archimancy.com/unsupported-native-modules': portability.unsupportedNativeModules,
  };
}
