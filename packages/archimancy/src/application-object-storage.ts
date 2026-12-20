// typecast-file-boundary: provider implementations are discriminator-checked before being restored to their typed object-storage contracts.

import {
	type ApplicationOperation,
	type ApplicationQueryOperation,
	createApplicationRuntimeOperation,
} from "@archimancy/client";
import {
	type ApplicationObjectStoreNode,
	type ApplicationProviderRef,
	type ApplicationResourceRef,
	type ApplicationTaskObjectOperation,
	normalizeApplicationObjectPublicationPath,
} from "@archimancy/core";
import type { ApplicationCdnInvalidationResult } from "./application-cdn.js";
import type { ApplicationGraphState } from "./application-graph-state.js";
import {
	addApplicationGraphEdge,
	addApplicationGraphNode,
	addApplicationProviderBinding,
	addApplicationProviderRequirement,
} from "./application-graph-state.js";
import type {
	ApplicationObjectCompression,
	ApplicationObjectMetadata,
	ApplicationObjectPublicationGrant,
	ApplicationObjectPutRequest,
	ApplicationObjectReference,
	ApplicationObjectRetentionPolicy,
	ApplicationSignedObjectIntent,
	ApplicationVerifiedObjectRead,
} from "./application-object-storage-runtime-contract.js";
import { createApplicationObjectStoreRuntimeHandle } from "./application-object-storage-runtime-handle.js";
import {
	installApplicationObjectStorageRuntimeResolver,
	setApplicationObjectStorageRuntimeFactory,
} from "./application-object-storage-runtime-resolver.js";
import type {
	ApplicationObjectStorageProvider,
	ApplicationProviderBinding,
	ApplicationProviderState,
} from "./application-providers.js";
import {
	applicationObjectStorageImplementation,
} from "./application-providers.js";
import { applicationTypeKroGraphValue } from "./application-typekro-values.js";

export interface ApplicationObjectStoreOptions {
	/** Installation-derived feature condition. Disabled stores fail closed at the server gateway. */
	readonly enabled?: boolean;
	readonly provider?:
		| ApplicationObjectStorageProvider
		| ApplicationProviderBinding<ApplicationObjectStorageProvider>;
	readonly mode?: "immutable" | "mutable";
	readonly maxObjectBytes: number;
	readonly contentTypes: readonly string[];
	/** A native query on an internal gateway. It resolves the exact grant at read time. */
	readonly publication?: ApplicationQueryOperation<{ publicationId: string }, ApplicationObjectPublicationGrant | null>;
	/**
	 * Optional app-chosen public mount prefix for published objects (for example
	 * `'/images'` or `'/media/catalog'`). Publishes objects at `<publicationPath>/<id>`
	 * instead of a framework-branded route.
	 */
	readonly publicationPath?: string;
	readonly browser?: {
		readonly upload?: "none" | "signed";
		readonly download?:
			| "none"
			| "signed"
			| {
					readonly mode: "signed";
					/**
					 * `owner` requires the server-generated key to belong to the admitted principal.
					 * `authenticated` is for public/read-authorized objects whose opaque keys are
					 * disclosed only through an independently authorized model/query.
					 */
					readonly access: "owner" | "authenticated";
			  };
		readonly ttlSeconds?: number;
	};
	readonly deletion?: "explicit" | "retained";
	/** Transparent storage compression applied by server-side S3 runtimes (`'zstd'` compresses on put and decompresses transparently on read while seamlessly reading uncompressed legacy objects). */
	readonly compression?: ApplicationObjectCompression;
	/** Automatic object expiration policy projected as a prefix-scoped bucket lifecycle rule. */
	readonly retention?: ApplicationObjectRetentionPolicy;
}

