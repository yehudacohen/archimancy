import { localDevWarmRequestProof } from '@archimancy/compiler/local-query-qualification';
import { withLocalDevWarmRequest } from '@archimancy/compiler/local-query-qualification';

/** @internal Runs one Local development warm edit request (see the compiler's
 * warm request rule): each proof runs before its work and again after it. */
export const withLocalDevQuerySelectionRequest = withLocalDevWarmRequest;

/** @internal A selection guard: the full proof outside a request; inside one,
 * the full proof on first use, then the cheap checks, then the final proof. */
export function localDevQuerySelectionGuard(full: () => Promise<void>, cheap: () => void): () => Promise<void> {
  const guard = (): Promise<void> => localDevWarmRequestProof(guard, full, cheap);
  return guard;
}
