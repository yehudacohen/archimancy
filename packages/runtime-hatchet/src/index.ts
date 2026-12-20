// typecast-file-boundary: schema-validated application workflow values are converted to Hatchet's JSON transport types only at this provider adapter.
import { readFileSync } from 'node:fs';
import type { ApplicationHatchetWorkflowEngineProvider } from '@archimancy/archimancy';
import type {
  ApplicationWorkflowInvocationMetadata,
  ApplicationWorkflowProviderRun,
  ApplicationWorkflowResultOptions,
  ApplicationWorkflowRuntime,
} from '@archimancy/archimancy/workflow-runtime';
import { HatchetClient, type JsonObject } from '@hatchet-dev/typescript-sdk/v1/index.js';
import { inheritLocalDevHatchetDispatchBarrier, type LocalDevHatchetDispatchTrack, registerLocalDevHatchetRuntime, withLocalDevHatchetDispatch } from './local-dev-dispatch-barrier.js';
import { applicationMetadata, hatchetRunOptions } from './workflow-runtime-hatchet-metadata.js';
import { observeHatchetWorkflowRun, waitForHatchetResult } from './workflow-runtime-hatchet-observation.js';
import { boundedHatchetOperation, defaultHatchetOperationTimeoutMs } from './workflow-runtime-hatchet-operation.js';
import { reconcileHatchetWorkflowScheduleInAdmittedDispatch } from './workflow-runtime-hatchet-schedule.js';
import { encodeHatchetWorkflowTransportInput } from './workflow-runtime-hatchet-transport.js';


export type {
  HatchetApplicationScheduleClient,
  HatchetApplicationScheduleDeliveryInput,
  HatchetApplicationScheduleRuntime,
  HatchetApplicationScheduleRuntimeOptions,
} from './application-schedule.js';
export {
  createHatchetApplicationScheduleRuntime,
  createHatchetApplicationScheduleRuntimeFromClient,
  HatchetScheduleTimezoneCompatibilityError,
} from './application-schedule.js';
export {
  type CompactHatchetWorkflowAdmissionPageOptions,
  type CompactHatchetWorkflowAdmissionPageResult,
  compactHatchetWorkflowAdmissionPage,
  type HatchetWorkflowAdmissionDeleteResult,
  type HatchetWorkflowAdmissionLeaseRecord,
  type HatchetWorkflowAdmissionPage,
  type HatchetWorkflowAdmissionRunState,
} from './workflow-gateway-admission.js';
export {
  durableErrorFromMessage,
  observeHatchetWorkflowRun,
  waitForHatchetResult,
} from './workflow-runtime-hatchet-observation.js';
export { reconcileHatchetWorkflowSchedule } from './workflow-runtime-hatchet-schedule.js';
export {
  decodeHatchetWorkflowTransportInput,
  encodeHatchetWorkflowTransportInput,
} from './workflow-runtime-hatchet-transport.js';

export function createHatchetWorkflowRuntime(provider: ApplicationHatchetWorkflowEngineProvider): ApplicationWorkflowRuntime {
  return createHatchetWorkflowRuntimeFromClientFactory(() => hatchetClient(provider));
}

/** Provider-adapter test seam; production callers select Hatchet through WorkflowEngine bindings. */
export function createHatchetWorkflowRuntimeFromClientFactory(client: () => HatchetClient): ApplicationWorkflowRuntime {
  return runtimeFromClientSelection(client, client, true);
}

function hatchetClient(provider: ApplicationHatchetWorkflowEngineProvider): HatchetClient {
  // @environment runtime ARCHIMANCY_WORKFLOW_TOKEN_FILE: the deploy target's Hatchet connection.
  const tokenFile = process.env.ARCHIMANCY_WORKFLOW_TOKEN_FILE;
  // @environment runtime HATCHET_CLIENT_TOKEN: the deploy target's Hatchet connection.
  const token = tokenFile ? readFileSync(tokenFile, 'utf8').trim() : process.env.HATCHET_CLIENT_TOKEN;
  // @environment runtime HATCHET_CLIENT_HOST_PORT: the deploy target's Hatchet connection.
  const hostPort = provider.hostPort ?? process.env.HATCHET_CLIENT_HOST_PORT;
  // @environment runtime HATCHET_CLIENT_API_URL: the deploy target's Hatchet connection.
  const apiUrl = provider.apiUrl ?? process.env.HATCHET_CLIENT_API_URL;
  // @environment runtime HATCHET_CLIENT_TLS_STRATEGY: the deploy target's Hatchet connection.
  const tlsEnabled = provider.tls ?? (process.env.HATCHET_CLIENT_TLS_STRATEGY === 'tls');
  // typecast: Hatchet's JsonObject boundary accepts schema-validated application inputs; the literal TLS strategy retains its SDK discriminant.
  return HatchetClient.init({
    ...(token ? { token } : {}),
    ...(hostPort ? { host_port: hostPort } : {}),
    ...(apiUrl ? { api_url: apiUrl } : {}),
    ...(!tlsEnabled ? { tls_config: { tls_strategy: 'none' as const } } : {}), // typecast: retain Hatchet's literal TLS strategy discriminant.
  });
}

/** Provider-adapter test seam; application code selects Hatchet through WorkflowEngine bindings. */
export function createHatchetWorkflowRuntimeFromClient(client: HatchetClient): ApplicationWorkflowRuntime {
  return runtimeFromClientSelection(() => client, client);
}

/** Admit before a bound factory can read credentials/create an SDK client.
 * Only dispatch is joined: a workflow result wait is still outside the barrier.
 * Without a bound factory the same selected client operations run directly. */
