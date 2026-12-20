import { createHash } from 'node:crypto';

export interface KubernetesNameOptions {
  readonly splitCamelCase?: boolean;
  readonly allowDots?: boolean;
  readonly collapseHyphens?: boolean;
  readonly maxLength?: number | null;
  readonly trimTrailingHyphens?: boolean;
  readonly hashLength?: number;
  readonly fallback?: string;
  readonly emptyMessage?: (value: string) => string;
}

/**
 * Normalize a graph or workload identifier to a Kubernetes resource name.
 * Preserves the exact DNS-label / DNS-subdomain and truncation policy requested
 * by each compiler emitter while keeping normalization in one audited place.
 */
export function kubernetesName(value: string, options: KubernetesNameOptions = {}): string {
  const {
    splitCamelCase = false,
    allowDots = false,
    collapseHyphens = false,
    maxLength = 63,
    trimTrailingHyphens = true,
    hashLength,
    fallback,
    emptyMessage,
  } = options;
  let normalized = splitCamelCase ? value.replace(/([a-z0-9])([A-Z])/gu, '$1-$2') : value;
  normalized = normalized.toLowerCase();
  normalized = normalized.replace(allowDots ? /[^a-z0-9.-]+/gu : /[^a-z0-9-]+/gu, '-');
  if (collapseHyphens) normalized = normalized.replace(/-{2,}/gu, '-');
  normalized = normalized.replace(/^-+|-+$/gu, '');
  if (!normalized) {
    if (fallback !== undefined) return fallback;
    throw new Error(emptyMessage ? emptyMessage(value) : `Kubernetes resource name ${JSON.stringify(value)} is invalid.`);
  }
  if (maxLength === null || normalized.length <= maxLength) return normalized;
  if (hashLength !== undefined) {
    const hash = createHash('sha256').update(value).digest('hex').slice(0, hashLength);
    const prefixLength = Math.max(1, maxLength - hashLength - 1);
    return `${normalized.slice(0, prefixLength).replace(/-+$/gu, '')}-${hash}`;
  }
  const truncated = normalized.slice(0, maxLength);
  return trimTrailingHyphens ? truncated.replace(/-+$/gu, '') : truncated;
}

/** DNS-label resource name (camelCase split, no dots, hash-truncated above 63 chars). */
export function kubernetesDnsLabelName(
  value: string,
  options: {
    readonly fallback?: string;
    readonly emptyMessage?: (value: string) => string;
    readonly hashLength?: number;
  } = {},
): string {
  return kubernetesName(value, {
    splitCamelCase: true,
    allowDots: false,
    collapseHyphens: true,
    maxLength: 63,
    hashLength: options.hashLength ?? 10,
    ...(options.fallback !== undefined ? { fallback: options.fallback } : {}),
    ...(options.emptyMessage ? { emptyMessage: options.emptyMessage } : {}),
  });
}

/** DNS-subdomain resource name (camelCase split, dots allowed). */
export function kubernetesSubdomainName(
  value: string,
  options: {
    readonly fallback?: string;
    readonly maxLength?: number | null;
    readonly trimTrailingHyphens?: boolean;
  } = {},
): string {
  return kubernetesName(value, {
    splitCamelCase: true,
    allowDots: true,
    maxLength: options.maxLength === undefined ? 63 : options.maxLength,
    trimTrailingHyphens: options.trimTrailingHyphens ?? false,
    fallback: options.fallback ?? 'app',
  });
}
