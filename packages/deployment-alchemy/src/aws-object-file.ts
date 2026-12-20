import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import * as s3 from "@distilled.cloud/aws/s3";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { applicationAwsNativeAuthority } from "./aws-native-resources.js";

/** Whole-object reads and writes in one S3 bucket, for small framework artifacts (tens of MB), not product data. */
export interface ApplicationAwsObjectFiles {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
}

/**
 * Objects in `bucket`, owned by `accountId`, with the standard credential chain (environment, the named profile in
 * AWS_PROFILE, or the container's pod identity), so a workstation and a cloud job read the same objects.
 */
export function applicationAwsObjectFiles(input: { readonly accountId: string; readonly region: string; readonly bucket: string }): ApplicationAwsObjectFiles {
  const layer = Layer.mergeAll(applicationAwsNativeAuthority({ accountId: input.accountId, region: input.region,
    credentials: fromNodeProviderChain() }), FetchHttpClient.layer);
  const target = { Bucket: input.bucket, ExpectedBucketOwner: input.accountId };
  return {
    get: (key) => Effect.runPromise(Effect.gen(function* () {
      const object = yield* s3.getObject({ ...target, Key: key }).pipe(Effect.catchTag("NoSuchKey", () => Effect.succeed(undefined)));
      if (!object?.Body) return undefined;
      return new Uint8Array(Buffer.concat(yield* Stream.runCollect(object.Body)));
    }).pipe(Effect.provide(layer), Effect.timeout("10 minutes"))),
    put: (key, body, contentType) => Effect.runPromise(s3.putObject({ ...target, Key: key, Body: body, ContentType: contentType }).pipe(
      Effect.asVoid, Effect.provide(layer), Effect.timeout("10 minutes"))),
  };
}
