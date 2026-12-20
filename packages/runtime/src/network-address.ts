import { lookup } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';

/** True for a globally routable unicast address; false for private, loopback, link-local, shared, documentation, multicast and reserved ranges. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    const [a = 0, b = 0] = parts;
    return !(
      a === 0
      || a === 10
      || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 0)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0 && parts[2] === 2)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && parts[2] === 100)
      || (a === 203 && b === 0 && parts[2] === 113)
      || a >= 224
    );
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:')) return isPublicAddress(normalized.slice(7));
    return !(
      normalized === '::'
      || normalized === '::1'
      || normalized.startsWith('fc')
      || normalized.startsWith('fd')
      || /^fe[89ab]/u.test(normalized)
      || normalized.startsWith('ff')
      || normalized.startsWith('2001:db8:')
    );
  }
  return false;
}

export interface ResolvedPublicAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** `unresolved`: no address; `non-public`: the answer included a non-public address (named). */
export class PublicAddressError extends Error {
  constructor(readonly code: 'unresolved' | 'non-public', readonly subject: string) {
    super(code === 'unresolved' ? `Could not resolve ${subject}.` : `Rejected non-public address ${subject}.`);
    this.name = 'PublicAddressError';
  }
}

export type PublicAddressLookup = (hostname: string) => Promise<readonly ResolvedPublicAddress[]>;

const systemLookup: PublicAddressLookup = async hostname =>
  (await lookup(hostname, { all: true, verbatim: true })).map(({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }));

/**
 * Resolves a hostname (or accepts a literal address) and refuses the whole answer
 * when any address is not public, so a connection can be pinned to a checked address.
 */
export async function resolvePublicAddresses(hostname: string, resolve: PublicAddressLookup = systemLookup): Promise<readonly ResolvedPublicAddress[]> {
  const normalized = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const literal = isIP(normalized);
  const candidates: readonly ResolvedPublicAddress[] = literal ? [{ address: normalized, family: literal === 6 ? 6 : 4 }] : await resolve(normalized);
  if (candidates.length === 0) throw new PublicAddressError('unresolved', normalized);
  for (const candidate of candidates) {
    if (!isPublicAddress(candidate.address)) throw new PublicAddressError('non-public', candidate.address);
  }
  return candidates;
}

/**
 * The `lookup` option of a Node HTTP request that connects only to an already
 * checked address. Node and Bun call it with `{ all: true }` when they race
 * address families, and then expect a list, so both callback shapes are answered.
 */
export function pinnedAddressLookup(endpoint: ResolvedPublicAddress): LookupFunction {
  const pinned = { address: endpoint.address, family: endpoint.family };
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [pinned]);
    else callback(null, pinned.address, pinned.family);
  };
}