export type {
	ApplicationObjectCompression,
	ApplicationObjectMetadata,
	ApplicationObjectPutRequest,
	ApplicationObjectReference,
	ApplicationObjectRetentionPolicy,
	ApplicationObjectStorageRuntime,
	ApplicationSignedObjectIntent,
	ApplicationVerifiedObjectRead,
} from "./application-object-storage-runtime-contract.js";
export type {
	ApplicationObjectStoreRuntimeContract,
	ApplicationObjectStoreRuntimeHandle,
} from "./application-object-storage-runtime-handle.js";
export { createApplicationObjectStoreRuntimeHandle } from "./application-object-storage-runtime-handle.js";

/** Provider-verified metadata plus a short-lived proof suitable for a durable model command. */
export interface ApplicationVerifiedObjectCompletion
	extends ApplicationObjectMetadata {
	/** Stable logical identity derived from the server-generated object key. */
	readonly objectId: string;
	/** HMAC-authenticated, principal-scoped proof; never an object-store credential. */
	readonly receipt: string;
}

export interface ApplicationObjectUploadRequest {
	readonly contentType: string;
	readonly size: number;
	readonly sha256: string;
}

export interface ApplicationObjectUploadCompletionRequest
	extends ApplicationObjectUploadRequest {
	readonly key: string;
}

export interface ApplicationObjectDownloadRequest {
	readonly key: string;
}

export type ApplicationTaskObjectOperationList = readonly [
	ApplicationTaskObjectOperation,
	...ApplicationTaskObjectOperation[],
];

/** A task-local, method-scoped view of an application object store. */
export interface ApplicationTaskObjectStoreBinding<
	TOperations extends ApplicationTaskObjectOperationList = ApplicationTaskObjectOperationList,
> {
	readonly kind: "applicationTaskObjectStore";
	readonly store: ApplicationObjectStoreBinding;
	readonly operations: TOperations;
	readonly credentialsSecret?: ApplicationResourceRef;
	/** Selects a workload-specific Kubernetes Secret for this task binding. */
	usingCredentials(
		secret: ApplicationResourceRef,
	): ApplicationTaskObjectStoreBinding<TOperations>;
}

export interface ApplicationObjectStoreBinding {
	readonly kind: "applicationObjectStore";
	readonly name: string;
	readonly provider: ApplicationObjectStorageProvider;
	readonly mode: "immutable" | "mutable";
	readonly deletion: "explicit" | "retained";
	readonly compression?: ApplicationObjectCompression;
	readonly retention?: ApplicationObjectRetentionPolicy;
	readonly publicationPath?: string;
	readonly maxObjectBytes: number;
	readonly contentTypes: readonly string[];
	readonly browser: {
		readonly upload: "none" | "signed";
		readonly download: "none" | "signed";
		readonly downloadAccess: "owner" | "authenticated";
		readonly ttlSeconds: number;
	};
	/** Restricts the object methods projected into one durable task. */
	allow<const TOperations extends ApplicationTaskObjectOperationList>(
		...operations: TOperations
	): ApplicationTaskObjectStoreBinding<TOperations>;
	/** Browser/SSR-safe authenticated intent; the facade routes it through the application gateway. */
	readonly createUpload: ApplicationOperation<
		ApplicationObjectUploadRequest,
		ApplicationSignedObjectIntent
	>;
	/** Verifies provider-authoritative length, type, and digest before metadata may be committed. */
	readonly completeUpload: ApplicationOperation<
		ApplicationObjectUploadCompletionRequest,
		ApplicationVerifiedObjectCompletion
	>;
	/** Creates a short-lived principal-scoped read intent. */
	readonly createDownload: ApplicationOperation<
		ApplicationObjectDownloadRequest,
		ApplicationSignedObjectIntent
	>;
	put(
		request: ApplicationObjectPutRequest,
	): Promise<ApplicationObjectReference>;
	get(key: string): Promise<Uint8Array | undefined>;
	/**
	 * Reads one object only when its size and SHA-256 match `expected`; returns
	 * undefined otherwise. Fails when the selected provider cannot verify reads.
	 */
	readVerified(expected: ApplicationVerifiedObjectRead, signal?: AbortSignal): Promise<Uint8Array | undefined>;
	head(key: string): Promise<ApplicationObjectMetadata | undefined>;
	delete(key: string, options?: { readonly ifVersion?: string }): Promise<void>;
	signUpload(request: {
		readonly key: string;
		readonly contentType: string;
		readonly size: number;
		readonly sha256: string;
	}): Promise<ApplicationSignedObjectIntent>;
	/** `ttlSeconds` asks for a shorter link than the store's `browser.ttlSeconds`, the longest allowed. */
	signDownload(request: {
		readonly key: string;
		readonly ttlSeconds?: number;
	}): Promise<ApplicationSignedObjectIntent>;
	/**
	 * Builds the public URL for a published object in this store, using
	 * `publicationPath` (e.g. `'/images/<id>'`) when declared.
	 */
	getPublishedObjectUrl(
		publicationId: string,
		options?: {
			readonly publicOrigin?: string;
			readonly basePath?: string;
		},
	): string;
	/**
	 * Notifies the active CDN capability that a public publication grant for this store
	 * was revoked, invalidating its published URL path.
	 */
	revokePublication(
		publicationId: string,
		options?: {
			readonly basePath?: string;
			readonly onInvalidationError?: (error: unknown, path: string) => void;
		},
	): Promise<ApplicationCdnInvalidationResult>;
}

