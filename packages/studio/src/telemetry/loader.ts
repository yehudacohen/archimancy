import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DevelopmentDaemonEvent, DevelopmentDaemonEventKind } from '@archimancy/dev';
import {
  buildWarmEditWaterfallFromObservation,
  type StudioHeapSparklinePoint,
  type StudioWarmEditPhaseBar,
  type StudioWarmEditWaterfall,
} from '../telemetry.js';

export interface StudioAdmissionObservationRecord {
  readonly sequence?: number;
  readonly recordedAt?: string;
  readonly elapsedMs: number;
  readonly waterfall: StudioWarmEditWaterfall;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface StudioAdmissionObservationRun {
  readonly id: string;
  readonly directory: string;
  readonly latestPath: string;
  readonly historyPath: string;
  readonly updatedAtMs: number;
  readonly latest?: StudioAdmissionObservationRecord;
  readonly history: readonly StudioAdmissionObservationRecord[];
  readonly waterfall: StudioWarmEditWaterfall;
}

export interface StudioProcessStartupObservation {
  readonly apiVersion: 'archimancy.applicationProcessStartupObservation/v1alpha1';
  readonly workloadId: string;
  readonly pid?: number;
  readonly code?: string;
  readonly phase?: string;
  readonly reason?: string;
  readonly startupPhase?: string;
  readonly readinessElapsedMs?: number;
  readonly startupQueueElapsedMs?: number;
  readonly readinessAttempts?: number;
  readonly lastHttpStatus?: number;
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly readinessStartedAtUnixMs?: number;
}

export interface StudioWarmEditPhaseDiff {
  readonly name: string;
  readonly baselineMs: number;
  readonly candidateMs: number;
  readonly deltaMs: number;
  readonly baselineStatus?: StudioWarmEditPhaseBar['status'];
  readonly candidateStatus?: StudioWarmEditPhaseBar['status'];
}

export interface StudioWarmEditComparison {
  readonly apiVersion: 'archimancy.studioWarmEditDiff/v1alpha1';
  readonly baselineTotalMs: number;
  readonly candidateTotalMs: number;
  readonly totalDeltaMs: number;
  readonly totalDeltaPercent: number;
  readonly direction: 'faster' | 'slower' | 'unchanged';
  readonly heapDeltaMiB?: number;
  readonly phases: readonly StudioWarmEditPhaseDiff[];
  readonly summary: string;
}

export type StudioTelemetryEventPublisher = (kind: DevelopmentDaemonEventKind, payload: Readonly<Record<string, unknown>>) => DevelopmentDaemonEvent | undefined

export interface CreateLiveTelemetryStreamerOptions {
  /** Directory containing `admission-observations/<id>/{latest.json,history.jsonl}` folders. */
  readonly observationsDir: string;
  /** Optional path to a startup observation JSON/JSONL file or directory of M93 startup observation files. */
  readonly startupObservationsPath?: string;
  /** Event publisher (typically `daemon.publishEvent` from `@archimancy/dev`). */
  readonly publishEvent?: StudioTelemetryEventPublisher;
  /** Polling interval in milliseconds when `start()` is invoked. Defaults to `1500`. */
  readonly pollIntervalMs?: number;
}

export interface StudioLiveTelemetrySnapshot {
  readonly runs: readonly StudioAdmissionObservationRun[];
  readonly latestWaterfall?: StudioWarmEditWaterfall;
  readonly startupObservations: readonly StudioProcessStartupObservation[];
  readonly latestComparison?: StudioWarmEditComparison;
}

export interface StudioLiveTelemetryStreamer {
  /** Scans disk once, updates snapshot, and emits incremental SSE events for newly seen observations. */
  syncOnce(): Promise<StudioLiveTelemetrySnapshot>;
  /** Starts background polling (timer is `.unref()`'d so it never holds the process open). */
  start(): void;
  /** Stops background polling. */
  stop(): void;
  /** Returns the latest in-memory snapshot without performing disk I/O. */
  latestSnapshot(): StudioLiveTelemetrySnapshot;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>; // typecast: non-null non-array object checked above
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function extractHeapPointFromMemory(
  memory: Readonly<Record<string, unknown>>,
  timestampMs: number,
): StudioHeapSparklinePoint | undefined {
  const heapUsedBytes = finiteNumber(memory.heapUsedBytes);
  const rssBytes = finiteNumber(memory.rssBytes);
  const usedBytes = heapUsedBytes ?? rssBytes;
  if (usedBytes === undefined) return undefined;
  const heapTotalBytes = finiteNumber(memory.heapTotalBytes);
  const usedMiB = Math.round((usedBytes / (1024 * 1024)) * 10) / 10;
  const limitMiB = heapTotalBytes !== undefined && heapTotalBytes > 0
    ? Math.max(Math.round(heapTotalBytes / (1024 * 1024)), Math.ceil(usedMiB))
    : 4096;
  return Object.freeze({ timestampMs: Math.round(timestampMs), usedMiB, limitMiB });
}

function normalizeObservationDocumentForWaterfall(raw: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const obs = asRecord(raw.observation) ?? raw;
  const memory = asRecord(obs.memory);
  const existingHeap = Array.isArray(obs.heapSamples) ? obs.heapSamples : undefined;
  if (existingHeap || !memory) return raw;

  const timestampMs = finiteNumber(obs.timestampMs)
    ?? finiteNumber(obs.elapsedMs)
    ?? finiteNumber(raw.sequence)
    ?? 0;
  const point = extractHeapPointFromMemory(memory, timestampMs);
  if (!point) return raw;

  return {
    ...raw,
    observation: {
      ...obs,
      heapSamples: [point],
    },
  };
}

/** Parses one admission-observation JSON object (from `latest.json` or one `history.jsonl` line). */
export function parseAdmissionObservationRecord(
  document: unknown,
): StudioAdmissionObservationRecord | undefined {
  const raw = asRecord(document);
  if (!raw) return undefined;
  const normalized = normalizeObservationDocumentForWaterfall(raw);
  const waterfall = buildWarmEditWaterfallFromObservation(normalized);
  const sequence = finiteNumber(raw.sequence) ?? finiteNumber(asRecord(raw.observation)?.sequence);
  const recordedAt = nonEmptyString(raw.recordedAt) ?? nonEmptyString(raw.timestamp);
  return Object.freeze({
    ...(sequence !== undefined ? { sequence } : {}),
    ...(recordedAt !== undefined ? { recordedAt } : {}),
    elapsedMs: waterfall.totalMs,
    waterfall,
    raw: Object.freeze({ ...raw }),
  });
}

function parseJsonLines(text: string): readonly unknown[] {
  const items: unknown[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed));
    } catch {
      // Tolerate truncated trailing JSONL lines while a writer is flushing.
    }
  }
  return items;
}

