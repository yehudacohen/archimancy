// typecast-file-boundary: The owned discovery Worker reply has a closed envelope;
// the existing Result/graph validators retain their normal owning authority.
import { isProxy } from 'node:util/types';
import { type ApplicationDiscoveryInput, readApplicationDiscoveryInputs } from './application-discovery-inputs.js';
import type { Result } from '@archimancy/core';
import { type ApplicationDiscoveryWorkerStep, applicationDiscoveryWorkerSteps, issuedCompilerDiscoveryResultFailure, readCompilerDiscoveryFailure,
  recordCompilerDiscoveryResultFailureData } from './compiler-discovery-failure.js';

const schema = 'archimancy.application-discovery-reply/v1';
const progressSchema = 'archimancy.application-discovery-progress/v1';
const own = (value: object, name: string): unknown => {
  const field = Object.getOwnPropertyDescriptor(value, name);
  return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined;
};
/** Passive fixed steps share the existing request binding but carry no Result. */
export function applicationDiscoveryWorkerProgress(requestId: string, step: ApplicationDiscoveryWorkerStep): object {
  return { schema: progressSchema, requestId, step };
}

export function readApplicationDiscoveryWorkerProgress(value: unknown, requestId: string): ApplicationDiscoveryWorkerStep | undefined {
  if (!/^[a-f0-9]{64}$/u.test(requestId) || !value || typeof value !== 'object'
    || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 3 || keys.some(key => key !== 'schema' && key !== 'requestId' && key !== 'step')
    || own(value, 'schema') !== progressSchema || own(value, 'requestId') !== requestId) return;
  return applicationDiscoveryWorkerSteps.find(step => step === own(value, 'step'));
}

function resultStatus(value: unknown): boolean | undefined {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const ok = own(value, 'ok'), keys = Reflect.ownKeys(value);
  if (typeof ok !== 'boolean' || keys.length !== 2
    || keys.some(key => key !== 'ok' && key !== (ok ? 'value' : 'error'))
    || !Object.getOwnPropertyDescriptor(value, ok ? 'value' : 'error')?.enumerable
    || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, ok ? 'value' : 'error') ?? {}, 'value')) return;
  return ok;
}

/** Exact paired Worker DATA only. Existing Result payload/authority is unchanged. */
export function applicationDiscoveryWorkerReply<T>(result: Result<T>, requestId: string,
  inputs?: readonly ApplicationDiscoveryInput[]): object {
  if (!/^[a-f0-9]{64}$/u.test(requestId) || resultStatus(result) === undefined) {
    throw new Error('APPLICATION_DISCOVERY_REPLY_INVALID');
  }
  const discoveryFailure = resultStatus(result) === false ? issuedCompilerDiscoveryResultFailure(result) : undefined;
  return { schema, requestId, result, ...(discoveryFailure ? { discoveryFailure } : {}),
    ...(resultStatus(result) === true && inputs ? { inputs } : {}) };
}

/** The successful reply's witnessed module inputs, as closed DATA; never authority. */
export function readApplicationDiscoveryWorkerInputs(value: unknown, requestId: string): readonly ApplicationDiscoveryInput[] | undefined {
  if (readApplicationDiscoveryWorkerReply(value, requestId)?.ok !== true || !value || typeof value !== 'object') return;
  return readApplicationDiscoveryInputs(own(value, 'inputs'));
}

/** Own Worker/message boundary only; decoded diagnostic DATA issues no runtime rights. */
export function readApplicationDiscoveryWorkerReply<T>(value: unknown, requestId: string): Result<T> | undefined {
  if (!/^[a-f0-9]{64}$/u.test(requestId) || !value || typeof value !== 'object'
    || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length < 3 || keys.length > 4 || keys.some(key =>
    key !== 'schema' && key !== 'requestId' && key !== 'result' && key !== 'discoveryFailure' && key !== 'inputs')) return;
  if (Object.hasOwn(value, 'inputs') && (Object.hasOwn(value, 'discoveryFailure') || !readApplicationDiscoveryInputs(own(value, 'inputs')))) return;
  if (own(value, 'schema') !== schema || own(value, 'requestId') !== requestId) return;
  const field = Object.getOwnPropertyDescriptor(value, 'result');
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
  const result = field.value, ok = resultStatus(result);
  if (ok === undefined || (Object.hasOwn(value, 'inputs') && ok !== true)) return;
  if (Object.hasOwn(value, 'discoveryFailure')) {
    const detail = readCompilerDiscoveryFailure(own(value, 'discoveryFailure'));
    if (ok !== false || !detail) return;
    recordCompilerDiscoveryResultFailureData(result, detail);
  }
  return result;
}