export {
	installApplicationObjectStorageRuntimeResolver,
	setApplicationObjectStorageRuntimeFactory,
};

interface ApplicationObjectStoreState
	extends ApplicationGraphState,
		ApplicationProviderState {}

export function registerApplicationObjectStore(
	state: ApplicationObjectStoreState,
	name: string,
	options: ApplicationObjectStoreOptions,
): ApplicationObjectStoreBinding {
	if (!/^[a-z][a-z0-9-]*$/.test(name))
		throw new Error(
			`Application object store ${JSON.stringify(name)} must be a lowercase DNS-style identifier.`,
		);
	if (
		!Number.isSafeInteger(options.maxObjectBytes) ||
		options.maxObjectBytes < 1
	)
		throw new Error(
			`Application object store ${name} maxObjectBytes must be a positive safe integer.`,
		);
	const contentTypes = [
		...new Set(options.contentTypes.map((value) => value.trim().toLowerCase())),
	];
	if (
		contentTypes.length === 0 ||
		contentTypes.some((value) => !value?.includes("/"))
	)
		throw new Error(
			`Application object store ${name} must declare at least one valid content type.`,
		);
	const provider =
		objectStorageImplementation(options.provider) ??
		objectStorageImplementation(state.providers.objects) ??
		objectStorageImplementation(state.defaults.objects);
	if (!provider)
		throw new Error(
			`Application object store ${name} requires exactly one ObjectStorage provider.`,
		);
	const requestedDownload = options.browser?.download ?? "none";
	if (options.publication && (options.mode === "mutable" || requestedDownload !== "none" || provider.kind !== "s3")) {
		throw new Error(`Application object store ${name} publications require immutable, verified object storage without signed downloads.`);
	}
	if (options.publicationPath !== undefined && !options.publication) {
		throw new Error(`Application object store ${name} publicationPath requires a publication query.`);
	}
	const publicationPath = options.publicationPath !== undefined
		? normalizeApplicationObjectPublicationPath(options.publicationPath)
		: undefined;
	const publicationQuery = options.publication && { nodeId: `query.${options.publication.operation.id}` };
	const browser = {
		upload: options.browser?.upload ?? "none",
		download: requestedDownload === "none" ? "none" : "signed",
		downloadAccess:
			typeof requestedDownload === "object"
				? requestedDownload.access
				: "owner",
		ttlSeconds: options.browser?.ttlSeconds ?? 300,
	} as const;
	if (
		!Number.isSafeInteger(browser.ttlSeconds) ||
		browser.ttlSeconds < 1 ||
		browser.ttlSeconds > 3_600
	)
		throw new Error(
			`Application object store ${name} browser ttlSeconds must be between 1 and 3600.`,
		);
	const compression = options.compression;
	if (
		compression !== undefined &&
		compression !== "none" &&
		compression !== "zstd"
	)
		throw new Error(
			`Application object store ${name} compression must be "none" or "zstd".`,
		);
	const retention = options.retention
		? Object.freeze({ expireAfterDays: options.retention.expireAfterDays })
		: undefined;
	if (
		retention !== undefined &&
		(!Number.isSafeInteger(retention.expireAfterDays) ||
			retention.expireAfterDays < 1 ||
			retention.expireAfterDays > 36_500)
	)
		throw new Error(
			`Application object store ${name} retention.expireAfterDays must be an integer between 1 and 36500.`,
		);
	if (provider.kind === "kubernetes-configmap-objects") {
		const providerLimit = provider.maxObjectBytes ?? 524_288;
		if (options.maxObjectBytes > providerLimit)
			throw new Error(
				`Application object store ${name} requires ${options.maxObjectBytes} bytes, exceeding the ConfigMap provider limit of ${providerLimit}.`,
			);
		if (browser.upload === "signed" || browser.download === "signed")
			throw new Error(
				`Application object store ${name} requires signed browser access, which the bounded ConfigMap provider cannot supply.`,
			);
	}
	const nodeId = `objectStore.${name}`;
	if (state.graphNodes.some((node) => node.id === nodeId))
		throw new Error(`Application object store ${name} is already registered.`);
	const providerRef: ApplicationProviderRef<"ObjectStorage"> = {
		nodeId: "provider.object-storage",
		interface: "ObjectStorage",
	};
	const node: ApplicationObjectStoreNode = {
		id: nodeId,
		kind: "objectStore",
		name,
		stability: "stable",
		...objectStoreEnabled(options.enabled),
		provider: providerRef,
		objectMode: options.mode ?? "immutable",
		maxObjectBytes: options.maxObjectBytes,
		contentTypes,
		browserAccess: browser,
		...(publicationQuery ? { publicationQuery } : {}),
		...(publicationPath ? { publicationPath } : {}),
		integrity: "sha256",
		credentials: "server-only",
		deletion: options.deletion ?? "explicit",
		...(compression ? { compression } : {}),
		...(retention ? { retention } : {}),
	};
	addApplicationGraphNode(state, node);
	if (publicationQuery) addApplicationGraphEdge(state, { from: { nodeId }, to: publicationQuery, relationship: "dependsOn" });
	addApplicationGraphEdge(state, {
		from: providerRef,
		to: { nodeId },
		relationship: "provides",
	});
	const requirement = `object-storage.${name}`;
	addApplicationProviderRequirement(state, {
		id: requirement,
		interface: "ObjectStorage",
		consumer: { nodeId },
		provider: providerRef,
		required: true,
		purpose: "objectStorage",
		diagnostics: {
			missing: `Object store ${name} requires an ObjectStorage provider.`,
			ambiguous: `Object store ${name} has multiple ObjectStorage providers.`,
		},
	});
	addApplicationProviderBinding(state, {
		requirement,
		provider: providerRef,
		generatedResources: [],
		runtime: {
			secretRefs:
				provider.kind === "s3" && 'credentialsSecret' in provider && provider.credentialsSecret
					? [provider.credentialsSecret]
					: [],
		},
		metadataLinks: [],
	});

	const binding: ApplicationObjectStoreBinding = {
		kind: "applicationObjectStore",
		name,
		provider,
		mode: node.objectMode,
		deletion: node.deletion,
		...(node.compression ? { compression: node.compression } : {}),
		...(node.retention ? { retention: node.retention } : {}),
		...(node.publicationPath ? { publicationPath: node.publicationPath } : {}),
		maxObjectBytes: node.maxObjectBytes,
		contentTypes,
		browser,
		allow(...operations) {
			const supported = ["put", "get", "head", "delete"] as const;
			if (operations.length === 0) {
				throw new Error(
					`Application object store ${name} task capabilities must declare at least one operation.`,
				);
			}
			if (new Set(operations).size !== operations.length) {
				throw new Error(
					`Application object store ${name} task capabilities must not repeat operations.`,
				);
			}
			if (operations.some(operation => !supported.includes(operation))) {
				throw new Error(
					`Application object store ${name} received an unsupported task operation.`,
				);
			}
			if (node.deletion === "retained" && operations.includes("delete")) {
				throw new Error(
					`Application object store ${name} retains objects and cannot grant task deletion.`,
				);
			}
			const canonical = supported.filter(operation => operations.includes(operation));
			const taskBinding = (
				credentialsSecret?: ApplicationResourceRef,
			): ApplicationTaskObjectStoreBinding<typeof operations> => Object.freeze({
				kind: "applicationTaskObjectStore",
				store: binding,
				operations: Object.freeze(canonical) as typeof operations,
				...(credentialsSecret
					? { credentialsSecret: Object.freeze({ ...credentialsSecret }) }
					: {}),
				usingCredentials(secret: ApplicationResourceRef) {
					return taskBinding(taskCredentialsSecret(name, secret));
				},
			});
			return taskBinding();
		},
		createUpload: createApplicationRuntimeOperation({
			apiVersion: "archimancy.operation/v1alpha1",
			kind: "applicationOperation",
			id: `${nodeId}.createUpload`,
			model: name,
			name: "createUpload",
			operation: "custom",
			transport: "runtime",
		}),
		completeUpload: createApplicationRuntimeOperation({
			apiVersion: "archimancy.operation/v1alpha1",
			kind: "applicationOperation",
			id: `${nodeId}.completeUpload`,
			model: name,
			name: "completeUpload",
			operation: "custom",
			transport: "runtime",
		}),
		createDownload: createApplicationRuntimeOperation({
			apiVersion: "archimancy.operation/v1alpha1",
			kind: "applicationOperation",
			id: `${nodeId}.createDownload`,
			model: name,
			name: "createDownload",
			operation: "custom",
			transport: "runtime",
		}),
		...createApplicationObjectStoreRuntimeHandle(node),
	};
	return binding;
}

