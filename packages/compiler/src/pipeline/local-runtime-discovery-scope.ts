/** Fixed-child discovery scope. No caller-selected root/string capability.
 * Install only after original IPC decode/nonce binding and reader reproof.
 * Original issuer joins all child/user work before retiring this reader. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { types } from 'node:util';
import { withDiscoveryTemporaryRoot } from './entrypoint-discovery-cleanup.js';
import {
  type RuntimeDiscoveryRootReader, currentRuntimeDiscoveryRootReader,
  runtimeDiscoveryRootReaderInventoryPolicy,
} from './local-runtime-discovery-root.js';
import { createRuntimeDiscoveryOutputWriter } from './local-runtime-discovery-output.js';
import { isIssuedLocalRuntimeCompilerFailureDelivery } from './local-runtime-compiler-failure-reply.js';

type Writer = ReturnType<typeof createRuntimeDiscoveryOutputWriter>;
interface Scope { readonly reader: RuntimeDiscoveryRootReader; readonly writer: Writer; open: boolean; }
const scopes = new AsyncLocalStorage<Scope>();
const invalid = () => new Error('LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED');
export async function withOriginalRuntimeDiscoveryReader<T>(
  reader: RuntimeDiscoveryRootReader, use: () => Promise<T>): Promise<T> {
  if (typeof use !== 'function' || types.isProxy(use)) throw invalid();
  const directory = await currentRuntimeDiscoveryRootReader(reader);
  const policy = await runtimeDiscoveryRootReaderInventoryPolicy(reader);
  const writer = createRuntimeDiscoveryOutputWriter(reader, policy);
  const scope: Scope = { reader, writer, open: true };
  let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cause: unknown };
  try {
    const value = await scopes.run(scope, () => withDiscoveryTemporaryRoot(directory, async () => {
      if (await currentRuntimeDiscoveryRootReader(reader) !== directory) throw invalid();
      const result = await use();
      if (await currentRuntimeDiscoveryRootReader(reader) !== directory) throw invalid();
      return result;
    }));
    outcome = { ok: true, value };
  } catch (cause) { outcome = { ok: false, cause }; }
  // Settle cleanup before returning OR rethrowing. No throw/return in finally
  // can replace a successful/failed callback outcome implicitly.
  scope.open = false;
  await writer.close();
  if (!outcome.ok) throw outcome.cause;
  if (writer.observation().failed
    && !isIssuedLocalRuntimeCompilerFailureDelivery(outcome.value)) throw invalid();
  // Only the actual one-use closed failure sender may pass a joined failed
  // writer. It still grants no positive result, Ready or retry permission.
  return outcome.value;
}
export async function currentOriginalRuntimeDiscoveryDirectory(): Promise<string | undefined> {
  const scope = scopes.getStore();
  if (scope === undefined) return undefined;
  if (!scope.open) throw invalid();
  return currentRuntimeDiscoveryRootReader(scope.reader);
}
export async function currentOriginalRuntimeDiscoveryWriter(): Promise<Writer | undefined> {
  const scope = scopes.getStore();
  if (scope === undefined) return undefined;
  if (!scope.open) throw invalid();
  await currentRuntimeDiscoveryRootReader(scope.reader);
  if (!scope.open) throw invalid();
  return scope.writer;
}
