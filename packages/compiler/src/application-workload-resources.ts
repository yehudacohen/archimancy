/**
 * Framework-owned Kubernetes baselines for generated Node.js workloads.
 *
 * Generated workloads must not silently become BestEffort. Applications can
 * still replace these values through deployment policy and aspects, but the
 * zero-configuration path remains schedulable and resilient under pressure.
 *
 * Memory is sized from a working set, not guessed: a deployment may declare
 * `workingSetMiB` (the measured live heap plus native memory after startup) and
 * the framework derives the request and limit with headroom. Whatever the final
 * container limit is, Node's old-space ceiling is derived from it here so the
 * runtime hits its heap limit below the cgroup limit instead of at a fraction of
 * the host that happens to be visible.
 */

export interface GeneratedWorkloadResources {
  readonly requests: Readonly<Record<string, string>>;
  readonly limits: Readonly<Record<string, string>>;
}

export interface WorkloadMemoryDeclaration {
  /** Measured or declared steady working set (live heap plus native memory) in MiB. */
  readonly workingSetMiB?: number;
  /**
   * Independent steady-state memory request in MiB. Overrides the derived
   * `requests.memory` while keeping `limits.memory` (and Node's heap ceiling)
   * sized from `workingSetMiB` or explicit `resources.limits.memory`. Fails
   * closed if it exceeds the resolved memory limit.
   */
  readonly memoryRequestMiB?: number;
  /** Explicit Kubernetes resources. A declared `memory` here wins over the working-set derivation. */
  readonly resources?: {
    readonly requests?: Readonly<Record<string, string | undefined>>;
    readonly limits?: Readonly<Record<string, string | undefined>>;
  };
  /**
   * Allows an explicit `resources.requests.memory` or `memoryRequestMiB` below
   * the consolidated multi-isolate request floor while still keeping
   * `limits.memory` at or above the consolidated floor and `requests <= limits`.
   */
  readonly allowRequestBelowFloor?: boolean;
}

/** Fraction of the container memory limit given to Node's old-space ceiling; the rest is native/stack/buffer headroom. */
export const nodeHeapLimitFraction = 0.75;
/** Fraction of the container memory limit given to Node's old-space ceiling when hosting a RivetKit SQLite envoy. */
export const rivetNodeHeapLimitFraction = 0.65;
/** Default idle release delay (ms) for RivetKit SQLite page caches. */
export const rivetSqliteIdleReleaseMs = 5_000;
/** RivetKit SQLite page cache env vars emitted for Rivet envoy host containers. */
export const rivetSqliteOptVfsPageCacheCapacityPagesEnv = 'RIVETKIT_SQLITE_OPT_VFS_PAGE_CACHE_CAPACITY_PAGES';
export const rivetSqliteOptPagerProcessCacheKiBEnv = 'RIVETKIT_SQLITE_OPT_PAGER_PROCESS_CACHE_KIB';
export const rivetSqliteOptPagerCacheSizeKiBEnv = 'RIVETKIT_SQLITE_OPT_PAGER_CACHE_SIZE_KIB';
export const rivetSqliteOptIdleReleaseMsEnv = 'RIVETKIT_SQLITE_OPT_IDLE_RELEASE_MS';

export interface RivetSqliteMemoryBudgets {
  readonly limitMiB: number;
  readonly vfsCacheMiB: number;
  readonly vfsPageCacheCapacityPages: number;
  readonly pagerProcessCacheMiB: number;
  readonly pagerProcessCacheKiB: number;
  readonly pagerCacheSizeKiB: number;
  readonly idleReleaseMs: number;
  readonly reservedHeadroomMiB: number;
  readonly maxOldSpaceMiB: number;
}
/** The limit is this multiple of the working set so garbage collection has room to run. */
export const workloadMemoryHeadroomFactor = 2;
/** Host runtime working set baseline (MiB) for a consolidated multi-isolate process (parent V8 isolate). */
export const consolidatedProcessBaseWorkingSetMiB = 128;
/** Per-isolate V8 + module closure working set baseline (MiB) calibrated from live worker_threads RSS. */
export const consolidatedIsolateWorkingSetMiB = 128;
/** Host runtime memory request baseline (MiB) for a consolidated multi-isolate process. */
export const consolidatedProcessRequestBaseMiB = 128;
/** Per-isolate memory request increment (MiB) for a consolidated multi-isolate process (above 3 members). */
export const consolidatedIsolateRequestMiB = 48;
/** Minimum host container memory floor (MiB) for a consolidated multi-isolate process. */
export const consolidatedProcessMinimumBaseLimitMiB = 256;
/** Minimum container memory floor (MiB) per worker_threads isolate to prevent startup OOM (~224 MiB/isolate RSS). */
export const consolidatedIsolateMinimumLimitMiB = 224;

