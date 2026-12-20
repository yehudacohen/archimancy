// typecast-file-boundary: Neutral AWS S3 Tables provider test builds a minimal plan fixture.
import type { ApplicationAwsDeploymentPlan } from "@archimancy/deployment-contract";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import {
  applicationAwsNativeResourceDeclarations,
  applicationAwsObjectExpirationLifecycleRules,
} from "../src/aws-native-resources.js";
import {
  type ApplicationAwsS3TableBucketApi,
  deleteApplicationAwsS3TableBucket,
  reconcileApplicationAwsS3TableBucket,
} from "../src/aws-s3-table-bucket.js";

describe("ApplicationAwsS3TableBucket retained S3 Tables provider", () => {
  it("lowers s3tables/table-bucket in AWS native resource declarations", () => {
    const plan: ApplicationAwsDeploymentPlan = {
      apiVersion: "archimancy.awsPlan/v1alpha1",
      application: "neutral",
      environment: "platform",
      region: "us-east-1",
      accountId: "123456789012",
      lifecycleAuthority: "alchemy",
      runtimeAccess: {
        schemaVersion: "archimancy.runtimeAccessPlan/v1alpha1",
        application: "neutral",
        source: "test",
        workloads: [],
        networkBoundaries: [],
        diagnostics: [],
      } as unknown as ApplicationAwsDeploymentPlan["runtimeAccess"],
      resources: [
        {
          id: "retained.encryption-key",
          service: "kms",
          resourceType: "key",
          physicalName: "neutral-key",
          lifecycle: { ownership: "shared", deletion: "retain", adoption: "createOrAdoptExact", tier: "retained" },
          network: "none",
          configuration: {
            enableKeyRotation: true,
            policy: {
              Version: "2012-10-17",
              Statement: [
                {
                  Sid: "EnableAccountRootIAM",
                  Effect: "Allow",
                  Principal: { AWS: "arn:aws:iam::123456789012:root" },
                  Action: ["kms:*"],
                  Resource: "*",
                },
                {
                  Sid: "EnableS3TablesMaintenanceKeyUsage",
                  Effect: "Allow",
                  Principal: { Service: "maintenance.s3tables.amazonaws.com" },
                  Action: ["kms:GenerateDataKey", "kms:Decrypt"],
                  Resource: "*",
                  Condition: {
                    StringLike: {
                      "kms:EncryptionContext:aws:s3:arn": [
                        "arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-history-123456789012",
                        "arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-history-123456789012/*",
                      ],
                    },
                  },
                },
              ],
            },
          },
          outputs: [{ name: "keyArn", sensitivity: "public", persistence: "state" }],
          provenance: { source: "test" },
        },
        {
          id: "retained.table-bucket.history",
          service: "s3tables",
          resourceType: "table-bucket",
          physicalName: "neutral-history-123456789012",
          lifecycle: { ownership: "shared", deletion: "retain", adoption: "createOrAdoptExact", tier: "retained" },
          network: "none",
          configuration: { encryptionKeyResourceId: "retained.encryption-key", forceDestroy: false },
          outputs: [
            { name: "tableBucketName", sensitivity: "public", persistence: "state" },
            { name: "tableBucketArn", sensitivity: "public", persistence: "state" },
          ],
          provenance: { source: "test" },
        },
      ],
      runtimeArtifacts: [],
      runtimeBindings: [],
      edges: [
        { from: "retained.encryption-key", to: "retained.table-bucket.history", relationship: "requiresOutput", output: "keyArn" },
      ],
      diagnostics: [],
      digest: `sha256:${"0".repeat(64)}`,
    };
    const declarations = applicationAwsNativeResourceDeclarations(plan);
    expect(declarations.find((decl) => decl.id === "retained.table-bucket.history")).toMatchObject({
      id: "retained.table-bucket.history",
      planResourceId: "retained.table-bucket.history",
      type: "Archimancy.AWS.S3Tables.TableBucket",
      dependsOn: ["retained.encryption-key"],
    });
  });

  it("creates a KMS-encrypted S3 Tables bucket, adopts an existing bucket idempotently, and retains on delete unless forced", async () => {
    const calls: string[] = [];
    const buckets = new Map<string, string>();
    const kmsArn = "arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555";

    const api: ApplicationAwsS3TableBucketApi = {
      findByName: (name) => Effect.sync(() => {
        calls.push(`find:${name}`);
        const arn = buckets.get(name);
        return arn ? { name, arn } : undefined;
      }),
      create: ({ name, encryptionKeyArn }) => Effect.sync(() => {
        calls.push(`create:${name}:${encryptionKeyArn ?? "AES256"}`);
        const arn = `arn:aws:s3tables:us-east-1:123456789012:bucket/${name}`;
        buckets.set(name, arn);
        return { arn };
      }),
      putEncryption: ({ arn, encryptionKeyArn }) => Effect.sync(() => {
        calls.push(`encrypt:${arn}:${encryptionKeyArn ?? "AES256"}`);
      }),
      remove: (arn) => Effect.sync(() => {
        calls.push(`delete:${arn}`);
        for (const [name, value] of buckets) {
          if (value === arn) buckets.delete(name);
        }
      }),
    };

    const created = await Effect.runPromise(reconcileApplicationAwsS3TableBucket(api, {
      tableBucketName: "shared-history-123456789012",
      encryptionKeyArn: kmsArn,
      forceDestroy: false,
    }));
    expect(created).toEqual({
      tableBucketName: "shared-history-123456789012",
      tableBucketArn: "arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history-123456789012",
      encryptionKeyArn: kmsArn,
    });

    // Second reconcile adopts the existing bucket and enforces KMS encryption
    const adopted = await Effect.runPromise(reconcileApplicationAwsS3TableBucket(api, {
      tableBucketName: "shared-history-123456789012",
      encryptionKeyArn: kmsArn,
      forceDestroy: false,
    }));
    expect(adopted).toEqual(created);
    expect(calls).toEqual([
      "find:shared-history-123456789012",
      `create:shared-history-123456789012:${kmsArn}`,
      "find:shared-history-123456789012",
      `encrypt:arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history-123456789012:${kmsArn}`,
    ]);

    // Retained buckets are NOT deleted during normal teardown
    await Effect.runPromise(deleteApplicationAwsS3TableBucket(api, adopted, {
      tableBucketName: "shared-history-123456789012",
      forceDestroy: false,
    }));
    expect(buckets.has("shared-history-123456789012")).toBe(true);

    // Explicit forceDestroy removes the bucket
    await Effect.runPromise(deleteApplicationAwsS3TableBucket(api, adopted, {
      tableBucketName: "shared-history-123456789012",
      forceDestroy: true,
    }));
    expect(buckets.has("shared-history-123456789012")).toBe(false);
    expect(calls.at(-1)).toBe("delete:arn:aws:s3tables:us-east-1:123456789012:bucket/shared-history-123456789012");
  });

  it("configures icebergUnreferencedFileRemoval maintenance on both create and adopt, and lowers S3 lifecycle expiration rules", async () => {
    const maintenanceCalls: Array<{ readonly arn: string; readonly unreferencedDays: number; readonly noncurrentDays: number }> = [];
    const buckets = new Map<string, string>();
    const api: ApplicationAwsS3TableBucketApi = {
      findByName: (name) => Effect.sync(() => {
        const arn = buckets.get(name);
        return arn ? { name, arn } : undefined;
      }),
      create: ({ name }) => Effect.sync(() => {
        const arn = `arn:aws:s3tables:us-east-1:123456789012:bucket/${name}`;
        buckets.set(name, arn);
        return { arn };
      }),
      putEncryption: () => Effect.void,
      putMaintenance: ({ arn, unreferencedFileRemoval }) => Effect.sync(() => {
        maintenanceCalls.push({ arn, ...unreferencedFileRemoval });
      }),
      remove: () => Effect.void,
    };

    const created = await Effect.runPromise(reconcileApplicationAwsS3TableBucket(api, {
      tableBucketName: "maintained-history-123456789012",
      unreferencedFileRemoval: { unreferencedDays: 3, noncurrentDays: 7 },
      forceDestroy: false,
    }));
    expect(created.unreferencedFileRemoval).toEqual({ unreferencedDays: 3, noncurrentDays: 7 });

    const adopted = await Effect.runPromise(reconcileApplicationAwsS3TableBucket(api, {
      tableBucketName: "maintained-history-123456789012",
      unreferencedFileRemoval: { unreferencedDays: 5, noncurrentDays: 10 },
      forceDestroy: false,
    }));
    expect(adopted.unreferencedFileRemoval).toEqual({ unreferencedDays: 5, noncurrentDays: 10 });
    expect(maintenanceCalls).toEqual([
      { arn: "arn:aws:s3tables:us-east-1:123456789012:bucket/maintained-history-123456789012", unreferencedDays: 3, noncurrentDays: 7 },
      { arn: "arn:aws:s3tables:us-east-1:123456789012:bucket/maintained-history-123456789012", unreferencedDays: 5, noncurrentDays: 10 },
    ]);

    expect(applicationAwsObjectExpirationLifecycleRules([
      {
        id: "expire-staging-raw",
        prefix: "staging/raw/",
        expireAfterDays: 14,
        abortIncompleteMultipartUploadDays: 3,
      },
      {
        id: "expire-all",
        expireAfterDays: 90,
      },
    ])).toEqual([
      {
        ID: "expire-staging-raw",
        Status: "Enabled",
        Filter: { Prefix: "staging/raw/" },
        Expiration: { Days: 14 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 3 },
      },
      {
        ID: "expire-all",
        Status: "Enabled",
        Filter: {},
        Expiration: { Days: 90 },
      },
    ]);
  });
});
