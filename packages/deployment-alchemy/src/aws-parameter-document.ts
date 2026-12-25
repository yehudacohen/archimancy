// typecast-file-boundary: Distilled AWS and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import {
  digestApplicationParameterDocument,
  renderApplicationParameterDocumentPointer,
  resolveApplicationParameterDocument,
  splitApplicationParameterDocument,
} from "@archimancy/deployment-contract";
import { fromIni } from "@aws-sdk/credential-providers";
import * as ssm from "@distilled.cloud/aws/ssm";
import * as AWS from "alchemy/AWS";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { type ApplicationAwsNativeProviderOptions, applicationAwsNativeAuthority } from "./aws-native-resources.js";

export interface ApplicationAwsParameterDocumentProps {
  /** The path the parts are stored under, `<pointer name>/parts`; part `i` is `<path>/<i>`. */
  readonly name: string;
  /** The document text, of any size. */
  readonly document: string;
  readonly tags?: Readonly<Record<string, string>>;
}

export interface ApplicationAwsParameterDocumentState {
  readonly name: string;
  readonly digest: string;
  /** `<path>/<i>:<version>` for each part, in document order. */
  readonly parts: readonly string[];
  /** The `archimancy.parameterDocument/v1` pointer to publish at the pointer name. */
  readonly pointer: string;
}

type ApplicationAwsParameterDocumentResource = AlchemyResource<
  "Archimancy.AWS.SSM.ParameterDocument",
  ApplicationAwsParameterDocumentProps,
  ApplicationAwsParameterDocumentState
>;

/**
 * Publishes a document larger than one SSM parameter holds as standard-tier
 * parts, each pinned by version, and yields the small pointer (part versions
 * and the document's digest) that the pointer parameter publishes. Unchanged
 * parts keep their version, so an unchanged document yields the same pointer.
 */
export const ApplicationAwsParameterDocument = Resource<ApplicationAwsParameterDocumentResource>(
  "Archimancy.AWS.SSM.ParameterDocument",
);

/** The parameter calls the publication makes; the provider passes SSM's own, tests a fake. */
export interface ApplicationAwsParameterStoreApi<R = never> {
  /** The current value and version, or undefined when the parameter does not exist. */
  readonly read: (name: string) => Effect.Effect<{ readonly value: string; readonly version: number } | undefined, unknown, R>;
  /** Writes a standard-tier String parameter, creating it with `tags` or overwriting it; returns the new version. */
  readonly write: (name: string, value: string, tags: Readonly<Record<string, string>>) => Effect.Effect<number, unknown, R>;
  readonly remove: (names: readonly string[]) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsParameterDocument = <R>(
  api: ApplicationAwsParameterStoreApi<R>,
  props: ApplicationAwsParameterDocumentProps,
  previous?: ApplicationAwsParameterDocumentState,
): Effect.Effect<ApplicationAwsParameterDocumentState, unknown, R> => Effect.gen(function* () {
  const parts = splitApplicationParameterDocument(props.document);
  const selectors: string[] = [];
  for (const [index, value] of parts.entries()) {
    const name = `${props.name}/${index + 1}`;
    const current = yield* api.read(name);
    const version = current?.value === value ? current.version : yield* api.write(name, value, props.tags ?? {});
    selectors.push(`${name}:${version}`);
  }
  const kept = new Set(selectors.map(partName));
  const surplus = (previous?.parts ?? []).map(partName).filter(name => !kept.has(name));
  if (surplus.length > 0) yield* api.remove(surplus);
  const digest = digestApplicationParameterDocument(props.document);
  return { name: props.name, digest, parts: selectors, pointer: renderApplicationParameterDocumentPointer(digest, selectors) };
});

export const deleteApplicationAwsParameterDocument = <R>(
  api: ApplicationAwsParameterStoreApi<R>,
  state: ApplicationAwsParameterDocumentState,
): Effect.Effect<void, unknown, R> => state.parts.length > 0 ? api.remove(state.parts.map(partName)) : Effect.void;

function partName(selector: string): string {
  return selector.slice(0, selector.lastIndexOf(":"));
}

const revealed = (value: string | Redacted.Redacted<string> | undefined): string | undefined =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

type SsmRequirements = Effect.Services<ReturnType<typeof ssm.getParameter>>;

const ssmParameterStore: ApplicationAwsParameterStoreApi<SsmRequirements> = {
  read: (name) => ssm.getParameter({ Name: name }).pipe(
    Effect.map(({ Parameter }) => {
      const value = revealed(Parameter?.Value);
      return value === undefined || Parameter?.Version === undefined ? undefined : { value, version: Parameter.Version };
    }),
    Effect.catchTag("ParameterNotFound", () => Effect.succeed(undefined)),
  ),
  write: (name, value, tags) => {
    const put = (overwrite: boolean) => ssm.putParameter({
      Name: name, Value: value, Type: "String", Tier: "Standard",
      ...(overwrite ? { Overwrite: true } : { Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) }),
    });
    // SSM refuses tags on an overwrite, so a new part is created with them and an existing one overwritten.
    return put(false).pipe(
      Effect.catchTag("ParameterAlreadyExists", () => put(true)),
      Effect.flatMap(({ Version }) => Version === undefined
        ? Effect.fail(new Error(`SSM returned no version for ${name}.`))
        : Effect.succeed(Version)),
    );
  },
  remove: (names) => Effect.forEach(chunks(names, 10), (Names) => ssm.deleteParameters({ Names: [...Names] }), { discard: true }),
};