function mergeHistoryHeapSparkline(
  base: StudioWarmEditWaterfall,
  history: readonly StudioAdmissionObservationRecord[],
): StudioWarmEditWaterfall {
  if (base.heapSparkline.length > 1 || history.length === 0) return base;
  const merged: StudioHeapSparklinePoint[] = [];
  for (let idx = 0; idx < history.length; idx += 1) {
    const entry = history[idx];
    if (!entry) continue;
    const sample = entry.waterfall.heapSparkline[entry.waterfall.heapSparkline.length - 1];
    if (sample) {
      merged.push(Object.freeze({
        timestampMs: sample.timestampMs || idx * 500,
        usedMiB: sample.usedMiB,
        limitMiB: sample.limitMiB,
      }));
    }
  }
  if (merged.length <= base.heapSparkline.length) return base;
  const latestHeapMiB = merged[merged.length - 1]?.usedMiB;
  return Object.freeze({
    ...base,
    heapSparkline: Object.freeze(merged),
    ...(latestHeapMiB !== undefined ? { latestHeapMiB } : {}),
  });
}

/**
 * Loads all admission observation runs from an `admission-observations/` root directory
 * (reading `<id>/latest.json` and `<id>/history.jsonl`, skipping `.retention-slots`).
 * Also supports pointing directly at a directory containing `latest.json` / `history.jsonl`.
 */
