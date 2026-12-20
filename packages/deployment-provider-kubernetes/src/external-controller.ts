// typecast-file-boundary: The focused read-only Kubernetes adapter narrows live API metadata before returning Alchemy readiness.
import { type KubeConfig, KubernetesObjectApi } from '@kubernetes/client-node';
import * as Provider from 'alchemy/Provider';
import { type Resource as AlchemyResource, Resource as defineAlchemyResource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import { makeKubernetesApiClient } from './kubernetes-api-client.js';

export interface ApplicationExternalControllerIdentity {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly image: string;
  readonly replicas: number;
  readonly serviceAccountName: string;
}

export interface ApplicationExternalControllerProps {
  readonly deploymentNodeId: string;
  readonly context: string;
  readonly crd: { readonly name: string; readonly uid: string };
  readonly controller: ApplicationExternalControllerIdentity;
}

export interface ApplicationExternalControllerAttributes {
  readonly deploymentNodeId: string;
  readonly crdUid: string;
  readonly controllerUid: string;
  readonly ready: true;
}

export interface ApplicationExternalControllerStatus {
  readonly ready: boolean;
  readonly reason?: string;
  readonly message?: string;
}

export interface ApplicationExternalControllerProviderOptions {
  /** Operation-host connection selected for this deployment, never ambient kubeconfig. */
  readonly kubeConfig?: KubeConfig;
  readonly crdReadiness: (value: unknown) => ApplicationExternalControllerStatus;
  readonly controllerReadiness: (
    value: unknown,
    expected: ApplicationExternalControllerIdentity,
  ) => ApplicationExternalControllerStatus;
  /** One deadline for both read-only prerequisites, including discovery and authentication. */
  readonly observationTimeoutMs?: number;
  /** @internal Read-only client substitution for provider regression tests. */
  readonly readResource?: (
    context: string,
    resource: { readonly apiVersion: string; readonly kind: string; readonly name: string; readonly namespace?: string },
    signal: AbortSignal,
  ) => Promise<unknown>;
}

type ApplicationExternalControllerResource = AlchemyResource<
  'Archimancy.ExternalKubernetesController',
  ApplicationExternalControllerProps,
  ApplicationExternalControllerAttributes
>;

export const ApplicationExternalController = defineAlchemyResource<ApplicationExternalControllerResource>(
  'Archimancy.ExternalKubernetesController',
  { defaultRemovalPolicy: 'retain' },
);

/**
 * Read-only Alchemy prerequisite for an explicitly injected controller.
 * Neither reconciliation nor deletion writes to the referenced resources.
 */
export function applicationExternalControllerProvider(
  options: ApplicationExternalControllerProviderOptions,
): Layer.Layer<Provider.Provider<ApplicationExternalControllerResource>, never, never> {
  return Provider.succeed(ApplicationExternalController, {
    version: 1,
    read: ({ olds }) => observationEffect(olds, options),
    list: () => Effect.succeed([]),
    diff: ({ olds }) => Effect.map(observationEffect(olds, options), () => undefined),
    reconcile: ({ news }) => observationEffect(news, options),
    delete: () => Effect.void,
  });
}

export function observeApplicationExternalController(
  props: ApplicationExternalControllerProps,
  options: ApplicationExternalControllerProviderOptions,
  signal?: AbortSignal,
): Promise<ApplicationExternalControllerAttributes> {
  return Effect.runPromise(observationEffect(props, options), { signal });
}

function observationEffect(
  props: ApplicationExternalControllerProps,
  options: ApplicationExternalControllerProviderOptions,
): Effect.Effect<ApplicationExternalControllerAttributes, Error> {
  const timeout = options.observationTimeoutMs ?? 30_000;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    return Effect.fail(new Error('External Kubernetes controller observation deadline must be positive and finite.'));
  }
  return Effect.tryPromise({
    try: signal => observeController(props, options, signal),
    catch: toError,
  }).pipe(Effect.timeoutOrElse({ duration: timeout,
    orElse: () => Effect.fail(new Error(`External Kubernetes controller observation timeout after ${timeout}ms.`)),
  }));
}