function chunks<T>(values: readonly T[], size: number): readonly (readonly T[])[] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
}

export function applicationAwsParameterDocumentProvider() {
  return Provider.succeed(ApplicationAwsParameterDocument, {
    version: 1,
    list: () => Effect.succeed([]),
    read: ({ output }) => Effect.succeed(output),
    diff: ({ news, olds, output }) =>
      shouldReplaceApplicationAwsSsmParameter({
        news: news as { readonly name?: unknown },
        olds: olds as { readonly name?: unknown },
        ...(output !== undefined ? { output: { parameterName: output.name } } : {}),
      })
        ? Effect.succeed({ action: "replace" as const })
        : Effect.succeed(undefined),
    // typecast: SSM errors surface to Alchemy as defects of the apply.
    reconcile: ({ news, output }) => reconcileApplicationAwsParameterDocument(ssmParameterStore, news, output).pipe(Effect.orDie) as never,
    // typecast: SSM errors surface to Alchemy as defects of the delete.
    delete: ({ output }) => deleteApplicationAwsParameterDocument(ssmParameterStore, output).pipe(Effect.orDie) as never,
  });
}

/**
 * Pure check for whether an `AWS.SSM.Parameter` must be replaced because its
 * desired `name` changed from its stored `output.parameterName` or `olds.name`.
 * Runs before Alchemy's built-in `diff`, which returns `undefined` (update)
 * whenever `news.value` is still an unresolved output reference.
 */
export function shouldReplaceApplicationAwsSsmParameter(input: {
  readonly news?: { readonly name?: unknown };
  readonly olds?: { readonly name?: unknown };
  readonly output?: { readonly parameterName?: unknown };
}): boolean {
  const newName = input.news?.name;
  const oldName = typeof input.output?.parameterName === "string"
    ? input.output.parameterName
    : input.olds?.name;
  return typeof newName === "string" && typeof oldName === "string" && oldName !== newName;
}

const ssmParameterProvider = Provider.Provider<AWS.SSM.Parameter>(AWS.SSM.Parameter.Type);

/**
 * Alchemy's `AWS.SSM.Parameter` provider, ensuring a parameter rename always
 * replaces (creating the new parameter name and removing the old one) even when
 * `value` is an unresolved output reference at plan time.
 */
export function applicationAwsSsmParameterProvider() {
  return Layer.effect(
    // typecast: Alchemy's provider key is the same service key under Alchemy's own Effect typings.
    ssmParameterProvider as never,
    Effect.gen(function* () {
      const inner = yield* ssmParameterProvider;
      const innerDiff = inner.diff as (input: {
        readonly id: string;
        readonly news?: { readonly name?: unknown };
        readonly olds?: { readonly name?: unknown };
        readonly output?: { readonly parameterName?: unknown };
      }) => Effect.Effect<unknown, unknown, never>;
      return {
        ...inner,
        diff: (input: {
          readonly id: string;
          readonly news?: { readonly name?: unknown };
          readonly olds?: { readonly name?: unknown };
          readonly output?: { readonly parameterName?: unknown };
        }) => shouldReplaceApplicationAwsSsmParameter(input)
          ? Effect.succeed({ action: "replace" as const })
          : innerDiff(input),
      } as never;
    }),
  ).pipe(Layer.provide(AWS.SSM.ParameterProvider()));
}

/**
 * Reads the document published at parameter `name` (optionally at an exact
 * pointer version) with an AWS CLI profile's credentials, resolving and
 * verifying a split document's parts. Returns the pointer's version and the
 * document.
 */
export async function readApplicationAwsParameterDocument(input: {
  readonly accountId: string;
  readonly region: string;
  readonly awsProfile: string;
  readonly name: string;
  readonly version?: number;
}): Promise<{ readonly version: number; readonly document: string }> {
  const authority: ApplicationAwsNativeProviderOptions = { accountId: input.accountId, region: input.region, credentials: fromIni({ profile: input.awsProfile }) };
  const layer = Layer.mergeAll(applicationAwsNativeAuthority(authority), FetchHttpClient.layer);
  const read = (selector: string) => Effect.runPromise(ssm.getParameter({ Name: selector }).pipe(
    Effect.provide(layer),
    Effect.timeout("30 seconds"),
  ) as Effect.Effect<ssm.GetParameterResult, unknown>).then(({ Parameter }) => {
    const value = revealed(Parameter?.Value);
    if (value === undefined || Parameter?.Version === undefined) throw new Error(`PARAMETER_DOCUMENT_UNAVAILABLE: SSM returned no value for ${selector}.`);
    return { value, version: Parameter.Version };
  });
  const pointer = await read(input.version === undefined ? input.name : `${input.name}:${input.version}`);
  const document = await resolveApplicationParameterDocument(input.name, pointer.value, async selector => (await read(selector)).value);
  return { version: pointer.version, document };
}
