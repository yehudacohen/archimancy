import type { LocalNativeOperationState } from './local-native-operation-authority.js';

/** A privileged request to the already-open controller, never a PID/signal grant. */
export interface ApiLocalNativeHostRestartRequest {
  readonly nodeId: string;
  readonly expectedReadyRevision: number;
}

export function captureLocalNativeHostRestartRequest(value: ApiLocalNativeHostRestartRequest): ApiLocalNativeHostRestartRequest {
  const refuse = () => new Error('LOCAL_APPLICATION_HOST_RESTART_REQUEST_INVALID');
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw refuse();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes('nodeId') || !keys.includes('expectedReadyRevision')) throw refuse();
  const node = Object.getOwnPropertyDescriptor(value, 'nodeId');
  const revision = Object.getOwnPropertyDescriptor(value, 'expectedReadyRevision');
  if (!node?.enumerable || !('value' in node) || typeof node.value !== 'string' || !node.value || node.value.length > 1024
    || !revision?.enumerable || !('value' in revision) || !Number.isSafeInteger(revision.value) || revision.value < 1) throw refuse();
  return Object.freeze({ nodeId: node.value, expectedReadyRevision: revision.value });
}

/** Must run inside the same update/recovery queue against a current live claim. */
export function assertLocalNativeHostRestartReady(request: ApiLocalNativeHostRestartRequest, state: Pick<LocalNativeOperationState, 'revision' | 'applicationExecution'> | undefined): void {
  if (!state || state.revision !== request.expectedReadyRevision || state.applicationExecution?.state !== 'ready'
    || state.applicationExecution.processes.filter(value => value.nodeId === request.nodeId).length !== 1)
    throw new Error('LOCAL_APPLICATION_HOST_RESTART_READY_CHANGED');
}
