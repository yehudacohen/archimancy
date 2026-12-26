import { applicationPermissionDeclarationIds, type ApplicationPermissionBinding } from './application-authority.js';
import { decodeApplicationPublicInvocationDeclarationV2, type ApplicationPublicInvocationDeclarationV2 } from '@archimancy/core/admission';
// typecast-file-boundary: typed route schemas and callbacks are validated before
// their generic associations are erased into the application graph.

import {
  type ApplicationMutationOperation,
  type ApplicationOperation,
  type ApplicationQueryOperation,
  createApplicationRuntimeOperation,
  observeApplicationOperationAuthority,
} from '@archimancy/client';
import type {
  ApplicationAdmissionInvocationContextV1,
  ApplicationConfigSourceBinding,
  ApplicationHandlerDependencies,
  ApplicationSerializedCallbackContract,
  ApplicationOperationAuthorityGraphContract,
  ApplicationOperationReplacement,
  ApplicationPrincipal,
  JsonObject,
  JsonValue,
} from '@archimancy/core';
import { applicationCallbackFeedBindings } from './application-feed-identity.js';
import { applicationSignalIdentityOf } from './application-signals.js';
import { type ApplicationWebhookVerificationAnswer, validApplicationWebhookResponseHeaderNames } from '@archimancy/core';
import type { SchemaInput } from '@archimancy/sdk';
import type { ApplicationServerOptions } from './application-builder.js';
import {
  type ExpandedApplicationCallbackDependencies,
  expandApplicationCallbackDependencies,
  serializeApplicationCallback,
} from './application-callback.js';
import { type ApplicationQueryBinding, applicationQueryBindingForOperation } from './application-queries.js';
import { declaredSchema } from './application-workflow-serialization.js';
import { applicationGeneratedDependencyAlias } from './application-workflows.js';

interface ApplicationHttpWorkflowBinding {
  readonly kind: 'applicationTask' | 'applicationWorkflow';
  readonly definition: { readonly id: string };
}

interface ApplicationHttpJobBinding {
  readonly kind: 'applicationJob';
  readonly id: string;
}

export interface ApplicationHttpOptions
  extends Pick<
    ApplicationServerOptions,
    | 'namespace'
    | 'replicas'
    | 'workingSetMiB'
    | 'resources'
    | 'autoscaling'
    | 'indexes'
    | 'models'
    | 'maxRequestBodyBytes'
    | 'mutationRateLimit'
  > {}

export interface ApplicationHttpRouteContract<
  TInput extends object,
  TOutput extends object,
> {
  readonly input: SchemaInput<TInput>;
  readonly output: SchemaInput<TOutput>;
  readonly authorize?: ApplicationHttpAuthorization<TInput>;
  /**
   * A server-only route: served by its HTTP worker inside the application,
   * never published. Every other route must be exported from the application
   * entrypoint; a declared route that is neither is a compile error.
   */
  readonly internal?: true;
  /**
   * Whether callers must supply an `Idempotency-Key` header (`'required'`, default)
   * or may omit it (`'optional'`, e.g. for read-only POST routes that use server-side
   * capabilities such as object storage). Oversized headers (> 256 chars) are always rejected.
   */
  readonly idempotency?: 'required' | 'optional';
  /** Original ordinary HTTP operations whose workflow admissions this route may inspect. */
  readonly workflowOrigins?: Readonly<Record<string, Pick<ApplicationMutationOperation<never, unknown>, 'operation'>>>;
  /** Declares that this route replaces a prior catalog operation during rolling deploys. */
  readonly replaces?: ApplicationOperationReplacement;
  /** @internal Compiler-injected semantic callback leaves. */
  readonly __generatedCalls?: readonly unknown[];
  /** @internal Compiler-injected semantic callback leaves keyed by source path. */
  readonly __generatedBindings?: Readonly<Record<string, unknown>>;
  /** @internal Compiler-injected awaited callback leaves keyed by source path. */
  readonly __generatedAwaitedCalls?: Readonly<Record<string, unknown>>;
  /** @internal A replayed route's bindings that its expansion found only as argument captures. */
  readonly __generatedArgumentBindings?: readonly string[];
  /** @internal Of those, the ones held only inside literal arguments as imports. */
  readonly __generatedImportedNestedBindings?: readonly string[] | undefined;
}

/** Explicit public-purpose intent. This selects no identity or runtime grant. */
export type ApplicationHttpPublicInvocationOptions = Pick<ApplicationPublicInvocationDeclarationV2,
  'enabled' | 'allowLoopbackHttp' | 'maximumLifetimeMs' | 'budgets' | 'replay'> & {
    /** Existing required nonsecret URL binding; defaults/Secrets/ConfigMaps refuse. */
    readonly origin: ApplicationConfigSourceBinding<URL>;
  };
export interface ApplicationHttpPublicRouteContract<TInput extends object,TOutput extends object>
  extends Omit<ApplicationHttpRouteContract<TInput,TOutput>,'authorize'|'workflowOrigins'> {
  readonly publicInvocation: ApplicationHttpPublicInvocationOptions;
  /** Explicit native-child purpose using existing typed application permission
   * bindings. Never a role/principal grant or a caller operation allow-list. */
  readonly nativePermissions?: readonly ApplicationPermissionBinding[];
  readonly authorize?: never;
  readonly workflowOrigins?: never;
}
/** Separate handler contract: no principal, account/workspace or workflow
 * reader is supplied. These fields are context DATA, not an admission grant. */