/** Minimum safe container memory limit (MiB) for a consolidated process hosting `memberCount` isolates. */
export function minimumConsolidatedProcessMemoryLimitMiB(memberCount: number): number {
  if (!Number.isInteger(memberCount) || memberCount <= 1) return 0;
  return consolidatedProcessMinimumBaseLimitMiB + memberCount * consolidatedIsolateMinimumLimitMiB;
}

/**
 * Default Kubernetes memory request floor (MiB) for a consolidated process
 * hosting `memberCount` isolates: 256Mi for 2-3 members and
 * `roundUpMiB(128 + 48 * memberCount)` above 3 members, while keeping memory
 * limits sized to full isolate working-set headroom.
 */
export function minimumConsolidatedProcessMemoryRequestMiB(memberCount: number): number {
  if (!Number.isInteger(memberCount) || memberCount <= 1) return 0;
  if (memberCount <= 3) return 256;
  return roundUpMiB(consolidatedProcessRequestBaseMiB + memberCount * consolidatedIsolateRequestMiB);
}

const quantityUnits: Readonly<Record<string, number>> = {
  '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
  Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6,
};

const isCelQuantityExpression = (quantity: string): boolean => {
  const trimmed = quantity.trim();
  return trimmed.startsWith('${') && trimmed.endsWith('}');
};

/** Parses a Kubernetes memory quantity into bytes; refuses forms the framework cannot size a heap from. */
export function parseMemoryQuantityBytes(quantity: string): number {
  const match = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E)?$/u.exec(quantity);
  if (!match) throw new Error(`Unsupported memory quantity ${JSON.stringify(quantity)}; use a plain number or a Ki/Mi/Gi/k/M/G suffix.`);
  const unit = quantityUnits[match[2] ?? ''];
  if (unit === undefined) throw new Error(`Unsupported memory quantity ${JSON.stringify(quantity)}; use a plain number or a Ki/Mi/Gi/k/M/G suffix.`);
  return Math.floor(Number(match[1]) * unit);
}

/** `--max-old-space-size` for a container memory limit, at 75% of the limit. */
export function nodeHeapCeilingMiB(memoryLimit: string): number {
  const mib = Math.floor((parseMemoryQuantityBytes(memoryLimit) * nodeHeapLimitFraction) / 1024 ** 2);
  if (mib < 16) throw new Error(`Memory limit ${memoryLimit} is too small to size a Node.js heap.`);
  return mib;
}

const roundUpMiB = (mib: number): number => Math.ceil(mib / 32) * 32;

/**
 * Resolves final resources: explicit author resources win, then a declared
 * working set (request = working set, limit = working set x headroom), then the
 * kind's baseline.
 */
