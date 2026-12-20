/** Handler-safe object-storage value and provider contracts. */

export type ApplicationObjectCompression = "none" | "zstd";

export interface ApplicationObjectRetentionPolicy {
	/** Expire objects automatically after this many days via bucket lifecycle rules. */
	readonly expireAfterDays: number;
}

export interface ApplicationObjectReference {
	readonly store: string;
	readonly key: string;
	/** Logical (uncompressed) byte length of the object payload. */
	readonly size: number;
	readonly contentType: string;
	/** SHA-256 hex digest of the logical (uncompressed) payload bytes, never an unverified caller claim. */
	readonly sha256: string;
	readonly etag?: string;
	readonly version?: string;
	/** Transparent storage compression applied on the wire, when enabled. */
	readonly compression?: ApplicationObjectCompression;
	/** Stored (compressed) byte length on the backing store when transparent compression is active. */
	readonly storedSize?: number;
}

export interface ApplicationObjectMetadata extends ApplicationObjectReference {
	readonly updatedAt?: string;
	readonly custom?: Readonly<Record<string, string>>;
}

export type ApplicationVerifiedObjectRead = Pick<ApplicationObjectReference, 'key' | 'size' | 'contentType' | 'sha256'>;

/** A current, server-owned authorization for one published representation. */
export interface ApplicationObjectPublicationGrant extends ApplicationVerifiedObjectRead {
	readonly publicationId: string;
	readonly revision: string;
	readonly audience: 'public' | 'private';
	/** When true, browsers and CDNs may cache a public representation as immutable. */
	readonly immutable?: boolean;
}

export interface ApplicationSignedObjectIntent {
	readonly method: "GET" | "PUT";
	readonly url: string;
	readonly expiresAt: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly object: { readonly store: string; readonly key: string };
}

export interface ApplicationObjectPutRequest {
	readonly key: string;
	readonly body: Uint8Array | string;
	readonly contentType: string;
	readonly sha256?: string;
	readonly metadata?: Readonly<Record<string, string>>;
	readonly ifAbsent?: boolean;
}

export interface ApplicationObjectStorageRuntime {
	put(request: ApplicationObjectPutRequest): Promise<ApplicationObjectReference>;
	get(key: string): Promise<Uint8Array | undefined>;
	/** Verifies the media type, byte count and digest while reading at most the expected size. */
	readVerified?(expected: ApplicationVerifiedObjectRead, signal?: AbortSignal): Promise<Uint8Array | undefined>;
	/** Returns content-verified metadata; rejects when the provider cannot establish integrity. */
	head(key: string): Promise<ApplicationObjectMetadata | undefined>;
	delete(key: string, options?: { readonly ifVersion?: string }): Promise<void>;
	signUpload(request: {
		readonly key: string;
		readonly contentType: string;
		readonly size: number;
		readonly sha256: string;
		readonly ttlSeconds: number;
	}): Promise<ApplicationSignedObjectIntent>;
	signDownload(request: {
		readonly key: string;
		readonly ttlSeconds: number;
	}): Promise<ApplicationSignedObjectIntent>;
}
