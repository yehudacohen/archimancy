// typecast-file-boundary: Distilled AWS and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import * as eks from "@distilled.cloud/aws/eks";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";

export interface ApplicationAwsEksNodeAccessEntryProps {
  readonly clusterName: string;
  /** The node role, e.g. the role Karpenter's nodes run as. */
  readonly principalArn: string;
  /** A node entry type: EC2_LINUX, EC2_WINDOWS or FARGATE_LINUX. */
  readonly type: string;
  readonly tags?: Readonly<Record<string, string>>;
}

export interface ApplicationAwsEksNodeAccessEntryState {
  readonly clusterName: string;
  readonly principalArn: string;
  readonly type: string;
  readonly accessEntryArn: string;
}

type ApplicationAwsEksNodeAccessEntryResource = AlchemyResource<
  "Archimancy.AWS.EKS.NodeAccessEntry",
  ApplicationAwsEksNodeAccessEntryProps,
  ApplicationAwsEksNodeAccessEntryState
>;

/**
 * An EKS access entry for a node role. Alchemy's AccessEntry reads the
 * entry's access policies on every read, and EKS refuses that call for any
 * type but STANDARD, so a node entry could be created but never read or
 * recovered. Node entries carry no policies; this resource only creates,
 * reads and deletes the entry.
 */
export const ApplicationAwsEksNodeAccessEntry = Resource<ApplicationAwsEksNodeAccessEntryResource>(
  "Archimancy.AWS.EKS.NodeAccessEntry",
);

/** The EKS calls a node entry makes; the provider passes EKS's own, tests a fake. */
export interface ApplicationAwsEksNodeAccessApi<R = never> {
  /** The entry's ARN, or undefined when the cluster has no entry for the principal. */
  readonly describe: (clusterName: string, principalArn: string) => Effect.Effect<string | undefined, unknown, R>;
  /** Creates the entry; succeeds if it already exists. */
  readonly create: (props: ApplicationAwsEksNodeAccessEntryProps) => Effect.Effect<void, unknown, R>;
  /** Deletes the entry; succeeds if it is already gone. */
  readonly delete: (clusterName: string, principalArn: string) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsEksNodeAccessEntry = <R>(
  api: ApplicationAwsEksNodeAccessApi<R>,
  props: ApplicationAwsEksNodeAccessEntryProps,
): Effect.Effect<ApplicationAwsEksNodeAccessEntryState, unknown, R> => Effect.gen(function* () {
  let accessEntryArn = yield* api.describe(props.clusterName, props.principalArn);
  if (accessEntryArn === undefined) {
    yield* api.create(props);
    accessEntryArn = yield* api.describe(props.clusterName, props.principalArn);
  }
  if (accessEntryArn === undefined) {
    return yield* Effect.fail(new Error(`EKS access entry for ${props.principalArn} could not be read after creation.`));
  }
  return { clusterName: props.clusterName, principalArn: props.principalArn, type: props.type, accessEntryArn };
});

export const readApplicationAwsEksNodeAccessEntry = <R>(
  api: ApplicationAwsEksNodeAccessApi<R>,
  props: Pick<ApplicationAwsEksNodeAccessEntryProps, "clusterName" | "principalArn" | "type">,
): Effect.Effect<ApplicationAwsEksNodeAccessEntryState | undefined, unknown, R> => Effect.gen(function* () {
  if (typeof props.clusterName !== "string" || typeof props.principalArn !== "string") return undefined;
  const accessEntryArn = yield* api.describe(props.clusterName, props.principalArn);
  return accessEntryArn === undefined ? undefined : { clusterName: props.clusterName, principalArn: props.principalArn, type: props.type, accessEntryArn };
});

type EksRequirements = Effect.Services<ReturnType<typeof eks.describeAccessEntry>>;

const eksNodeAccessApi: ApplicationAwsEksNodeAccessApi<EksRequirements> = {
  describe: (clusterName, principalArn) => eks.describeAccessEntry({ clusterName, principalArn }).pipe(
    Effect.map((response) => response.accessEntry?.accessEntryArn),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
  ),
  create: (props) => eks.createAccessEntry({
    clusterName: props.clusterName,
    principalArn: props.principalArn,
    type: props.type,
    ...(props.tags ? { tags: { ...props.tags } } : {}),
  }).pipe(
    Effect.asVoid,
    Effect.catchTag("ResourceInUseException", () => Effect.void),
  ),
  delete: (clusterName, principalArn) => eks.deleteAccessEntry({ clusterName, principalArn }).pipe(
    Effect.asVoid,
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
  ),
};

export function applicationAwsEksNodeAccessEntryProvider() {
  return Provider.succeed(ApplicationAwsEksNodeAccessEntry, {
    version: 1,
    list: () => Effect.succeed([]),
    // typecast: EKS errors surface to Alchemy as defects of the apply.
    read: ({ olds, output }) => readApplicationAwsEksNodeAccessEntry(eksNodeAccessApi, output ?? olds).pipe(Effect.orDie) as never,
    reconcile: ({ news }) => reconcileApplicationAwsEksNodeAccessEntry(eksNodeAccessApi, news).pipe(Effect.orDie) as never,
    delete: ({ output }) => eksNodeAccessApi.delete(output.clusterName, output.principalArn).pipe(Effect.orDie) as never,
  });
}