function objectStoreEnabled(
	value: boolean | undefined,
): Pick<ApplicationObjectStoreNode, "enabled"> | Record<string, never> {
	if (value === undefined) return {};
	const normalized = applicationTypeKroGraphValue(value);
	if (
		typeof normalized !== "boolean" &&
		!isSerializedBooleanExpression(normalized)
	) {
		throw new Error(
			"Application object store enabled must be a concrete or installation-derived boolean.",
		);
	}
	return { enabled: normalized };
}

function isSerializedBooleanExpression(
	value: unknown,
): value is `\${${string}}` {
	return typeof value === "string" && /^\$\{.+\}$/.test(value);
}

function taskCredentialsSecret(
	store: string,
	secret: ApplicationResourceRef,
): ApplicationResourceRef {
	const normalized = applicationTypeKroGraphValue(secret);
	const candidate = normalized && typeof normalized === "object" && !Array.isArray(normalized)
		? normalized as Readonly<Record<string, unknown>>
		: undefined;
	const name = candidate?.name;
	const namespace = candidate?.namespace;
	if (
		candidate?.apiVersion !== "v1"
		|| candidate.kind !== "Secret"
		|| typeof name !== "string"
		|| !name.trim()
		|| (namespace !== undefined && (typeof namespace !== "string" || !namespace.trim()))
	) {
		throw new Error(
			`Application object store ${store} task credentials must reference a named v1 Secret.`,
		);
	}
	return Object.freeze({
		apiVersion: "v1",
		kind: "Secret",
		name,
		...(typeof namespace === "string" ? { namespace } : {}),
	});
}

function objectStorageImplementation(
	value: unknown,
): ApplicationObjectStorageProvider | undefined {
	return applicationObjectStorageImplementation(value);
}