export function resolveWorkloadResources(baseline: GeneratedWorkloadResources, declaration?: WorkloadMemoryDeclaration): GeneratedWorkloadResources {
  const defined = (record: Readonly<Record<string, string | undefined>> | undefined): Record<string, string> =>
    Object.fromEntries(Object.entries(record ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const derived = {
    requests: declaration?.memoryRequestMiB !== undefined
      ? { memory: `${roundUpMiB(declaration.memoryRequestMiB)}Mi` }
      : declaration?.workingSetMiB !== undefined
        ? { memory: `${roundUpMiB(declaration.workingSetMiB)}Mi` }
        : {},
    limits: declaration?.workingSetMiB !== undefined
      ? { memory: `${roundUpMiB(declaration.workingSetMiB * workloadMemoryHeadroomFactor)}Mi` }
      : {},
  };
  const explicitRequestRecord = defined(declaration?.resources?.requests);
  const requests = { ...baseline.requests, ...derived.requests, ...explicitRequestRecord };
  const limits = { ...baseline.limits, ...derived.limits, ...defined(declaration?.resources?.limits) };
  const request = requests.memory;
  const limit = limits.memory;
  const explicitRequest = declaration?.memoryRequestMiB !== undefined || explicitRequestRecord.memory !== undefined;
  if (
    request !== undefined
    && limit !== undefined
    && !isCelQuantityExpression(request)
    && !isCelQuantityExpression(limit)
    && parseMemoryQuantityBytes(request) > parseMemoryQuantityBytes(limit)
  ) {
    if (explicitRequest) {
      throw new Error(
        `WORKLOAD_MEMORY_REQUEST_EXCEEDS_LIMIT: Requested memory (${request}) exceeds memory limit (${limit}).`,
      );
    }
    // A declared limit below the baseline request lowers the request with it rather than emitting an unschedulable pod.
    return { requests: { ...requests, memory: limit }, limits };
  }
  return { requests, limits };
}

type EnvironmentEntry = Readonly<Record<string, unknown>>;

function withResolvedNodeHeapCeiling(
  environment: readonly EnvironmentEntry[],
  heapCeilingMiB: number,
): EnvironmentEntry[] {
  const flag = `--max-old-space-size=${heapCeilingMiB}`;
  const index = environment.findIndex((entry) => entry.name === 'NODE_OPTIONS');
  const existing = environment[index];
  if (index < 0 || !existing) return [...environment, { name: 'NODE_OPTIONS', value: flag }];
  if (typeof existing.value !== 'string') return [...environment];
  if (/(?:^|\s)--max-old-space-size[=\s]/u.test(existing.value)) return [...environment];
  const merged = { ...existing, value: `${existing.value} ${flag}`.trim() };
  return environment.map((entry, position) => position === index ? merged : entry);
}

/**
 * Returns true when a container environment hosts a RivetKit SQLite envoy
 * (workflow worker, actor pool host, or non-client Rivet event-log workload).
 * Client-only Rivet event-log consumers (`ARCHIMANCY_RIVET_EVENT_MODE=client`)
 * without workflow or actor pools return false.
 */
export function isRivetEnvoyHostEnvironment(environment: readonly EnvironmentEntry[]): boolean {
  const readEnvValue = (name: string): string | undefined => {
    const entry = environment.find((item) => item.name === name);
    return typeof entry?.value === 'string' ? entry.value.trim() : undefined;
  };
  // Note: client-only schedule controllers may set ARCHIMANCY_RIVET_WORKFLOW_POOL
  // solely for pool routing; real workflow workers always set ARCHIMANCY_WORKFLOW_ENGINE=rivet.
  if (readEnvValue('ARCHIMANCY_WORKFLOW_ENGINE') === 'rivet') return true;
  if (Boolean(readEnvValue('ARCHIMANCY_RIVET_ACTOR_POOL'))) return true;
  if (readEnvValue('ARCHIMANCY_EVENT_TRANSPORT') === 'rivet') {
    return readEnvValue('ARCHIMANCY_RIVET_EVENT_MODE') !== 'client';
  }
  return false;
}

/**
 * Computes proportional RivetKit SQLite cache bounds and Node.js old-space
 * heap ceiling from a container memory limit. Guarantees at least 256 MiB of
 * native headroom beyond V8 + SQLite caches when `limitMiB >= 768`.
 */
export function rivetSqliteMemoryBudgetsForLimit(memoryLimit: string): RivetSqliteMemoryBudgets {
  const limitMiB = Math.floor(parseMemoryQuantityBytes(memoryLimit) / 1024 ** 2);
  if (limitMiB < 64) {
    throw new Error(`Memory limit ${memoryLimit} is too small to size Rivet SQLite caches.`);
  }
  const vfsCacheMiB = Math.max(16, Math.min(256, Math.floor(limitMiB / 32)));
  const pagerProcessCacheMiB = Math.max(16, Math.min(256, Math.floor(limitMiB / 32)));
  const pagerCacheSizeKiB = Math.max(512, Math.min(2048, Math.floor(limitMiB / 2)));
  const reservedHeadroomMiB = limitMiB >= 768 ? 256 : Math.floor(limitMiB * 0.25);
  const maxOldSpaceMiB = Math.max(
    16,
    Math.min(
      Math.floor(limitMiB * rivetNodeHeapLimitFraction),
      limitMiB - vfsCacheMiB - pagerProcessCacheMiB - reservedHeadroomMiB,
    ),
  );
  return {
    limitMiB,
    vfsCacheMiB,
    vfsPageCacheCapacityPages: vfsCacheMiB * 256,
    pagerProcessCacheMiB,
    pagerProcessCacheKiB: pagerProcessCacheMiB * 1024,
    pagerCacheSizeKiB,
    idleReleaseMs: rivetSqliteIdleReleaseMs,
    reservedHeadroomMiB,
    maxOldSpaceMiB,
  };
}

/**
 * Sets Node's heap ceiling from the container memory limit. An author-written
 * `--max-old-space-size` in NODE_OPTIONS is kept; any other NODE_OPTIONS flag is preserved.
 */
export function withNodeHeapCeiling(
  environment: readonly EnvironmentEntry[],
  resources: { readonly limits?: Readonly<Record<string, string | undefined>> },
): EnvironmentEntry[] {
  const limit = resources.limits?.memory;
  if (limit === undefined || isCelQuantityExpression(limit)) return [...environment];
  return withResolvedNodeHeapCeiling(environment, nodeHeapCeilingMiB(limit));
}

/**
 * Sizes Node's heap ceiling and RivetKit SQLite cache env vars proportionally
 * to `resources.limits.memory` for Rivet envoy host containers, while
 * preserving explicit author overrides for both `NODE_OPTIONS` and
 * `RIVETKIT_SQLITE_OPT_*`. Non-Rivet and client-only Rivet workloads fall
 * back to `withNodeHeapCeiling`.
 */
export function withRivetSqliteMemoryBudgets(
  environment: readonly EnvironmentEntry[],
  resources: { readonly limits?: Readonly<Record<string, string | undefined>> },
): EnvironmentEntry[] {
  if (!isRivetEnvoyHostEnvironment(environment)) {
    return withNodeHeapCeiling(environment, resources);
  }
  const limit = resources.limits?.memory;
  if (limit === undefined || isCelQuantityExpression(limit)) return [...environment];
  const budgets = rivetSqliteMemoryBudgetsForLimit(limit);
  const existingNames = new Set(
    environment.flatMap((entry) => typeof entry.name === 'string' ? [entry.name] : []),
  );
  const additions: EnvironmentEntry[] = [];
  const sqliteEntries: readonly [string, number][] = [
    [rivetSqliteOptVfsPageCacheCapacityPagesEnv, budgets.vfsPageCacheCapacityPages],
    [rivetSqliteOptPagerProcessCacheKiBEnv, budgets.pagerProcessCacheKiB],
    [rivetSqliteOptPagerCacheSizeKiBEnv, budgets.pagerCacheSizeKiB],
    [rivetSqliteOptIdleReleaseMsEnv, budgets.idleReleaseMs],
  ];
  for (const [name, value] of sqliteEntries) {
    if (!existingNames.has(name)) {
      additions.push({ name, value: String(value) });
    }
  }
  return withResolvedNodeHeapCeiling([...environment, ...additions], budgets.maxOldSpaceMiB);
}

const httpBaseline: GeneratedWorkloadResources = {
  requests: { cpu: '25m', memory: '256Mi' },
  limits: { cpu: '1', memory: '512Mi' },
};

const lightweightWorkerBaseline: GeneratedWorkloadResources = {
  requests: { cpu: '25m', memory: '128Mi' },
  limits: { cpu: '1', memory: '512Mi' },
};

const agentBaseline: GeneratedWorkloadResources = {
  requests: { cpu: '25m', memory: '192Mi' },
  limits: { cpu: '1', memory: '768Mi' },
};

export function generatedHttpWorkerResources(declaration?: WorkloadMemoryDeclaration): GeneratedWorkloadResources {
  return resolveWorkloadResources(httpBaseline, declaration);
}

export function generatedLightweightWorkerResources(declaration?: WorkloadMemoryDeclaration): GeneratedWorkloadResources {
  return resolveWorkloadResources(lightweightWorkerBaseline, declaration);
}

export function generatedAgentWorkerResources(declaration?: WorkloadMemoryDeclaration): GeneratedWorkloadResources {
  return resolveWorkloadResources(agentBaseline, declaration);
}

export function generatedWorkflowWorkerResources(declaration?: WorkloadMemoryDeclaration): GeneratedWorkloadResources {
  return resolveWorkloadResources(httpBaseline, declaration);
}

/**
 * Sizes and validates Kubernetes container resources for a consolidated
 * stream processor group hosting `memberCount` `worker_threads` isolates.
 * Automatically scales request/limit from isolate count when no explicit limit
 * overrides it, and fails closed if an explicit limit falls below the safe
 * startup memory floor (`minimumConsolidatedProcessMemoryLimitMiB`).
 */
export function generatedStreamProcessorGroupResources(
  memberCount: number,
  declaration?: WorkloadMemoryDeclaration,
  workloadName?: string,
): GeneratedWorkloadResources {
  if (!Number.isInteger(memberCount) || memberCount <= 1) {
    return generatedHttpWorkerResources(declaration);
  }
  const derivedWorkingSetMiB = Math.max(
    declaration?.workingSetMiB ?? 0,
    consolidatedProcessBaseWorkingSetMiB + memberCount * consolidatedIsolateWorkingSetMiB,
  );
  const derivedRequestMiB = declaration?.memoryRequestMiB !== undefined
    ? roundUpMiB(declaration.memoryRequestMiB)
    : declaration?.workingSetMiB !== undefined
      ? roundUpMiB(declaration.workingSetMiB)
      : 0;
  const floorRequestMiB = Math.max(
    derivedRequestMiB,
    minimumConsolidatedProcessMemoryRequestMiB(memberCount),
  );
  const resolved = resolveWorkloadResources(
    {
      requests: { ...httpBaseline.requests, memory: `${floorRequestMiB}Mi` },
      limits: { ...httpBaseline.limits, memory: `${roundUpMiB(derivedWorkingSetMiB * workloadMemoryHeadroomFactor)}Mi` },
    },
    declaration?.resources || declaration?.memoryRequestMiB !== undefined
      ? {
          ...(declaration.memoryRequestMiB !== undefined ? { memoryRequestMiB: declaration.memoryRequestMiB } : {}),
          ...(declaration.resources ? { resources: declaration.resources } : {}),
        }
      : undefined,
  );
  const minimumMiB = minimumConsolidatedProcessMemoryLimitMiB(memberCount);
  const limit = resolved.limits.memory;
  const limitBytes = limit !== undefined && !isCelQuantityExpression(limit) ? parseMemoryQuantityBytes(limit) : undefined;
  if (limitBytes !== undefined && limitBytes < minimumMiB * 1024 ** 2) {
    throw new Error(
      `CONSOLIDATED_WORKLOAD_MEMORY_UNDERSIZED: Consolidated workload ${workloadName ?? 'stream-processor-group'} hosts ${memberCount} worker isolates and requires at least ${minimumMiB}Mi memory limit (configured ${limit}).`,
    );
  }
  // Ensure a consolidated multi-isolate group never under-requests below its
  // isolate-count request floor, while keeping requests <= its memory limit.
  // Explicit `memoryRequestMiB` or `allowRequestBelowFloor` opts out of the
  // request floor as long as limits stay at or above the consolidated floor.
  if (declaration?.allowRequestBelowFloor || declaration?.memoryRequestMiB !== undefined) {
    return resolved;
  }
  const floorRequestBytes = floorRequestMiB * 1024 ** 2;
  const currentRequest = resolved.requests.memory;
  if (currentRequest !== undefined && isCelQuantityExpression(currentRequest)) return resolved;
  const currentRequestBytes = currentRequest !== undefined ? parseMemoryQuantityBytes(currentRequest) : 0;
  if (currentRequestBytes < floorRequestBytes) {
    const boundedRequest = limitBytes !== undefined && floorRequestBytes > limitBytes && limit !== undefined
      ? limit
      : `${floorRequestMiB}Mi`;
    return {
      requests: { ...resolved.requests, memory: boundedRequest },
      limits: resolved.limits,
    };
  }
  return resolved;
}
