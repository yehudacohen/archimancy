// typecast-file-boundary: Distilled AWS S3 Tables and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import * as s3tables from "@distilled.cloud/aws/s3tables";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";

export interface ApplicationAwsS3TableBucketUnreferencedFileRemoval {
  readonly unreferencedDays: number;
  readonly noncurrentDays: number;
}

export interface ApplicationAwsS3TableBucketProps {
  /** Physical S3 Tables bucket name (3-63 lowercase letters, digits, or hyphens). */
  readonly tableBucketName: string;
  /** Optional KMS CMK ARN used for SSE-KMS encryption; defaults to AES256 when omitted. */
  readonly encryptionKeyArn?: string;
  /** Optional Iceberg unreferenced file removal maintenance configuration. */
  readonly unreferencedFileRemoval?: ApplicationAwsS3TableBucketUnreferencedFileRemoval;
  /** Retained platform table buckets never delete unless explicitly forced. */
  readonly forceDestroy?: boolean;
  /** Resource tags applied on creation. */
  readonly tags?: Readonly<Record<string, string>>;
}

export interface ApplicationAwsS3TableBucketState {
  readonly tableBucketName: string;
  readonly tableBucketArn: string;
  readonly encryptionKeyArn?: string;
  readonly unreferencedFileRemoval?: ApplicationAwsS3TableBucketUnreferencedFileRemoval;
}

type ApplicationAwsS3TableBucketResource = AlchemyResource<
  "Archimancy.AWS.S3Tables.TableBucket",
  ApplicationAwsS3TableBucketProps,
  ApplicationAwsS3TableBucketState
>;

/**
 * Retained AWS S3 Tables bucket for columnar Apache Iceberg lakehouse tables.
 * Adopts an existing table bucket of the same name idempotently and enforces
 * the configured KMS (or AES256) encryption configuration.
 */
export const ApplicationAwsS3TableBucket = Resource<ApplicationAwsS3TableBucketResource>(
  "Archimancy.AWS.S3Tables.TableBucket",
);

/** The S3 Tables operations the provider calls; production passes Distilled AWS, tests pass a fake. */
export interface ApplicationAwsS3TableBucketApi<R = never> {
  readonly findByName: (name: string) => Effect.Effect<{ readonly arn: string; readonly name: string } | undefined, unknown, R>;
  readonly create: (input: {
    readonly name: string;
    readonly encryptionKeyArn?: string;
    readonly tags?: Readonly<Record<string, string>>;
  }) => Effect.Effect<{ readonly arn: string }, unknown, R>;
  readonly putEncryption: (input: {
    readonly arn: string;
    readonly encryptionKeyArn?: string;
  }) => Effect.Effect<void, unknown, R>;
  readonly putMaintenance?: (input: {
    readonly arn: string;
    readonly unreferencedFileRemoval: ApplicationAwsS3TableBucketUnreferencedFileRemoval;
  }) => Effect.Effect<void, unknown, R>;
  readonly remove: (arn: string) => Effect.Effect<void, unknown, R>;
}

/**
 * Creates or adopts an AWS S3 Tables bucket, enforces its encryption
 * configuration (SSE-KMS with the retained platform key or AES256), and
 * applies Iceberg unreferenced file removal maintenance when configured.
 */
export const reconcileApplicationAwsS3TableBucket = <R>(
  api: ApplicationAwsS3TableBucketApi<R>,
  props: ApplicationAwsS3TableBucketProps,
): Effect.Effect<ApplicationAwsS3TableBucketState, unknown, R> => Effect.gen(function* () {
  const existing = yield* api.findByName(props.tableBucketName);
  let tableBucketArn: string;
  if (existing) {
    yield* api.putEncryption({
      arn: existing.arn,
      ...(props.encryptionKeyArn ? { encryptionKeyArn: props.encryptionKeyArn } : {}),
    });
    tableBucketArn = existing.arn;
  } else {
    const created = yield* api.create({
      name: props.tableBucketName,
      ...(props.encryptionKeyArn ? { encryptionKeyArn: props.encryptionKeyArn } : {}),
      ...(props.tags ? { tags: props.tags } : {}),
    });
    tableBucketArn = created.arn;
  }
  if (props.unreferencedFileRemoval && api.putMaintenance) {
    yield* api.putMaintenance({
      arn: tableBucketArn,
      unreferencedFileRemoval: props.unreferencedFileRemoval,
    });
  }
  return {
    tableBucketName: props.tableBucketName,
    tableBucketArn,
    ...(props.encryptionKeyArn ? { encryptionKeyArn: props.encryptionKeyArn } : {}),
    ...(props.unreferencedFileRemoval ? { unreferencedFileRemoval: props.unreferencedFileRemoval } : {}),
  };
});

