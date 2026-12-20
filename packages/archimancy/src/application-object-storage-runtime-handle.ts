import type { ApplicationObjectStoreNode } from "@archimancy/core";
import {
	type ApplicationCdnInvalidationResult,
	applicationObjectPublicationCdnPath,
	invalidateApplicationObjectPublication,
	resolveApplicationCdnAssetUrl,
} from "./application-cdn.js";
import type {
	ApplicationObjectMetadata,
	ApplicationObjectPutRequest,
	ApplicationObjectReference,
	ApplicationSignedObjectIntent,
	ApplicationVerifiedObjectRead,
} from "./application-object-storage-runtime-contract.js";
import {
	type ApplicationObjectStorageRuntimeIdentity,
	applicationObjectStorageRuntime,
} from "./application-object-storage-runtime-resolver.js";

export type ApplicationObjectStoreRuntimeContract = Pick<
	ApplicationObjectStoreNode,
	| "name"
	| "objectMode"
	| "maxObjectBytes"
	| "contentTypes"
	| "browserAccess"
	| "deletion"
	| "compression"
	| "retention"
	| "publicationPath"
>;

export interface ApplicationObjectStoreRuntimeHandle {
	put(request: ApplicationObjectPutRequest): Promise<ApplicationObjectReference>;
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
	/**
	 * Signs a read of one object. `ttlSeconds` asks for a shorter link than the
	 * store's `browser.ttlSeconds`, which is the longest a link may live.
	 */
	signDownload(request: { readonly key: string; readonly ttlSeconds?: number }): Promise<ApplicationSignedObjectIntent>;
	/**
	 * Builds the public URL for a published object in this store. Uses the store's
	 * declared `publicationPath` (e.g. `'/images/<id>'`) when configured, or falls
	 * back to `<basePath>/objects/<store>/publications/<id>`.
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
	 * Safe no-op in local dev and non-blocking on transient CDN errors.
	 */
	revokePublication(
		publicationId: string,
		options?: {
			readonly basePath?: string;
			readonly onInvalidationError?: (error: unknown, path: string) => void;
		},
	): Promise<ApplicationCdnInvalidationResult>;
}

/**
 * Rehydrates the bounded authored object-store surface inside generated
 * workers without importing application authoring or deployment providers.
 */
export function createApplicationObjectStoreRuntimeHandle(
	contract: ApplicationObjectStoreRuntimeContract,
): ApplicationObjectStoreRuntimeHandle {
	const identity: ApplicationObjectStorageRuntimeIdentity = Object.freeze({
		kind: "applicationObjectStore",
		name: contract.name,
		...(contract.compression ? { compression: contract.compression } : {}),
		...(contract.retention ? { retention: contract.retention } : {}),
	});
	const runtime = () => applicationObjectStorageRuntime(identity);
	const assertKey = (key: string) => {
		if (!key || key.startsWith("/") || key.includes("..") || key.length > 1_024) {
			throw new Error(`Application object store ${contract.name} received an unsafe object key.`);
		}
	};
	const assertContentType = (contentType: string) => {
		const normalized = contentType.trim().toLowerCase();
		if (!contract.contentTypes.includes(normalized)) {
			throw new Error(`Application object store ${contract.name} does not allow ${contentType}.`);
		}
		return normalized;
	};
	const handle: ApplicationObjectStoreRuntimeHandle = {
		async put(request) {
			assertKey(request.key);
			const contentType = assertContentType(request.contentType);
			const size = typeof request.body === "string"
				? new TextEncoder().encode(request.body).byteLength
				: request.body.byteLength;
			if (size > contract.maxObjectBytes) {
				throw new Error(`Application object store ${contract.name} object ${request.key} exceeds the ${contract.maxObjectBytes}-byte limit.`);
			}
			return runtime().put({
				...request,
				contentType,
				...(contract.objectMode === "immutable" ? { ifAbsent: true } : {}),
			});
		},
		async get(key) {
			assertKey(key);
			return runtime().get(key);
		},
		async readVerified(expected, signal) {
			assertKey(expected.key);
			const selected = runtime();
			if (!selected.readVerified) {
				throw new Error(`Application object store ${contract.name} provider cannot verify object reads.`);
			}
			return selected.readVerified(expected, signal);
		},
		async head(key) {
			assertKey(key);
			return runtime().head(key);
		},
		async delete(key, options) {
			assertKey(key);
			if (contract.deletion === "retained") {
				throw new Error(
					`Application object store ${contract.name} retains objects and does not grant deletion.`,
				);
			}
			return runtime().delete(key, options);
		},
		async signUpload(request) {
			assertKey(request.key);
			const contentType = assertContentType(request.contentType);
			if (contract.browserAccess.upload !== "signed") {
				throw new Error(`Application object store ${contract.name} does not allow signed browser uploads.`);
			}
			if (!Number.isSafeInteger(request.size) || request.size < 1 || request.size > contract.maxObjectBytes) {
				throw new Error(`Application object store ${contract.name} upload size must be between 1 and ${contract.maxObjectBytes} bytes.`);
			}
			return runtime().signUpload({
				...request,
				contentType,
				sha256: normalizeSha256(request.sha256, `Application object store ${contract.name} upload`),
				ttlSeconds: contract.browserAccess.ttlSeconds,
			});
		},
		async signDownload(request) {
			assertKey(request.key);
			if (contract.browserAccess.download !== "signed") {
				throw new Error(`Application object store ${contract.name} does not allow signed browser downloads.`);
			}
			const longest = contract.browserAccess.ttlSeconds;
			const ttlSeconds = request.ttlSeconds ?? longest;
			if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > longest) {
				throw new Error(`Application object store ${contract.name} download links live between 1 and ${longest} seconds.`);
			}
			return runtime().signDownload({ key: request.key, ttlSeconds });
		},
		getPublishedObjectUrl(publicationId, options) {
			const path = applicationObjectPublicationCdnPath(
				contract.name,
				publicationId,
				options?.basePath,
				contract.publicationPath,
			);
			return resolveApplicationCdnAssetUrl(path, options?.publicOrigin);
		},
		revokePublication(publicationId, options) {
			return invalidateApplicationObjectPublication({
				store: contract.name,
				publicationId,
				...(contract.publicationPath ? { publicationPath: contract.publicationPath } : {}),
				...(options?.basePath ? { basePath: options.basePath } : {}),
				...(options?.onInvalidationError ? { onError: options.onInvalidationError } : {}),
			});
		},
	};
	return Object.freeze(handle);
}

function normalizeSha256(value: string, label: string): string {
	const normalized = value.trim().replace(/^sha256:/iu, "").toLowerCase();
	if (!/^[a-f0-9]{64}$/u.test(normalized))
		throw new Error(`${label} requires a SHA-256 checksum.`);
	return normalized;
}