export async function loadAdmissionObservations(
  observationsRootDir: string,
): Promise<readonly StudioAdmissionObservationRun[]> {
  const root = resolve(observationsRootDir);
  let entries: readonly string[];
  try {
    entries = await readdir(root);
  } catch {
    return Object.freeze([]);
  }

  const candidateDirs: Array<{ readonly id: string; readonly dir: string }> = [];
  if (entries.includes('latest.json') || entries.includes('history.jsonl')) {
    candidateDirs.push({ id: 'current', dir: root });
  }
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const full = join(root, name);
    try {
      const info = await stat(full);
      if (info.isDirectory()) {
        candidateDirs.push({ id: name, dir: full });
      }
    } catch {
      // Skip vanished transient directories.
    }
  }

  const runs: StudioAdmissionObservationRun[] = [];
  for (const candidate of candidateDirs) {
    const latestPath = join(candidate.dir, 'latest.json');
    const historyPath = join(candidate.dir, 'history.jsonl');
    let latest: StudioAdmissionObservationRecord | undefined;
    let updatedAtMs = 0;

    try {
      const [content, info] = await Promise.all([readFile(latestPath, 'utf8'), stat(latestPath)]);
      updatedAtMs = Math.max(updatedAtMs, info.mtimeMs);
      latest = parseAdmissionObservationRecord(JSON.parse(content));
    } catch {
      // Latest may not exist yet.
    }

    const history: StudioAdmissionObservationRecord[] = [];
    try {
      const [content, info] = await Promise.all([readFile(historyPath, 'utf8'), stat(historyPath)]);
      updatedAtMs = Math.max(updatedAtMs, info.mtimeMs);
      for (const parsed of parseJsonLines(content)) {
        const record = parseAdmissionObservationRecord(parsed);
        if (record) history.push(record);
      }
    } catch {
      // History is optional.
    }

    const baseWaterfall = latest?.waterfall ?? history[history.length - 1]?.waterfall;
    if (!baseWaterfall) continue;
    const waterfall = mergeHistoryHeapSparkline(baseWaterfall, history);
    runs.push(Object.freeze({
      id: candidate.id,
      directory: candidate.dir,
      latestPath,
      historyPath,
      updatedAtMs,
      ...(latest ? { latest } : {}),
      history: Object.freeze(history),
      waterfall,
    }));
  }

  runs.sort((left, right) => right.updatedAtMs - left.updatedAtMs || left.id.localeCompare(right.id));
  return Object.freeze(runs);
}

