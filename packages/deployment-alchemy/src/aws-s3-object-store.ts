import { fromIni } from "@aws-sdk/credential-providers";
import * as s3 from "@distilled.cloud/aws/s3";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { type ApplicationAwsCredentialProvider, type ApplicationAwsNativeProviderOptions, applicationAwsNativeAuthority } from "./aws-native-resources.js";
import { applicationAwsCallerAccount } from "./aws-platform-deployment.js";
import type { ApplicationObjectStore } from "./object-store.js";
import { type ApplicationAlchemyRemoteState, applicationObjectStoreRemoteState } from "./remote-state.js";

export interface ApplicationAwsS3StateOptions {
  /** An existing bucket; it must have versioning enabled and encryption at rest. It is never created or reconfigured here. */
  readonly bucket: string;
  /** The key prefix of this deployment's state: one per product and environment. */
  readonly prefix: string;
  readonly breakLock?: { readonly owner: string };
  readonly report?: (line: string) => void;
}

/**
 * Alchemy state and its writer lock in S3, under the same explicit AWS
 * authority as the native providers. Constructing it calls no cloud API; the
 * bucket is checked once, before the first read or write.
 */
export function applicationAwsS3RemoteState(
  authority: ApplicationAwsNativeProviderOptions | (() => Promise<ApplicationAwsNativeProviderOptions>),
  options: ApplicationAwsS3StateOptions,
): ApplicationAlchemyRemoteState {
  return applicationObjectStoreRemoteState({
    store: createApplicationAwsS3ObjectStore(authority, options.bucket),
    prefix: options.prefix,
    description: `s3://${options.bucket}/${options.prefix.replace(/^\/+|\/+$/g, "")}`,
    ...(options.breakLock ? { breakLock: options.breakLock } : {}),
    ...(options.report ? { report: options.report } : {}),
  });
}

export interface ApplicationAwsS3ProfileStateOptions extends ApplicationAwsS3StateOptions {
  /** The AWS CLI profile whose credentials read and write the state. */
  readonly awsProfile: string;
  readonly region: string;
  /** Defaults to the profile's own account, looked up once with STS. */
  readonly accountId?: string;
  readonly endpoint?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Defaults to the AWS SDK's `fromIni({ profile })`. */
  readonly credentials?: (profile: string) => ApplicationAwsCredentialProvider;
}

/** {@link applicationAwsS3RemoteState} for a deploy that has only an AWS profile and a region. */
export function applicationAwsS3RemoteStateForProfile(options: ApplicationAwsS3ProfileStateOptions): ApplicationAlchemyRemoteState {
  return applicationAwsS3RemoteState(async () => {
    const base: ApplicationAwsNativeProviderOptions = {
      accountId: options.accountId ?? "",
      region: options.region,
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      ...(options.environment ? { environment: options.environment } : {}),
      credentials: (options.credentials ?? ((profile: string) => fromIni({ profile })))(options.awsProfile),
    };
    return options.accountId ? base : { ...base, accountId: await applicationAwsCallerAccount(base) };
  }, options);
}

/** S3 as an {@link ApplicationObjectStore}: conditional puts use `If-None-Match` and `If-Match`. Writes carry no encryption header, so the bucket's own default (for example a platform KMS key) applies; the bucket is verified to have one. */
export function createApplicationAwsS3ObjectStore(
  authority: ApplicationAwsNativeProviderOptions | (() => Promise<ApplicationAwsNativeProviderOptions>),
  bucket: string,
): ApplicationObjectStore {
  let layer: Promise<Layer.Layer<never>> | undefined;
  const resolveLayer = () => layer ??= Promise.resolve(typeof authority === "function" ? authority() : authority).then(
    // typecast: the authority layer supplies the credentials and region every S3 call signs with, and the fetch client.
    (resolved) => Layer.mergeAll(applicationAwsNativeAuthority(resolved), FetchHttpClient.layer) as never as Layer.Layer<never>,
    (cause: unknown) => { layer = undefined; throw cause; },
  );
  const run = async <A>(effect: Effect.Effect<A, unknown, unknown>) =>
    // typecast: once the authority layer is provided no requirement remains; only the failure channel is erased.
    Effect.runPromise(effect.pipe(Effect.provide(await resolveLayer())) as Effect.Effect<A>);
  let verified: Promise<void> | undefined;
  const verifyBucket = () => verified ??= run(Effect.gen(function* () {
    yield* s3.headBucket({ Bucket: bucket });
    const versioning = yield* s3.getBucketVersioning({ Bucket: bucket });
    if (versioning.Status !== "Enabled") {
      return yield* Effect.fail(new Error(`STATE_BUCKET_NOT_VERSIONED: bucket ${bucket} must have versioning enabled before it holds deployment state; enable it and retry. Nothing was changed.`));
    }
    const encryption = yield* s3.getBucketEncryption({ Bucket: bucket });
    if (!encryption.ServerSideEncryptionConfiguration?.Rules?.length) {
      return yield* Effect.fail(new Error(`STATE_BUCKET_NOT_ENCRYPTED: bucket ${bucket} must have default encryption before it holds deployment state; enable it and retry. Nothing was changed.`));
    }
  })).catch((cause: unknown) => { verified = undefined; throw cause; });
  const guarded = async <A>(operation: () => Promise<A>): Promise<A> => { await verifyBucket(); return operation(); };
  return {
    get: (key) => guarded(() => run(s3.getObject({ Bucket: bucket, Key: key }).pipe(
      Effect.flatMap((result) => result.Body === undefined
        ? Effect.succeed(undefined)
        : Stream.mkString(Stream.decodeText(result.Body)).pipe(Effect.map((text) => ({ text, version: result.ETag ?? "" })))),
      Effect.catchTag("NoSuchKey", () => Effect.succeed(undefined)),
    ))),
    put: (key, text, condition) => guarded(() => run(s3.putObject({
      Bucket: bucket,
      Key: key,
      Body: text,
      ContentType: "application/json",
      ...(condition === undefined ? {} : "absent" in condition ? { IfNoneMatch: "*" } : { IfMatch: condition.version }),
    }).pipe(
      // typecast: the success branch is widened so the precondition branch can yield undefined.
      Effect.map((result) => ({ version: result.ETag ?? "" }) as { readonly version: string } | undefined),
      // 412 means the condition did not hold; 409 means a concurrent conditional write won.
      Effect.catchTag(["PreconditionFailed", "ConditionalRequestConflict"], () => Effect.succeed(undefined)),
    ))),
    delete: (key) => guarded(() => run(s3.deleteObject({ Bucket: bucket, Key: key }).pipe(Effect.asVoid))),
    list: (prefix) => guarded(() => run(s3.listObjectsV2.pages({ Bucket: bucket, Prefix: prefix }).pipe(
      Stream.flatMap((page) => Stream.fromIterable(page.Contents ?? [])),
      Stream.map((object) => object.Key),
      Stream.filter((key): key is string => key !== undefined),
      Stream.runCollect,
      Effect.map((keys) => [...keys].sort()),
    ))),
  };
}
