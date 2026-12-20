/** One environment entry of a generated container (`{ name, value }` or `{ name, valueFrom }`). */
export type GeneratedEnvironmentEntry = Readonly<Record<string, unknown>>;

/** A named source of environment entries for one generated container (its own runtime, a private provider, ...). */
export type GeneratedEnvironmentContribution<TEntry extends GeneratedEnvironmentEntry = GeneratedEnvironmentEntry> =
  readonly [source: string, entries: readonly TEntry[]];

/** One Kubernetes `secretKeyRef` environment entry. Preserves `optional` only when supplied. */
export function secretKeyRefEnv(
  name: string,
  secretName: string | undefined,
  key: string | undefined,
  optional?: boolean,
): {
  readonly name: string;
  readonly valueFrom: {
    readonly secretKeyRef: {
      readonly name?: string;
      readonly key?: string;
      readonly optional?: boolean;
    };
  };
} {
  return {
    name,
    valueFrom: {
      secretKeyRef: {
        ...(secretName === undefined ? {} : { name: secretName }),
        ...(key === undefined ? {} : { key }),
        ...(optional === undefined ? {} : { optional }),
      },
    },
  };
}

// `secretKeyRef.optional: false` is Kubernetes' default; it states the same binding as an omitted flag.
function environmentKey(entry: GeneratedEnvironmentEntry): string {
  const normalized: Record<string, unknown> = structuredClone(entry);
  const valueFrom = normalized.valueFrom;
  const secretKeyRef = valueFrom && typeof valueFrom === 'object' ? Reflect.get(valueFrom, 'secretKeyRef') : undefined;
  if (secretKeyRef && typeof secretKeyRef === 'object' && Reflect.get(secretKeyRef, 'optional') === false) {
    Reflect.deleteProperty(secretKeyRef, 'optional');
  }
  return JSON.stringify(normalized);
}

/**
 * The one environment assembly for every generated container. Each name appears once, at its first position. The same
 * binding contributed twice (by one source or several) collapses; the same name with different bindings is a compile
 * refusal naming both sources, never a silent last-wins: a Kubernetes container refuses duplicate names at apply time,
 * and the runtime would otherwise read whichever entry its platform happens to keep.
 */
export function generatedContainerEnvironment<TEntry extends GeneratedEnvironmentEntry = GeneratedEnvironmentEntry>(
  owner: string,
  contributions: readonly GeneratedEnvironmentContribution<TEntry>[],
): TEntry[] {
  const assembled = new Map<string, { readonly entry: TEntry; readonly source: string; readonly key: string }>();
  for (const [source, entries] of contributions) {
    for (const entry of entries) {
      const name = entry.name;
      if (typeof name !== 'string' || name.length === 0) {
        throw new Error(`GENERATED_CONTAINER_ENVIRONMENT_INVALID: ${owner} receives an unnamed environment entry from ${source}.`);
      }
      const key = environmentKey(entry);
      const previous = assembled.get(name);
      if (!previous) {
        assembled.set(name, { entry, source, key });
        continue;
      }
      if (previous.key !== key) {
        throw new Error(
          `GENERATED_CONTAINER_ENVIRONMENT_CONFLICT: ${owner} receives ${name} from ${previous.source} and ${source} with different bindings.`,
        );
      }
    }
  }
  return [...assembled.values()].map(({ entry }) => entry);
}