function runtimeFromClientSelection(resolveClient: () => HatchetClient, identity: object, factory = false): ApplicationWorkflowRuntime {
  const dispatch = <T>(use: (client: HatchetClient, track: LocalDevHatchetDispatchTrack) => Promise<T>): Promise<T> =>
    withLocalDevHatchetDispatch(identity, track => {
      const client = resolveClient();
      if (factory) inheritLocalDevHatchetDispatchBarrier(identity, client);
      return use(client, track);
    });
  const runtime: ApplicationWorkflowRuntime = {
    async run<TInput extends object, TOutput extends object>(contract: string, input: TInput, metadata?: ApplicationWorkflowInvocationMetadata, result?: ApplicationWorkflowResultOptions) {
      const selected = await dispatch(async (client, track) => ({ client, id: await dispatchHatchetWorkflowRun(client, contract, input, metadata, track) }));
      return waitForHatchetResult<TOutput>(selected.client, selected.id, result);
    },
    async start<TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>>(contract: string, input: TInput, metadata?: ApplicationWorkflowInvocationMetadata) {
      return dispatch(async (client, track) => {
        const id = await dispatchHatchetWorkflowRun(client, contract, input, metadata, track);
        const admittedAt = new Date().toISOString();
        return attachedHatchetRun<TOutput, TErrors>(client, id, admittedAt);
      });
    },
    async attach<TOutput extends object, TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>>(
      _contract: string,
      runId: string,
      admittedAt: string,
    ) {
      return attachedHatchetRun<TOutput, TErrors>(
        resolveClient(),
        requiredRunId(runId),
        requiredAdmittedAt(admittedAt),
      );
    },
    async schedule(contract, input, at, metadata) {
      return dispatch(async (client, track) => {
        const declaration = client.workflow({ name: contract });
        const scheduled = await boundedHatchetOperation(
          () => track(() => declaration.schedule(at, encodeHatchetWorkflowTransportInput(input, metadata), hatchetRunOptions(metadata))),
          contract,
          'schedule',
          { timeoutMs: defaultHatchetOperationTimeoutMs },
        );
        const id = Reflect.get(scheduled, 'metadata')?.id ?? Reflect.get(scheduled, 'id');
        return { id: typeof id === 'string' ? id : `${contract}:${at.toISOString()}` };
      });
    },
    async reconcileSchedule(contract, schedule, metadata) {
      return dispatch((client, track) => reconcileHatchetWorkflowScheduleInAdmittedDispatch(client, contract, schedule, metadata, track));
    },
    async signal(contract, runId, signal, payload, metadata) {
      await dispatch((client, track) => boundedHatchetOperation(
        () => track(() => client.events.push(`${contract}.${signal}`, payload, {
          scope: runId,
          additionalMetadata: applicationMetadata(metadata),
        })),
        runId,
        'signal',
        { timeoutMs: defaultHatchetOperationTimeoutMs },
      ));
    },
  };
  return registerLocalDevHatchetRuntime(runtime, identity);
}

/** The two existing provider budgets and phase labels are unchanged. Track the
 * actual dispatch reference through runId independently of those budgets. */
async function dispatchHatchetWorkflowRun(client: HatchetClient, contract: string, input: object,
  metadata: ApplicationWorkflowInvocationMetadata | undefined, track: LocalDevHatchetDispatchTrack): Promise<string> {
  const reference = await boundedHatchetOperation(
    () => track(() => client.runNoWait<JsonObject, JsonObject>(contract, encodeHatchetWorkflowTransportInput(input, metadata), hatchetRunOptions(metadata)),
      value => Promise.resolve(value.runId), 'workflow-root'),
    contract, 'start', { timeoutMs: defaultHatchetOperationTimeoutMs },
  );
  return boundedHatchetOperation(() => track(() => Promise.resolve(reference.runId)), contract, 'resolve run id',
    { timeoutMs: defaultHatchetOperationTimeoutMs });
}

function attachedHatchetRun<
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>,
>(
  client: HatchetClient,
  id: string,
  admittedAt: string,
): ApplicationWorkflowProviderRun<TOutput, TErrors> {
  return {
        id,
        result: (options) => waitForHatchetResult<TOutput>(client, id, options),
        observe: (options?: ApplicationWorkflowResultOptions) =>
          observeHatchetWorkflowRun<TOutput>(client, id, admittedAt, options),
        cancel: async (options) => {
          await boundedHatchetOperation(() => client.runs.cancel({ ids: [id] }), id, 'cancel', {
            ...options,
            timeoutMs: options?.timeoutMs ?? defaultHatchetOperationTimeoutMs,
          });
        },
        __cancelReference: async (runId: string, options?: Omit<ApplicationWorkflowResultOptions, 'pollIntervalMs'>) => {
          await boundedHatchetOperation(
            () => client.runs.cancel({ ids: [runId] }),
            runId,
            'cancel superseded run',
            {
              ...options,
              timeoutMs: options?.timeoutMs ?? defaultHatchetOperationTimeoutMs,
            },
          );
        },
  };
}

function requiredRunId(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized !== value) {
    throw new Error('Workflow attachment requires a retained provider run ID.');
  }
  return normalized;
}

function requiredAdmittedAt(value: string): string {
  const timestamp = new Date(value);
  if (!value || Number.isNaN(timestamp.getTime())) {
    throw new Error('Workflow attachment requires a valid admittedAt timestamp.');
  }
  return timestamp.toISOString();
}

export type { HatchetWorkerRegistrationCheck, HatchetWorkerRegistrationRequirements } from './workflow-worker-registration.js';
export { waitForHatchetWorkerRegistration } from './workflow-worker-registration.js';
export type { HatchetDurableEventAckClient, HatchetDurableEventSender } from './workflow-durable-event-acks.js';
export { serializeHatchetDurableEventAcks } from './workflow-durable-event-acks.js';