async function observeController(
  props: ApplicationExternalControllerProps,
  options: ApplicationExternalControllerProviderOptions,
  signal: AbortSignal,
): Promise<ApplicationExternalControllerAttributes> {
  signal.throwIfAborted();
  for (const [label, value] of [
    ['deploymentNodeId', props.deploymentNodeId], ['context', props.context],
    ['crd.name', props.crd.name], ['crd.uid', props.crd.uid],
    ['controller.namespace', props.controller.namespace], ['controller.name', props.controller.name],
    ['controller.uid', props.controller.uid], ['controller.image', props.controller.image],
    ['controller.serviceAccountName', props.controller.serviceAccountName],
  ] as const) {
    if (!value.trim()) throw new Error(`External Kubernetes controller ${label} must be explicit.`);
  }
  if (!Number.isSafeInteger(props.controller.replicas) || props.controller.replicas < 1) {
    throw new Error('External Kubernetes controller replicas must be a positive integer.');
  }
  const read: NonNullable<ApplicationExternalControllerProviderOptions['readResource']> = options.readResource ?? (async (context, resource, readSignal) => {
    const config = options.kubeConfig;
    if (!config || config.getCurrentContext() !== context
      || !config.getCurrentCluster() || !config.getCurrentUser()) {
      throw new Error(`External Kubernetes controller ${props.deploymentNodeId} requires the selected operation-host KubeConfig for context ${context}.`);
    }
    return readApplicationKubernetesResource(config, resource, readSignal, options.observationTimeoutMs ?? 30_000);
  });
  const reads = new AbortController();
  const readSignal = AbortSignal.any([signal, reads.signal]);
  const [crd, controller] = await Promise.all([
    read(props.context, { apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', name: props.crd.name }, readSignal),
    read(props.context, { apiVersion: 'apps/v1', kind: 'Deployment', namespace: props.controller.namespace, name: props.controller.name }, readSignal),
  ]).finally(() => reads.abort());
  signal.throwIfAborted();
  if (uid(crd) !== props.crd.uid || uid(controller) !== props.controller.uid) {
    throw new Error(`External Kubernetes controller ${props.deploymentNodeId} has a changed CRD or Deployment UID.`);
  }
  const crdStatus = options.crdReadiness(crd);
  if (!crdStatus.ready) {
    throw new Error(`External Kubernetes controller ${props.deploymentNodeId} CRD is not ready: ${crdStatus.reason ?? 'Unready'}: ${crdStatus.message ?? 'No readiness detail.'}`);
  }
  const controllerStatus = options.controllerReadiness(controller, props.controller);
  if (!controllerStatus.ready) {
    throw new Error(`External Kubernetes controller ${props.deploymentNodeId} Deployment is not ready: ${controllerStatus.reason ?? 'Unready'}: ${controllerStatus.message ?? 'No readiness detail.'}`);
  }
  return {
    deploymentNodeId: props.deploymentNodeId,
    crdUid: props.crd.uid,
    controllerUid: props.controller.uid,
    ready: true,
  };
}

/** @internal Read through the exact Kubernetes connection owned by the operation host. */
export async function readApplicationKubernetesResource(
  config: KubeConfig,
  resource: { readonly apiVersion: string; readonly kind: string; readonly name: string; readonly namespace?: string },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  const client = makeKubernetesApiClient(config, KubernetesObjectApi, { signal, timeoutMs });
  return client.read({
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    metadata: { name: resource.name, ...(resource.namespace ? { namespace: resource.namespace } : {}) },
  });
}

/** Read one object by identity: `undefined` when the API server proves it absent (404); any other failure is raised. */
export async function readApplicationKubernetesResourceIfPresent(
  config: KubeConfig,
  resource: { readonly apiVersion: string; readonly kind: string; readonly name: string; readonly namespace?: string },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown | undefined> {
  try {
    return await readApplicationKubernetesResource(config, resource, signal, timeoutMs);
  } catch (cause) {
    if (isKubernetesNotFound(cause)) return undefined;
    throw cause;
  }
}

/** True only for an API-server 404 (status code or the client's "HTTP-Code: 404" message). */
export function isKubernetesNotFound(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  const response = Reflect.get(cause, 'response');
  const body = Reflect.get(cause, 'body');
  const codes = [
    Reflect.get(cause, 'statusCode'),
    Reflect.get(cause, 'code'),
    response && typeof response === 'object' ? Reflect.get(response, 'statusCode') : undefined,
    body && typeof body === 'object' ? Reflect.get(body, 'code') : undefined,
  ];
  if (codes.includes(404)) return true;
  const message = Reflect.get(cause, 'message');
  return typeof message === 'string' && message.includes('HTTP-Code: 404');
}

function uid(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const metadata = Reflect.get(value, 'metadata');
  if (!metadata || typeof metadata !== 'object') return undefined;
  const observed = Reflect.get(metadata, 'uid');
  return typeof observed === 'string' ? observed : undefined;
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}