/** Parses one M93 `applicationProcessStartupObservation/v1alpha1` record. */
export function parseProcessStartupObservation(
  document: unknown,
): StudioProcessStartupObservation | undefined {
  const raw = asRecord(document);
  if (!raw) return undefined;
  const workloadId = nonEmptyString(raw.workloadId);
  if (!workloadId) return undefined;
  const pid = finiteNumber(raw.pid);
  const code = nonEmptyString(raw.code);
  const phase = nonEmptyString(raw.phase);
  const reason = nonEmptyString(raw.reason);
  const startupPhase = nonEmptyString(raw.startupPhase);
  const readinessElapsedMs = finiteNumber(raw.readinessElapsedMs);
  const startupQueueElapsedMs = finiteNumber(raw.startupQueueElapsedMs);
  const readinessAttempts = finiteNumber(raw.readinessAttempts);
  const lastHttpStatus = finiteNumber(raw.lastHttpStatus);
  const readinessStartedAtUnixMs = finiteNumber(raw.readinessStartedAtUnixMs);
  const exitCode = raw.exitCode === null ? null : finiteNumber(raw.exitCode);
  const signal = raw.signal === null ? null : nonEmptyString(raw.signal);

  return Object.freeze({
    apiVersion: 'archimancy.applicationProcessStartupObservation/v1alpha1' as const,
    workloadId,
    ...(pid !== undefined ? { pid } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(phase !== undefined ? { phase } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(startupPhase !== undefined ? { startupPhase } : {}),
    ...(readinessElapsedMs !== undefined ? { readinessElapsedMs } : {}),
    ...(startupQueueElapsedMs !== undefined ? { startupQueueElapsedMs } : {}),
    ...(readinessAttempts !== undefined ? { readinessAttempts } : {}),
    ...(lastHttpStatus !== undefined ? { lastHttpStatus } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(readinessStartedAtUnixMs !== undefined ? { readinessStartedAtUnixMs } : {}),
  });
}

/** Loads real M93 startup observations from a JSON file, JSONL file, or directory of observation files. */
export async function loadProcessStartupObservations(
  pathOrDir: string,
): Promise<readonly StudioProcessStartupObservation[]> {
  const target = resolve(pathOrDir);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(target);
  } catch {
    return Object.freeze([]);
  }

  const files: string[] = [];
  if (info.isDirectory()) {
    const names = await readdir(target);
    for (const name of names) {
      if (name.startsWith('.')) continue;
      if (name.endsWith('.json') || name.endsWith('.jsonl')) {
        files.push(join(target, name));
      }
    }
  } else if (info.isFile()) {
    files.push(target);
  }

  const results: StudioProcessStartupObservation[] = [];
  for (const filePath of files) {
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    if (filePath.endsWith('.jsonl')) {
      for (const item of parseJsonLines(text)) {
        const parsed = parseProcessStartupObservation(item);
        if (parsed) results.push(parsed);
      }
      continue;
    }
    try {
      const parsedJson: unknown = JSON.parse(text);
      if (Array.isArray(parsedJson)) {
        for (const item of parsedJson) {
          const parsed = parseProcessStartupObservation(item);
          if (parsed) results.push(parsed);
        }
      } else {
        const rec = asRecord(parsedJson);
        const observations = Array.isArray(rec?.observations) ? rec.observations : [parsedJson];
        for (const item of observations) {
          const parsed = parseProcessStartupObservation(item);
          if (parsed) results.push(parsed);
        }
      }
    } catch {
      // Ignore corrupt or partial JSON file.
    }
  }

  return Object.freeze(results);
}

/**
 * Compares two `StudioWarmEditWaterfall` snapshots (e.g. "Diff Two Edits" in the
 * Studio Telemetry Strip) and reports total delta, per-phase diffs, and heap delta.
 */
export function diffTwoWarmEdits(
  baseline: StudioWarmEditWaterfall,
  candidate: StudioWarmEditWaterfall,
): StudioWarmEditComparison {
  const totalDeltaMs = candidate.totalMs - baseline.totalMs;
  const totalDeltaPercent = baseline.totalMs > 0
    ? Math.round((totalDeltaMs / baseline.totalMs) * 1000) / 10
    : 0;
  const direction: StudioWarmEditComparison['direction'] = totalDeltaMs < 0
    ? 'faster'
    : totalDeltaMs > 0
      ? 'slower'
      : 'unchanged';

  const baselineMap = new Map<string, { durationMs: number; status: StudioWarmEditPhaseBar['status'] }>();
  for (const phase of baseline.phases) {
    const prev = baselineMap.get(phase.name);
    baselineMap.set(phase.name, {
      durationMs: (prev?.durationMs ?? 0) + phase.durationMs,
      status: phase.status,
    });
  }

  const candidateMap = new Map<string, { durationMs: number; status: StudioWarmEditPhaseBar['status'] }>();
  for (const phase of candidate.phases) {
    const prev = candidateMap.get(phase.name);
    candidateMap.set(phase.name, {
      durationMs: (prev?.durationMs ?? 0) + phase.durationMs,
      status: phase.status,
    });
  }

  const orderedNames = [...new Set([...baselineMap.keys(), ...candidateMap.keys()])];
  const phases: StudioWarmEditPhaseDiff[] = orderedNames.map((name) => {
    const before = baselineMap.get(name);
    const after = candidateMap.get(name);
    const baselineMs = before?.durationMs ?? 0;
    const candidateMs = after?.durationMs ?? 0;
    return Object.freeze({
      name,
      baselineMs,
      candidateMs,
      deltaMs: candidateMs - baselineMs,
      ...(before ? { baselineStatus: before.status } : {}),
      ...(after ? { candidateStatus: after.status } : {}),
    });
  });

  const heapDeltaMiB = baseline.latestHeapMiB !== undefined && candidate.latestHeapMiB !== undefined
    ? Math.round((candidate.latestHeapMiB - baseline.latestHeapMiB) * 10) / 10
    : undefined;

  const biggestMover = [...phases].sort((a, b) => Math.abs(b.deltaMs) - Math.abs(a.deltaMs))[0];
  const summary = direction === 'unchanged'
    ? `Unchanged (${candidate.totalMs}ms)`
    : `${Math.abs(totalDeltaMs)}ms ${direction} (${totalDeltaPercent > 0 ? '+' : ''}${totalDeltaPercent}%)${biggestMover && biggestMover.deltaMs !== 0 ? `; biggest shift: ${biggestMover.name} (${biggestMover.deltaMs > 0 ? '+' : ''}${biggestMover.deltaMs}ms)` : ''}`;

  return Object.freeze({
    apiVersion: 'archimancy.studioWarmEditDiff/v1alpha1' as const,
    baselineTotalMs: baseline.totalMs,
    candidateTotalMs: candidate.totalMs,
    totalDeltaMs,
    totalDeltaPercent,
    direction,
    ...(heapDeltaMiB !== undefined ? { heapDeltaMiB } : {}),
    phases: Object.freeze(phases),
    summary,
  });
}

/**
 * Streams incremental `warm-edit-completed` and `startup-phase` events from real
 * `admission-observations/` and M93 startup observation files into `@archimancy/dev`'s
 * `/v1/events` SSE hub (`daemon.publishEvent`).
 */
export function createLiveTelemetryStreamer(
  options: CreateLiveTelemetryStreamerOptions,
): StudioLiveTelemetryStreamer {
  const seenRunKeys = new Map<string, string>();
  const seenStartupKeys = new Set<string>();
  const pollIntervalMs = Math.max(250, options.pollIntervalMs ?? 1_500);
  let timer: ReturnType<typeof setInterval> | undefined;
  let snapshot: StudioLiveTelemetrySnapshot = Object.freeze({
    runs: Object.freeze([]),
    startupObservations: Object.freeze([]),
  });

  const syncOnce = async (): Promise<StudioLiveTelemetrySnapshot> => {
    const [runs, startupObservations] = await Promise.all([
      loadAdmissionObservations(options.observationsDir),
      options.startupObservationsPath
        ? loadProcessStartupObservations(options.startupObservationsPath)
        : Promise.resolve(Object.freeze([])),
    ]);

    for (const run of runs) {
      const fingerprint = `${run.latest?.sequence ?? 'none'}:${run.waterfall.totalMs}:${run.waterfall.phases.length}:${run.history.length}`;
      if (seenRunKeys.get(run.id) !== fingerprint) {
        seenRunKeys.set(run.id, fingerprint);
        options.publishEvent?.('warm-edit-completed', {
          runId: run.id,
          totalMs: run.waterfall.totalMs,
          badgeLabel: run.waterfall.badgeLabel,
          phaseCount: run.waterfall.phases.length,
          ...(run.waterfall.latestHeapMiB !== undefined ? { latestHeapMiB: run.waterfall.latestHeapMiB } : {}),
          waterfall: run.waterfall,
        });
      }
    }

    for (const obs of startupObservations) {
      const key = `${obs.workloadId}:${obs.pid ?? ''}:${obs.startupPhase ?? ''}:${obs.code ?? ''}:${obs.readinessElapsedMs ?? ''}`;
      if (!seenStartupKeys.has(key)) {
        seenStartupKeys.add(key);
        options.publishEvent?.('startup-phase', {
          workloadId: obs.workloadId,
          ...(obs.pid !== undefined ? { pid: obs.pid } : {}),
          ...(obs.startupPhase !== undefined ? { startupPhase: obs.startupPhase } : {}),
          ...(obs.code !== undefined ? { code: obs.code } : {}),
          ...(obs.reason !== undefined ? { reason: obs.reason } : {}),
          ...(obs.readinessElapsedMs !== undefined ? { readinessElapsedMs: obs.readinessElapsedMs } : {}),
          ...(obs.lastHttpStatus !== undefined ? { lastHttpStatus: obs.lastHttpStatus } : {}),
        });
      }
    }

    const latestRun = runs[0];
    const latestWaterfall = latestRun?.waterfall;
    let latestComparison: StudioWarmEditComparison | undefined;
    if (latestRun && latestRun.history.length >= 2) {
      const previous = latestRun.history[latestRun.history.length - 2]?.waterfall;
      const current = latestRun.history[latestRun.history.length - 1]?.waterfall;
      if (previous && current) {
        latestComparison = diffTwoWarmEdits(previous, current);
      }
    } else if (runs.length >= 2 && runs[0] && runs[1]) {
      latestComparison = diffTwoWarmEdits(runs[1].waterfall, runs[0].waterfall);
    }

    snapshot = Object.freeze({
      runs,
      ...(latestWaterfall ? { latestWaterfall } : {}),
      startupObservations,
      ...(latestComparison ? { latestComparison } : {}),
    });
    return snapshot;
  };

  return {
    syncOnce,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        void syncOnce().catch(() => undefined);
      }, pollIntervalMs);
      timer.unref?.();
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
    },
    latestSnapshot() {
      return snapshot;
    },
  };
}
