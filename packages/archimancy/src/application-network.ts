// typecast-file-boundary: egress source adapters normalize static arrays, async resolvers and model list results into NetworkEgressHostRule records.
import {
  createNetworkEgressFetch,
  generateNetworkEgressFirewallRules,
  type NetworkEgressFetch,
  type NetworkEgressFirewallPlan,
  type NetworkEgressHostRule,
} from '@archimancy/runtime/network-egress';

/**
 * Outbound network capability token with a declared egress allowlist (design 2.3, G16).
 *
 * `Network.named('internal', { egress })` declares an outbound network whose
 * permitted destinations come from an egress model (for example `ApprovedHost`)
 * or an explicit rule list. The compiler generates default-deny firewall rules
 * from the same declaration, and `network.fetch` enforces the allowlist with
 * DNS pinning and per-hop redirect checking.
 */

export type ApplicationNetworkEgressSource =
  | readonly NetworkEgressHostRule[]
  | (() => readonly NetworkEgressHostRule[] | Promise<readonly NetworkEgressHostRule[]>)
  | { readonly list: () => Promise<readonly NetworkEgressHostRule[] | readonly { readonly value: NetworkEgressHostRule }[]> }
  | object;

export interface ApplicationNetworkOptions {
  /** Model or allowlist source describing permitted `(host, port, protocols, pinnedAddresses)` entries. */
  readonly egress: ApplicationNetworkEgressSource;
  /** When true, `fetch` refuses private/loopback/link-local addresses. */
  readonly requirePublicAddresses?: boolean;
}

export interface ApplicationNetworkRuntime {
  readonly fetch: NetworkEgressFetch;
  readonly rules?: () => readonly NetworkEgressHostRule[] | Promise<readonly NetworkEgressHostRule[]>;
}

export class ApplicationNetworkUnavailableError extends Error {
  readonly code = 'NETWORK_EGRESS_UNBOUND' as const;
  constructor(readonly network: string) {
    super(`NETWORK_EGRESS_UNBOUND: network ${JSON.stringify(network)} has no bound egress runtime or resolvable allowlist.`);
    this.name = 'ApplicationNetworkUnavailableError';
  }
}

export interface ApplicationNetworkHandle {
  readonly kind: 'applicationNetwork';
  readonly name: string;
  readonly egress: ApplicationNetworkEgressSource;
  readonly requirePublicAddresses: boolean;
  /** DNS-pinned, per-hop allowlist-checked `fetch`. */
  readonly fetch: NetworkEgressFetch;
  /** Generates portable default-deny firewall rules for the given (or resolved) allowlist entries. */
  firewallRules(entries?: readonly NetworkEgressHostRule[]): Promise<NetworkEgressFirewallPlan>;
}

const boundRuntimes = new Map<string, ApplicationNetworkRuntime>();

/** Binds a runtime implementation for `Network.named(name, ...)`. Returns an unbind function. */
export function bindApplicationNetworkRuntime(name: string, runtime: ApplicationNetworkRuntime): () => void {
  const key = normalizeNetworkName(name);
  boundRuntimes.set(key, runtime);
  return () => {
    if (boundRuntimes.get(key) === runtime) boundRuntimes.delete(key);
  };
}

function normalizeNetworkName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || !/^[a-z][a-z0-9-]{0,62}$/u.test(trimmed)) {
    throw new Error(`NETWORK_NAME_INVALID: network name ${JSON.stringify(name)} must be lowercase letters, digits and dashes.`);
  }
  return trimmed;
}

async function resolveRulesFromSource(source: ApplicationNetworkEgressSource): Promise<readonly NetworkEgressHostRule[] | undefined> {
  if (Array.isArray(source)) return source as readonly NetworkEgressHostRule[];
  if (typeof source === 'function') return await (source as () => readonly NetworkEgressHostRule[] | Promise<readonly NetworkEgressHostRule[]>)();
  if (source && typeof source === 'object' && typeof Reflect.get(source, 'list') === 'function') {
    const listFn = Reflect.get(source, 'list') as () => Promise<readonly unknown[]>;
    const rows = await listFn.call(source);
    return rows.map((row) => {
      if (row && typeof row === 'object' && Reflect.has(row, 'value') && typeof Reflect.get(row, 'value') === 'object') {
        return Reflect.get(row, 'value') as NetworkEgressHostRule;
      }
      return row as NetworkEgressHostRule;
    });
  }
  return undefined;
}

export const Network = Object.freeze({
  named(name: string, options: ApplicationNetworkOptions): ApplicationNetworkHandle {
    const normalized = normalizeNetworkName(name);
    if (!options || options.egress === undefined || options.egress === null) {
      throw new Error(`NETWORK_EGRESS_REQUIRED: Network.named(${JSON.stringify(normalized)}, { egress }) requires an egress declaration.`);
    }
    const requirePublicAddresses = options.requirePublicAddresses === true;
    const directFetch: NetworkEgressFetch = async (input, init) => {
      const bound = boundRuntimes.get(normalized);
      if (bound) return bound.fetch(input, init);
      const resolved = await resolveRulesFromSource(options.egress);
      if (!resolved) throw new ApplicationNetworkUnavailableError(normalized);
      return createNetworkEgressFetch({
        allowedHosts: resolved,
        requirePublicAddresses,
      })(input, init);
    };
    return Object.freeze({
      kind: 'applicationNetwork' as const,
      name: normalized,
      egress: options.egress,
      requirePublicAddresses,
      fetch: directFetch,
      async firewallRules(entries?: readonly NetworkEgressHostRule[]) {
        if (entries) return generateNetworkEgressFirewallRules(entries);
        const bound = boundRuntimes.get(normalized);
        if (bound?.rules) return generateNetworkEgressFirewallRules(await bound.rules());
        const resolved = await resolveRulesFromSource(options.egress);
        if (!resolved) throw new ApplicationNetworkUnavailableError(normalized);
        return generateNetworkEgressFirewallRules(resolved);
      },
    });
  },
});