export interface ApplicationHttpPublicContext {
  readonly subject: 'public-invocation';
  readonly purpose: 'invoke';
  readonly idempotencyKey: string;
  readonly requestOrigin: string;
  readonly signal: AbortSignal;
}
export type ApplicationHttpPublicHandler<TInput extends object,TOutput extends object> =
  (request:ApplicationHttpRequest<TInput>,context:ApplicationHttpPublicContext)=>TOutput|Promise<TOutput>;

export interface ApplicationHttpRequest<TInput extends object> {
  readonly input: TInput;
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly query: Readonly<Record<string, string | undefined>>;
}

export interface ApplicationHttpWebhookRequest {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

export interface ApplicationHttpContext {
  /** Canonical framework admission for this exact route invocation. */
  readonly admission: ApplicationAdmissionInvocationContextV1;
  readonly principal: ApplicationPrincipal;
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  /** Declarative CDN capability (transparent local no-op in dev/tests). */
  readonly cdn?: import('./application-cdn.js').ApplicationCdnContext;
  /**
   * Framework-normalized operation idempotency identity. Ordinary typed
   * routes receive the trimmed, bounded `Idempotency-Key`; authenticated
   * webhooks receive the provider-event identity derived by the framework.
   * Raw request headers remain unavailable.
   */
  readonly idempotencyKey: string;
  /**
   * Browser-supplied HTTP Origin after strict HTTP(S) normalization. This is
   * framework transport metadata, not application input, and is intentionally
   * absent for non-browser/server-to-server callers.
   */
  readonly requestOrigin?: string;
  readonly signal: AbortSignal;
  /** Server-handler-only read of an original successful result. Never starts or retries work.
   * Keep private results inside the handler; explicitly project its public response.
   */
  readOriginalWorkflowResult<TInput extends object, TOutput extends object>(
    workflow: { readonly definition: { readonly id: string }; readonly run: (input: TInput, ...args: never[]) => Promise<TOutput> },
    input: TInput,
    origin: ApplicationHttpWorkflowOrigin,
  ): Promise<ApplicationHttpWorkflowResult<TOutput>>;
  /** Read an original workflow admission without executing its originating handler. */
  lookupWorkflowStart<TInput extends object>(
    workflow: { readonly definition: { readonly id: string }; readonly start: (input: TInput, ...args: never[]) => unknown },
    input: TInput,
    origin: ApplicationHttpWorkflowOrigin,
  ): Promise<ApplicationHttpWorkflowLookup>;
  /**
   * Explicitly recover one confirmed failed or timed-out original workflow.
   * The workflow must opt in to replay-safe terminal recovery. The original
   * request identity remains the business idempotency authority.
   */
  recoverOriginalWorkflow<TInput extends object, TOutput extends object>(
    workflow: { readonly definition: { readonly id: string }; readonly run: (input: TInput, ...args: never[]) => Promise<TOutput> },
    input: TInput,
    origin: ApplicationHttpWorkflowOrigin,
    recovery: { readonly expectedAttempt: 1; readonly recoveryRequestId: string },
  ): Promise<TOutput>;
}

export type ApplicationHttpWorkflowOrigin = {
  readonly alias: string; readonly requestIdempotencyKey: string;
} & (
  | { readonly workflowIdempotencyKey: string; readonly occurrence?: never }
  | { readonly occurrence: number; readonly workflowIdempotencyKey?: never }
);

export type ApplicationHttpWorkflowResult<TOutput extends object> =
  | { readonly state: 'not-ready'; readonly lookup: ApplicationHttpWorkflowLookup }
  | { readonly state: 'ready'; readonly lookup: ApplicationHttpWorkflowLookup; readonly result: TOutput };

export type ApplicationHttpWorkflowLookup =
  | { readonly state: 'unobserved' | 'unresolved' }
  | { readonly state: 'admitted'; readonly admittedAt: string; readonly observedAt: string } & (
      | { readonly observation: { readonly state: 'unavailable'; readonly reason: 'providerUnavailable' } }
      | { readonly observation: { readonly state: 'available' }; readonly status: {
          readonly phase: import('./workflow-runtime.js').ApplicationWorkflowPhase;
          readonly startedAt?: string; readonly finishedAt?: string;
        } }
    );

/**
 * A provider's ownership-verification request on the webhook path: the
 * provider proving that it may deliver to this endpoint. It is not admitted
 * work; the responder must not write application state.
 */
export interface ApplicationHttpWebhookVerificationRequest {
  readonly method: 'GET' | 'POST';
  /** The first value of each query parameter. */
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  /** The exact request bytes (empty for GET), within the server's body limit. */
  readonly body: Uint8Array;
  readonly signal: AbortSignal;
}

export type ApplicationHttpWebhookVerificationAnswer = ApplicationWebhookVerificationAnswer;

/**
 * Ownership verification answered on the webhook's own route. The scheme
 * computes the answer (usually through a selected provider that holds the
 * secrets); the framework owns routing, the body limit, the response headers,
 * redaction and refusal codes.
 */
export interface ApplicationHttpWebhookVerification {
  /**
   * `query`: the provider sends GET on the webhook path, for example with a
   * challenge in the query string; a request the responder does not
   * recognize is refused with 400. `body`: the provider sends POST on the
   * webhook path; the responder answers the confirmations it recognizes and
   * returns undefined for ordinary deliveries, which continue to
   * `authenticate`.
   */
  readonly style: 'query' | 'body';
  readonly respond: (
    request: ApplicationHttpWebhookVerificationRequest,
  ) => ApplicationHttpWebhookVerificationAnswer | undefined | Promise<ApplicationHttpWebhookVerificationAnswer | undefined>;
}

export type ApplicationHttpWebhookAuthentication<
  TEvent extends { readonly id: string },
> = (
  request: ApplicationHttpWebhookRequest,
) => TEvent | Promise<TEvent>;

export interface ApplicationHttpWebhookContract<
  TEvent extends { readonly id: string },
  TOutput extends object,
  THeader extends string = never,
> {
  /** Schema for the provider-authenticated event returned by authenticate. */
  readonly event: SchemaInput<TEvent>;
  readonly output: SchemaInput<TOutput>;
  /**
   * Authenticates the exact raw request before JSON parsing. A provider
   * signature or equivalent receipt is the admission boundary.
   */
  readonly authenticate: ApplicationHttpWebhookAuthentication<TEvent>;
  /** Optional ownership verification answered on this same route. */
  readonly verification?: ApplicationHttpWebhookVerification;
  /**
   * Carry the required principalScope field of the verified, normalized event
   * into trusted context for scoped model operations.
   */
  readonly trustPrincipalScope?: true;
  /**
   * Lowercase response header names the handler may set on its successful
   * response through `context.response.setHeader`. Framework, transport,
   * caching, cookie and cross-origin headers are reserved.
   */
  readonly responseHeaders?: readonly THeader[];
  /** Declares that this webhook route replaces a prior catalog operation during rolling deploys. */
  readonly replaces?: ApplicationOperationReplacement;
  /** @internal Compiler-injected semantic callback leaves. */
  readonly __generatedCalls?: readonly unknown[];
  /** @internal Compiler-injected semantic callback leaves keyed by source path. */
  readonly __generatedBindings?: Readonly<Record<string, unknown>>;
  /** @internal Compiler-injected awaited callback leaves keyed by source path. */
  readonly __generatedAwaitedCalls?: Readonly<Record<string, unknown>>;
  /** @internal A replayed route's bindings that its expansion found only as argument captures. */
  readonly __generatedArgumentBindings?: readonly string[];
  /** @internal Of those, the ones held only inside literal arguments as imports. */
  readonly __generatedImportedNestedBindings?: readonly string[] | undefined;
}

export type ApplicationHttpAuthorization<TInput extends object> = (
  request: ApplicationHttpRequest<TInput>,
  context: Omit<ApplicationHttpContext, 'lookupWorkflowStart' | 'readOriginalWorkflowResult' | 'recoverOriginalWorkflow'>,
) => boolean | Promise<boolean>;

/** A webhook handler's context. It may set only its declared response headers. */
export interface ApplicationHttpWebhookContext<THeader extends string = never> extends ApplicationHttpContext {
  readonly response: {
    /** Sets a declared header on the successful response. Values are visible ASCII, at most 1024 bytes. */
    setHeader(name: THeader, value: string): void;
  };
}

export type ApplicationHttpWebhookHandler<TEvent extends object, TOutput, THeader extends string = never> = (
  request: ApplicationHttpRequest<TEvent>,
  context: ApplicationHttpWebhookContext<THeader>,
) => TOutput | Promise<TOutput>;

export type ApplicationHttpHandler<TInput extends object, TOutput> = (
  request: ApplicationHttpRequest<TInput>,
  context: ApplicationHttpContext,
) => TOutput | Promise<TOutput>;

export interface ApplicationHttpQueryRouteDeclaration {
  /** Absent means the existing GET snapshot alias. */
  readonly method?: 'GET' | 'POST';
  readonly id: string;
  readonly path: string;
  readonly query: ApplicationQueryBinding;
  readonly operation: ApplicationQueryOperation<unknown, unknown>;
}

export interface ApplicationHttpServer {
  /** Bind a native selection query without creating a second operation or policy. */
  get<TInput, TOutput>(
    name: string,
    path: string,
    query: ApplicationQueryOperation<TInput, TOutput>,
  ): ApplicationQueryOperation<TInput, TOutput>;
  /** Bind an existing native query/view to a POST body and return its value; no mutation identity is created. */
  postQuery<TInput, TOutput>(name: string, path: string, query: ApplicationQueryOperation<TInput, TOutput>): ApplicationQueryOperation<TInput, TOutput>;
  post<TInput extends object, TOutput extends object>(
    name: string,
    path: string,
    contract: ApplicationHttpRouteContract<TInput, TOutput>,
    handler: ApplicationHttpHandler<TInput, TOutput>,
  ): ApplicationMutationOperation<TInput, TOutput>;
  /** Source-supported declaration; generated execution remains closed until native admission is supported. */
  postPublic<TInput extends object,TOutput extends object>(name:string,path:string,
    contract:ApplicationHttpPublicRouteContract<TInput,TOutput>,handler:ApplicationHttpPublicHandler<TInput,TOutput>):ApplicationMutationOperation<TInput,TOutput>;
  webhook<
    TEvent extends { readonly id: string },
    TOutput extends object,
    const THeader extends string = never,
  >(
    name: string,
    path: string,
    contract: ApplicationHttpWebhookContract<TEvent, TOutput, THeader>,
    handler: ApplicationHttpWebhookHandler<TEvent, TOutput, THeader>,
  ): ApplicationMutationOperation<TEvent, TOutput>;
}

export type ApplicationHttpRegistrar = (
  name: string,
  options?: ApplicationHttpOptions,
) => ApplicationHttpServer;

export interface ApplicationHttpRouteDeclaration {
  readonly publicInvocation?: ApplicationPublicInvocationDeclarationV2;
  /** Server-only route; see ApplicationHttpRouteContract.internal. */
  readonly internal?: true;
  readonly idempotency?: 'required' | 'optional';
  readonly id: string;
  readonly method: 'POST';
  readonly path: string;
  readonly replaces?: ApplicationOperationReplacement;
  readonly workflowOrigins?: Readonly<Record<string, string>>;
  readonly input: JsonObject;
  readonly output: JsonObject;
  /** @internal Authoring-time schema retained until graph finalization. */
  readonly inputSchema: SchemaInput<object>;
  /** @internal Authoring-time schema retained until graph finalization. */
  readonly outputSchema: SchemaInput<object>;
  readonly handlerSource: string;
  readonly handlerDependencies?: ApplicationHandlerDependencies;
  readonly handlerUnresolved?: readonly string[];
  readonly handlerLocation?: {
    readonly file: string;
    readonly line: number;
    readonly column: number;
  };
  readonly authorizeSource?: string;
  readonly authorizeDependencies?: ApplicationHandlerDependencies;
  readonly authorizeLocation?: {
    readonly file: string;
    readonly line: number;
    readonly column: number;
  };
  /** @internal Original authorization callback retained until compilation. */
  readonly authorize?: ApplicationHttpAuthorization<object>;
  readonly webhookAuthentication?: ApplicationSerializedCallbackContract;
  readonly webhookResponseHeaders?: readonly string[];
  readonly webhookTrustPrincipalScope?: true;
  readonly webhookVerification?: ApplicationSerializedCallbackContract;
  readonly webhookVerificationStyle?: ApplicationHttpWebhookVerification['style'];
  /** @internal Original verification responder retained until compilation. */
  readonly webhookVerify?: ApplicationHttpWebhookVerification['respond'];
  /** @internal Original raw-request authenticator retained until compilation. */
  readonly webhookAuthenticate?: ApplicationHttpWebhookAuthentication<{
    readonly id: string;
  }>;
  /** @internal Semantic dependencies retained until transaction inference. */
  readonly handlerDependencyGraph: ExpandedApplicationCallbackDependencies;
  /** @internal Durable workflow leaves reconstructed by the generated worker. */
  readonly workflowBindings: Readonly<
    Record<string, ApplicationHttpWorkflowBinding>
  >;
  /** @internal Finite Job leaves reconstructed by the generated worker. */
  readonly jobBindings: Readonly<Record<string, ApplicationHttpJobBinding>>;
  /** @internal Feed handles captured by the route closure, by identifier. */
  readonly feedBindings?: Readonly<Record<string, { readonly id: string }>>;
  /** @internal Signals the route closure decides (`Signal.decide(...)`), by identifier. */
  readonly signalBindings?: Readonly<Record<string, { readonly id: string }>>;
  /** @internal Original function identity retained only until compilation. */
  readonly handler: ApplicationHttpHandler<object, object> | ApplicationHttpPublicHandler<object, object>;
  /** Private ephemeral replay of actual authoring objects, never graph DATA. */
  readonly publicNativePermissions?: readonly ApplicationPermissionBinding[];
  authority?: ApplicationOperationAuthorityGraphContract;
}

export function createApplicationHttpServer(
  serverName: string,
  onRoute: (route: ApplicationHttpRouteDeclaration) => void,
  onQueryRoute?: (route: ApplicationHttpQueryRouteDeclaration) => void,
): ApplicationHttpServer {
  const ids = new Set<string>();
  const originRoutes = new WeakMap<object, string>();
  const originRouteDeclarations = new WeakMap<object, ApplicationHttpRouteDeclaration>();
  function registerPost<TInput extends object, TOutput extends object>(
      name: string,
      path: string,
      contract: ApplicationHttpRouteContract<TInput, TOutput>,
      handler: ApplicationHttpHandler<TInput, TOutput> | ApplicationHttpPublicHandler<TInput,TOutput>,
      publicInvocation?: ApplicationPublicInvocationDeclarationV2,
      nativePermissions?: readonly ApplicationPermissionBinding[],
    ): ApplicationMutationOperation<TInput, TOutput> {
      if (!publicInvocation && (Object.hasOwn(contract, 'publicInvocation') || Object.hasOwn(contract, 'nativePermissions'))) throw Error('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
      assertApplicationHttpRoute(serverName, name, path, ids);
      const input = declaredSchema(
        () => contract.input,
        `app.http(${serverName}).${name}.input`,
      );
      const output = declaredSchema(
        () => contract.output,
        `app.http(${serverName}).${name}.output`,
      );
      const originWorkflowBindings: Record<string, ApplicationHttpWorkflowBinding> = {};
      for (const operation of Object.values(contract.workflowOrigins ?? {})) {
        const origin = operation && (typeof operation === 'object' || typeof operation === 'function')
          ? originRouteDeclarations.get(operation)
          : undefined;
        for (const [identifier, value] of Object.entries(origin?.workflowBindings ?? {})) {
          const inherited = originWorkflowBindings[identifier];
          if (inherited && inherited !== value) {
            throw new Error(`HTTP route ${serverName}.${name} workflow origins provide conflicting ${identifier} bindings.`);
          }
          originWorkflowBindings[identifier] = value;
        }
      }
      for (const [identifier, value] of Object.entries(contract.__generatedBindings ?? {})) {
        const inherited = originWorkflowBindings[identifier];
        if (inherited && inherited !== value) {
          throw new Error(`HTTP route ${serverName}.${name} workflow origin binding ${identifier} conflicts with its generated handler dependency.`);
        }
      }
      const handlerDependencies = expandApplicationCallbackDependencies({
        calls: [handler, ...(contract.__generatedCalls ?? [])],
        bindings: { ...originWorkflowBindings, ...contract.__generatedBindings },
        awaited: contract.__generatedAwaitedCalls,
        argumentBindings: contract.__generatedArgumentBindings,
        importedNestedBindings: contract.__generatedImportedNestedBindings,
      });
      const workflowBindings = applicationHttpWorkflowBindings(
        handlerDependencies,
      );
      const jobBindings = applicationHttpJobBindings(handlerDependencies);
      const feedBindings = applicationCallbackFeedBindings(handlerDependencies.bindings);
      const signalBindings = applicationHttpSignalBindings(handlerDependencies);
      const serializedHandler = serializeApplicationCallback({
        registrar: 'app.http',
        argumentIndex: 3,
        property: 'handler',
        feedCaptures: 'bound',
        label: `HTTP route ${serverName}.${name}`,
        callback: handler as (...args: never[]) => unknown,
        allowDeferredResolution: true,
        injectedIdentifiers: applicationHttpInjectedIdentifiers(
          workflowBindings,
          jobBindings,
          { ...feedBindings, ...signalBindings },
          handlerDependencies.providerBindings,
        ),
      });
      const serializedAuthorize = contract.authorize
        ? serializeApplicationCallback({
            registrar: 'app.http',
            argumentIndex: 2,
            property: 'authorize',
            label: `HTTP route ${serverName}.${name} authorization`,
            callback:
              contract.authorize as (...args: never[]) => unknown,
            // Authorization callbacks have no later runtime-binding pass.
            // Never emit a policy with unresolved names and fail at request time.
            allowDeferredResolution: false,
          })
        : undefined;
      if (Object.hasOwn(contract, 'internal') && (Reflect.get(contract, 'internal') !== true || publicInvocation)) {
        throw new Error(`app.http(${serverName}).${name}.internal must be true and cannot combine with publicInvocation.`);
      }
      if (contract.idempotency !== undefined && contract.idempotency !== 'required' && contract.idempotency !== 'optional') {
        throw new Error(`app.http(${serverName}).${name}.idempotency must be 'required' or 'optional'.`);
      }
      const replaces = normalizeApplicationHttpOperationReplacement(`app.http(${serverName}).${name}`, contract.replaces);
      const route: ApplicationHttpRouteDeclaration = {
        ...(publicInvocation ? { publicInvocation } : {}),
        ...(Reflect.get(contract, 'internal') === true ? { internal: true as const } : {}),
        ...(contract.idempotency ? { idempotency: contract.idempotency } : {}),
        ...(nativePermissions ? { publicNativePermissions: nativePermissions } : {}),
        ...(replaces ? { replaces } : {}),
        id: name,
        method: 'POST',
        path,
        ...(contract.workflowOrigins ? { workflowOrigins: Object.freeze(Object.fromEntries(
          Object.entries(contract.workflowOrigins).map(([alias, operation]) => {
            const origin = operation && (typeof operation === 'object' || typeof operation === 'function')
              ? originRoutes.get(operation) : undefined;
            if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(alias) || !origin) {
              throw new Error('Workflow lookup origins require a named existing ordinary HTTP operation from this server.');
            }
            return [alias, origin];
          }),
        )) } : {}),
        input: input.jsonSchema,
        output: output.jsonSchema,
        inputSchema: contract.input as SchemaInput<object>,
        outputSchema: contract.output as SchemaInput<object>,
        handler:
          handler as unknown as ApplicationHttpRouteDeclaration['handler'],
        handlerSource: serializedHandler.source,
        ...(serializedHandler.dependencies
          ? { handlerDependencies: serializedHandler.dependencies }
          : {}),
        ...(serializedHandler.location
          ? { handlerLocation: serializedHandler.location }
          : {}),
        ...(serializedHandler.unresolved ? { handlerUnresolved: serializedHandler.unresolved } : {}),
        ...(serializedAuthorize
          ? {
              authorize:
                contract.authorize as ApplicationHttpAuthorization<object>,
              authorizeSource: serializedAuthorize.source,
              ...(serializedAuthorize.dependencies
                ? {
                    authorizeDependencies:
                      serializedAuthorize.dependencies,
                  }
                : {}),
              ...(serializedAuthorize.location
                ? { authorizeLocation: serializedAuthorize.location }
                : {}),
            }
          : {}),
        handlerDependencyGraph: handlerDependencies,
        workflowBindings,
        jobBindings,
        ...(Object.keys(feedBindings).length > 0 ? { feedBindings } : {}),
        ...(Object.keys(signalBindings).length > 0 ? { signalBindings } : {}),
      };
      const operation = createApplicationRuntimeOperation<
        TInput,
        TOutput
      >({
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id: `archimancy://http/${encodeURIComponent(serverName)}/operations/${encodeURIComponent(name)}`,
        model: serverName,
        name,
        operation: 'custom',
        transport: 'runtime',
        version: 'v1',
      }, async () => {
        throw new Error(
          publicInvocation ? 'HTTP_PUBLIC_INVOCATION_EXECUTION_UNSUPPORTED'
            : 'Function-native HTTP operations execute only through their generated authenticated route boundary.',
        );
      });
      observeApplicationOperationAuthority(operation, (authority) => {
        route.authority = authority;
      });
      if (publicInvocation && contract.authorize) throw Error('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
      if (publicInvocation) operation.public();
      if (contract.authorize) {
        operation.applicationPolicy();
      }
      ids.add(name);
      originRoutes.set(operation, name);
      originRouteDeclarations.set(operation, route);
      onRoute(route);
      return operation;
  }

  return Object.freeze({
    get<TInput, TOutput>(
      name: string, path: string, query: ApplicationQueryOperation<TInput, TOutput>,
    ): ApplicationQueryOperation<TInput, TOutput> {
      assertApplicationHttpRoute(serverName, name, path, ids);
      if (/[?:*#]/.test(path) || new URL(path, 'http://gateway.local').pathname !== path) {
        throw new Error('HTTP GET query bindings require a literal absolute path; input uses the JSON query parameter.');
      }
      const binding = applicationQueryBindingForOperation(query);
      if (!binding?.selection || !binding.database || binding.kubernetes) {
        throw new Error('HTTP GET requires an existing native selection query; mutation and arbitrary handler bindings are not accepted.');
      }
      if (!onQueryRoute) throw new Error('HTTP GET requires an application query-route registrar.');
      onQueryRoute({ id: name, path, query: binding, operation: query as unknown as ApplicationQueryOperation<unknown, unknown> });
      ids.add(name);
      return query;
    },
    postQuery<TInput, TOutput>(name: string, path: string, query: ApplicationQueryOperation<TInput, TOutput>): ApplicationQueryOperation<TInput, TOutput> {
      assertApplicationHttpRoute(serverName, name, path, ids);
      if (/[?:*#]/.test(path) || new URL(path, 'http://gateway.local').pathname !== path) {
        throw new Error('HTTP POST query bindings require a literal absolute path; input uses the JSON request body.');
      }
      const binding = applicationQueryBindingForOperation(query);
      if (!binding?.database || binding.kubernetes) {
        throw new Error('HTTP POST query bindings require an existing native query or view; mutation and arbitrary handler bindings are not accepted.');
      }
      if (!onQueryRoute) throw new Error('HTTP POST query bindings require an application query-route registrar.');
      onQueryRoute({ method: 'POST', id: name, path, query: binding, operation: query as unknown as ApplicationQueryOperation<unknown, unknown> });
      ids.add(name);
      return query;
    },
    post<TInput extends object,TOutput extends object>(name:string,path:string,
      contract:ApplicationHttpRouteContract<TInput,TOutput>,handler:ApplicationHttpHandler<TInput,TOutput>) {
      return registerPost(name,path,contract,handler);
    },
    postPublic<TInput extends object,TOutput extends object>(name:string,path:string,
      contract:ApplicationHttpPublicRouteContract<TInput,TOutput>,handler:ApplicationHttpPublicHandler<TInput,TOutput>) {
      if (Object.hasOwn(contract,'authorize') || Object.hasOwn(contract,'workflowOrigins')) throw Error('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
      const options=contract.publicInvocation;
      if (!options || Object.keys(options).sort().join(',') !== 'allowLoopbackHttp,budgets,enabled,maximumLifetimeMs,origin,replay') throw Error('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
      const nativePermissions = contract.nativePermissions;
      if (Object.hasOwn(contract, 'nativePermissions') && (!Array.isArray(nativePermissions)
        || nativePermissions.length < 1 || nativePermissions.length > 32)) throw Error('HTTP_PUBLIC_INVOCATION_DECLARATION_INVALID');
      const retainedPermissions = nativePermissions ? Object.freeze([...nativePermissions]) : undefined;
      const nativePermissionIds = retainedPermissions?.flatMap(applicationPermissionDeclarationIds);
      const declaration=decodeApplicationPublicInvocationDeclarationV2(JSON.stringify({
        ...options, ...(nativePermissionIds ? { nativePermissionIds } : {}), origin: { ...options.origin,
          urlProtocols: options.origin?.urlProtocols ?? (options.allowLoopbackHttp ? ['https:', 'http:'] : ['https:']) },
        apiVersion:'archimancy.public-invocation-declaration/v2',
        operationId:`archimancy://http/${encodeURIComponent(serverName)}/operations/${encodeURIComponent(name)}`,
        transport:'same-origin-browser-json-post',credentialHandling:'validate-recognized-then-public-purpose',
        resultVisibility:'public-projection',effects:'same-authority-transaction',
      }));
      return registerPost(name,path,contract,handler,declaration,retainedPermissions);
    },
    webhook<
      TEvent extends { readonly id: string },
      TOutput extends object,
      const THeader extends string = never,
    >(
      name: string,
      path: string,
      contract: ApplicationHttpWebhookContract<TEvent, TOutput, THeader>,
      handler: ApplicationHttpWebhookHandler<TEvent, TOutput, THeader>,
    ): ApplicationMutationOperation<TEvent, TOutput> {
      assertApplicationHttpRoute(serverName, name, path, ids);
      if (contract.responseHeaders !== undefined && !validApplicationWebhookResponseHeaderNames(contract.responseHeaders)) {
        throw new Error(`app.http(${serverName}).${name}.responseHeaders must list up to 8 unique unreserved lowercase header names.`);
      }
      const verification = contract.verification;
      if (verification !== undefined && (!verification || typeof verification !== 'object'
        || Object.keys(verification).some(key => key !== 'style' && key !== 'respond')
        || (verification.style !== 'query' && verification.style !== 'body')
        || typeof verification.respond !== 'function')) {
        throw new Error(`app.http(${serverName}).${name}.verification must be { style: 'query' | 'body', respond }.`);
      }
      const input = declaredSchema(
        () => contract.event,
        `app.http(${serverName}).${name}.event`,
      );
      const output = declaredSchema(
        () => contract.output,
        `app.http(${serverName}).${name}.output`,
      );
      const serializedAuthentication = serializeApplicationCallback({
        registrar: 'app.http.webhook',
        argumentIndex: 2,
        property: 'authenticate',
        label: `HTTP webhook ${serverName}.${name} authentication`,
        callback: contract.authenticate as (...args: never[]) => unknown,
        allowDeferredResolution: true,
      });
      const serializedVerification = verification
        ? serializeApplicationCallback({
            registrar: 'app.http.webhook',
            argumentIndex: 2,
            property: 'verification.respond',
            label: `HTTP webhook ${serverName}.${name} verification`,
            callback: verification.respond as (...args: never[]) => unknown,
            allowDeferredResolution: true,
          })
        : undefined;
      const handlerDependencies = expandApplicationCallbackDependencies({
        calls: [
          handler,
          contract.authenticate,
          ...(verification ? [verification.respond] : []),
          ...(contract.__generatedCalls ?? []),
        ],
        bindings: contract.__generatedBindings,
        awaited: contract.__generatedAwaitedCalls,
        argumentBindings: contract.__generatedArgumentBindings,
        importedNestedBindings: contract.__generatedImportedNestedBindings,
      });
      const workflowBindings = applicationHttpWorkflowBindings(
        handlerDependencies,
      );
      const jobBindings = applicationHttpJobBindings(handlerDependencies);
      const feedBindings = applicationCallbackFeedBindings(handlerDependencies.bindings);
      const signalBindings = applicationHttpSignalBindings(handlerDependencies);
      const serializedHandler = serializeApplicationCallback({
        registrar: 'app.http.webhook',
        argumentIndex: 3,
        property: 'handler',
        feedCaptures: 'bound',
        label: `HTTP webhook ${serverName}.${name}`,
        callback: handler as (...args: never[]) => unknown,
        allowDeferredResolution: true,
        injectedIdentifiers: applicationHttpInjectedIdentifiers(
          workflowBindings,
          jobBindings,
          { ...feedBindings, ...signalBindings },
          handlerDependencies.providerBindings,
        ),
      });
      const authority: ApplicationOperationAuthorityGraphContract = {
        classification: 'public',
        permissionIds: [],
        grantable: false,
        delegable: false,
        scope: {
          kind: 'target',
          model: serverName,
          identity: { key: name },
        },
        transports: ['http'],
      };
      const replaces = normalizeApplicationHttpOperationReplacement(`app.http(${serverName}).${name}`, contract.replaces);
      const route: ApplicationHttpRouteDeclaration = {
        ...(replaces ? { replaces } : {}),
        id: name,
        method: 'POST',
        path,
        input: input.jsonSchema,
        output: output.jsonSchema,
        inputSchema: contract.event as SchemaInput<object>,
        outputSchema: contract.output as SchemaInput<object>,
        handler:
          handler as unknown as ApplicationHttpHandler<object, object>,
        handlerSource: serializedHandler.source,
        ...(serializedHandler.dependencies
          ? { handlerDependencies: serializedHandler.dependencies }
          : {}),
        ...(serializedHandler.location
          ? { handlerLocation: serializedHandler.location }
          : {}),
        ...(serializedHandler.unresolved ? { handlerUnresolved: serializedHandler.unresolved } : {}),
        webhookAuthentication: serializedAuthentication,
        ...(contract.trustPrincipalScope ? { webhookTrustPrincipalScope: true as const } : {}),
        ...(contract.responseHeaders ? { webhookResponseHeaders: Object.freeze([...contract.responseHeaders]) } : {}),
        ...(verification && serializedVerification ? {
          webhookVerification: serializedVerification,
          webhookVerificationStyle: verification.style,
          webhookVerify: verification.respond,
        } : {}),
        webhookAuthenticate:
          contract.authenticate as ApplicationHttpWebhookAuthentication<{
            readonly id: string;
          }>,
        handlerDependencyGraph: handlerDependencies,
        workflowBindings,
        jobBindings,
        ...(Object.keys(feedBindings).length > 0 ? { feedBindings } : {}),
        ...(Object.keys(signalBindings).length > 0 ? { signalBindings } : {}),
        authority,
      };
      const operation = createApplicationRuntimeOperation<TEvent, TOutput>({
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id: `archimancy://http/${encodeURIComponent(serverName)}/operations/${encodeURIComponent(name)}`,
        model: serverName,
        name,
        operation: 'custom',
        transport: 'runtime',
        version: 'v1',
      }, async () => {
        throw new Error(
          'Authenticated webhook operations execute only through their generated raw-request boundary.',
        );
      });
      applyWebhookOperationAuthority(operation);
      onRoute(route);
      ids.add(name);
      return operation;
    },
  });
}

function applicationHttpWorkflowBindings(
  dependencies: ExpandedApplicationCallbackDependencies,
): Readonly<Record<string, ApplicationHttpWorkflowBinding>> {
  const inferred = dependencies.calls.filter(isApplicationHttpWorkflowBinding);
  return Object.fromEntries(
    inferred.flatMap((binding) => {
      const identifiers = Object.entries(dependencies.bindings)
        .filter(
          ([identifier, candidate]) =>
            candidate === binding && !/^generatedCall\d+$/.test(identifier),
        )
        .map(([identifier]) => identifier);
      return (identifiers.length > 0
        ? identifiers
        : [applicationGeneratedDependencyAlias(binding.definition.id)])
        .map((identifier) => [identifier, binding] as const);
    }),
  );
}

function applicationHttpJobBindings(
  dependencies: ExpandedApplicationCallbackDependencies,
): Readonly<Record<string, ApplicationHttpJobBinding>> {
  const inferred = dependencies.calls.filter(isApplicationHttpJobBinding);
  return Object.fromEntries(inferred.flatMap((binding) => {
    const identifiers = Object.entries(dependencies.bindings)
      .filter(([identifier, candidate]) =>
        candidate === binding && !/^generatedCall\d+$/.test(identifier))
      .map(([identifier]) => identifier);
    return (identifiers.length > 0
      ? identifiers
      : [applicationGeneratedDependencyAlias(binding.id)])
      .map((identifier) => [identifier, binding] as const);
  }));
}

function isApplicationHttpJobBinding(value: unknown): value is ApplicationHttpJobBinding {
  return typeof value === 'function'
    && Reflect.get(value, 'kind') === 'applicationJob'
    && typeof Reflect.get(value, 'id') === 'string';
}

function isApplicationHttpWorkflowBinding(
  value: unknown,
): value is ApplicationHttpWorkflowBinding {
  return typeof value === 'function'
    && (
      Reflect.get(value, 'kind') === 'applicationTask'
      || Reflect.get(value, 'kind') === 'applicationWorkflow'
    );
}

function applicationHttpSignalBindings(
  dependencies: ExpandedApplicationCallbackDependencies,
): Readonly<Record<string, { readonly id: string }>> {
  // `Signal.decide(...)` captures the function at `Signal.decide`; the route binds the whole handle at its root.
  return Object.fromEntries(Object.entries(dependencies.bindings).flatMap(([identifier, value]) => {
    const id = /^generatedCall\d+$/u.test(identifier) ? undefined : applicationSignalIdentityOf(value);
    if (!id || Reflect.get(value ?? {}, 'signalKind') === 'applicationSignal') return [];
    const root = identifier.split('.').slice(0, -1).join('.');
    return root ? [[root, { id }] as const] : [];
  }));
}

function applicationHttpInjectedIdentifiers(
  bindings: Readonly<Record<string, ApplicationHttpWorkflowBinding>>,
  jobs: Readonly<Record<string, ApplicationHttpJobBinding>>,
  feeds: Readonly<Record<string, { readonly id: string }>>,
  providers: ExpandedApplicationCallbackDependencies['providerBindings'],
): readonly string[] {
  // Workers inject these operations from the selected private runtime.
  const privateOperations = providers
    .filter(binding => binding.privateRuntime && binding.operation)
    .map(binding => binding.identifier);
  return [...Object.keys(bindings), ...Object.keys(jobs), ...Object.keys(feeds), ...privateOperations]
    .flatMap((identifier) => [identifier, identifier.split('.')[0] ?? identifier])
    .filter(
      (identifier, index, identifiers) =>
        identifier.length > 0 && identifiers.indexOf(identifier) === index,
    );
}

function applyWebhookOperationAuthority<TInput, TOutput>(
  operation: ApplicationOperation<TInput, TOutput>,
): void {
  operation.public();
}

function normalizeApplicationHttpOperationReplacement(
  label: string,
  replaces: ApplicationOperationReplacement | undefined,
): ApplicationOperationReplacement | undefined {
  if (replaces === undefined) return undefined;
  if (!replaces || typeof replaces !== 'object' || Array.isArray(replaces)) {
    throw new Error(`${label}.replaces must be an object with { operationId, compatible, migration? }.`);
  }
  const operationId = replaces.operationId;
  if (typeof operationId !== 'string' || !operationId.startsWith('archimancy://') || operationId.trim() !== operationId) {
    throw new Error(`${label}.replaces.operationId must be a canonical archimancy:// operation identity.`);
  }
  if (typeof replaces.compatible !== 'boolean') {
    throw new Error(`${label}.replaces.compatible must be a boolean.`);
  }
  if (replaces.migration !== undefined && (typeof replaces.migration !== 'string' || !replaces.migration.trim())) {
    throw new Error(`${label}.replaces.migration must be a non-empty string when provided.`);
  }
  return Object.freeze({
    operationId,
    compatible: replaces.compatible,
    ...(replaces.migration !== undefined ? { migration: replaces.migration } : {}),
  });
}

function assertApplicationHttpRoute(
  server: string,
  name: string,
  path: string,
  ids: ReadonlySet<string>,
): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(
      `app.http(${JSON.stringify(server)}).post(...) route name ${JSON.stringify(name)} must be a stable identifier.`,
    );
  }
  if (ids.has(name)) {
    throw new Error(
      `app.http(${JSON.stringify(server)}) route ${JSON.stringify(name)} is already declared.`,
    );
  }
  if (!path.startsWith('/')) {
    throw new Error(
      `app.http(${JSON.stringify(server)}) route ${JSON.stringify(name)} path must begin with '/'.`,
    );
  }
}