/**
 * Deletes an S3 Tables bucket only when `forceDestroy` is explicitly true;
 * retained table buckets survive normal platform teardown.
 */
export const deleteApplicationAwsS3TableBucket = <R>(
  api: ApplicationAwsS3TableBucketApi<R>,
  state: ApplicationAwsS3TableBucketState,
  props?: ApplicationAwsS3TableBucketProps,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (props?.forceDestroy !== true) return;
  yield* api.remove(state.tableBucketArn);
});

type S3TablesRequirements = Effect.Services<ReturnType<typeof s3tables.createTableBucket>>;

function encryptionConfigurationFor(encryptionKeyArn?: string): s3tables.EncryptionConfiguration {
  return encryptionKeyArn
    ? { sseAlgorithm: "aws:kms", kmsKeyArn: encryptionKeyArn }
    : { sseAlgorithm: "AES256" };
}

const s3TablesBucketApi: ApplicationAwsS3TableBucketApi<S3TablesRequirements> = {
  findByName: (name) => Effect.gen(function* () {
    let continuationToken: string | undefined;
    while (true) {
      const response = yield* s3tables.listTableBuckets({
        prefix: name,
        ...(continuationToken ? { continuationToken } : {}),
      });
      const match = response.tableBuckets.find((bucket) => bucket.name === name);
      if (match) return { arn: match.arn, name: match.name };
      if (!response.continuationToken) return undefined;
      continuationToken = response.continuationToken;
    }
  }),
  create: ({ name, encryptionKeyArn, tags }) => s3tables.createTableBucket({
    name,
    encryptionConfiguration: encryptionConfigurationFor(encryptionKeyArn),
    ...(tags ? { tags: { ...tags } } : {}),
  }).pipe(Effect.map((response) => ({ arn: response.arn }))),
  putEncryption: ({ arn, encryptionKeyArn }) => s3tables.putTableBucketEncryption({
    tableBucketARN: arn,
    encryptionConfiguration: encryptionConfigurationFor(encryptionKeyArn),
  }).pipe(Effect.asVoid),
  putMaintenance: ({ arn, unreferencedFileRemoval }) => s3tables.putTableBucketMaintenanceConfiguration({
    tableBucketARN: arn,
    type: "icebergUnreferencedFileRemoval",
    value: {
      status: "enabled",
      settings: {
        icebergUnreferencedFileRemoval: {
          unreferencedDays: unreferencedFileRemoval.unreferencedDays,
          nonCurrentDays: unreferencedFileRemoval.noncurrentDays,
        },
      },
    },
  }).pipe(Effect.asVoid),
  remove: (arn) => s3tables.deleteTableBucket({ tableBucketARN: arn }).pipe(
    Effect.asVoid,
    Effect.catchTag("NotFoundException", () => Effect.void),
  ),
};

export function applicationAwsS3TableBucketProvider() {
  return Provider.succeed(ApplicationAwsS3TableBucket, {
    version: 1,
    list: () => Effect.succeed([]),
    read: ({ output }) => Effect.succeed(output),
    // typecast: S3 Tables API errors surface to Alchemy as defects of the apply.
    reconcile: ({ news }) => reconcileApplicationAwsS3TableBucket(s3TablesBucketApi, news).pipe(Effect.orDie) as never,
    delete: ({ output, olds }) => deleteApplicationAwsS3TableBucket(s3TablesBucketApi, output, olds).pipe(Effect.orDie) as never,
  });
}
