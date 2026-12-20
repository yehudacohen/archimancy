import { withApplicationManagedEffects } from './application-managed-effects.js';
import type {
  ApplicationManagedEffects,
} from './application-managed-effects-api.js';
import type { ApplicationModelCommandParticipantClient } from './application-models.js';
import type { ApplicationNativeModelEditContext } from './native-model-execution.js';
import {
  withApplicationNativeModelClients,
  withApplicationNativeModelEditContext,
} from './native-model-execution.js';

/**
 * Testing-only composition boundary for an application-authored native-model
 * operation. `@archimancy/testing` owns the public harness; production runtimes
 * continue to install these authorities from their durable transaction kernel.
 */
export function withApplicationNativeModelTestingRuntime<TResult>(
  options: {
    readonly clients: Readonly<
      Record<string, ApplicationModelCommandParticipantClient>
    >;
    readonly context: ApplicationNativeModelEditContext;
    readonly effects: ApplicationManagedEffects;
  },
  operation: () => TResult,
): TResult {
  return withApplicationNativeModelClients(options.clients, () =>
    withApplicationNativeModelEditContext(options.context, () =>
      withApplicationManagedEffects(options.effects, operation),
    ),
  );
}

export { applicationModelOperationDeclaration } from './native-models.js';
export {
  type ApplicationModelOperationCheckpoint,
  registerApplicationModelOperationCheckpoint,
  runApplicationModelOperation,
} from './application-model-operation-runtime.js';
