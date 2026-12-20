import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface StudioWarmEditPhaseBar {
  readonly name: string;
  readonly durationMs: number;
  readonly offsetMs: number;
  readonly status: 'ok' | 'cached' | 'warn' | 'error';
  readonly detail?: string;
}

export interface StudioHeapSparklinePoint {
  readonly timestampMs: number;
  readonly usedMiB: number;
  readonly limitMiB: number;
}

export interface StudioWarmEditWaterfall {
  readonly apiVersion: 'archimancy.studioTelemetry/v1alpha1';
  readonly totalMs: number;
  readonly badgeLabel: string;
  readonly phases: readonly StudioWarmEditPhaseBar[];
  readonly heapSparkline: readonly StudioHeapSparklinePoint[];
  readonly latestHeapMiB?: number;
}

export interface StudioDiagnosticCard {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly summary: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly editorLinks?: {
    readonly vscode: string;
    readonly cursor: string;
  };
  readonly why?: string;
  readonly fix?: string;
  readonly example?: string;
}

export interface StudioManifestLinkerCheckItem {
  readonly code: string;
  readonly label: string;
  readonly status: 'pass' | 'fail';
  readonly detail?: string;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>; // typecast: guarded non-null non-array object check above
}

/**
 * Parses a local `admission-observations/latest.json` payload (and optional M93
 * startup phase entries) into a Warm-Edit Waterfall & V8 Heap Sparkline contract
 * rendered by the Studio Telemetry Strip.
 */
export function buildWarmEditWaterfallFromObservation(
  observationDocument: unknown,
): StudioWarmEditWaterfall {
  const root = asRecord(observationDocument);
  const observation = asRecord(root?.observation) ?? root;
  const rawPhases = Array.isArray(observation?.phases) ? observation.phases : [];
  const rawHeap = Array.isArray(observation?.heapSamples) ? observation.heapSamples : [];

  const phases: StudioWarmEditPhaseBar[] = [];
  let runningOffsetMs = 0;

  for (const entry of rawPhases) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const name = typeof rec.phase === 'string'
      ? rec.phase
      : typeof rec.name === 'string'
        ? rec.name
        : 'phase';
    const rawDuration = typeof rec.durationMs === 'number'
      ? rec.durationMs
      : typeof rec.elapsedMs === 'number'
        ? rec.elapsedMs
        : 0;
    const durationMs = Number.isFinite(rawDuration) && rawDuration >= 0 ? Math.round(rawDuration) : 0;
    const offsetMs = typeof rec.offsetMs === 'number' && Number.isFinite(rec.offsetMs) && rec.offsetMs >= 0
      ? Math.round(rec.offsetMs)
      : runningOffsetMs;
    const cached = rec.cached === true || /hit|cached/iu.test(name);
    const failed = rec.status === 'error' || rec.ok === false;
    const status: StudioWarmEditPhaseBar['status'] = failed
      ? 'error'
      : cached
        ? 'cached'
        : rec.status === 'warn'
          ? 'warn'
          : 'ok';
    const detail = typeof rec.detail === 'string' ? rec.detail : undefined;
    phases.push(Object.freeze({
      name,
      durationMs,
      offsetMs,
      status,
      ...(detail !== undefined ? { detail } : {}),
    }));
    runningOffsetMs = Math.max(runningOffsetMs, offsetMs + durationMs);
  }

  const elapsedSeconds = typeof observation?.elapsedMs === 'number' && Number.isFinite(observation.elapsedMs)
    ? observation.elapsedMs
    : runningOffsetMs;
  const totalMs = Math.max(0, Math.round(elapsedSeconds));

  const heapSparkline: StudioHeapSparklinePoint[] = [];
  for (const sample of rawHeap) {
    const rec = asRecord(sample);
    if (!rec) continue;
    const usedMiB = typeof rec.usedMiB === 'number' ? rec.usedMiB : undefined;
    const limitMiB = typeof rec.limitMiB === 'number' ? rec.limitMiB : 4096;
    const timestampMs = typeof rec.timestampMs === 'number' ? rec.timestampMs : heapSparkline.length * 500;
    if (usedMiB !== undefined && Number.isFinite(usedMiB)) {
      heapSparkline.push(Object.freeze({
        timestampMs: Math.round(timestampMs),
        usedMiB: Math.round(usedMiB * 10) / 10,
        limitMiB: Math.round(limitMiB),
      }));
    }
  }

  const latestHeapMiB = heapSparkline[heapSparkline.length - 1]?.usedMiB;
  const secondsText = `${(totalMs / 1000).toFixed(1)}s`;

  return Object.freeze({
    apiVersion: 'archimancy.studioTelemetry/v1alpha1' as const,
    totalMs,
    badgeLabel: `Warm Edit: ${secondsText}`,
    phases: Object.freeze(phases),
    heapSparkline: Object.freeze(heapSparkline),
    ...(latestHeapMiB !== undefined ? { latestHeapMiB } : {}),
  });
}

/** Reads `admission-observations/latest.json` from a local Archimancy workspace directory. */
export async function readStudioWarmEditWaterfall(
  observationFilePath: string,
): Promise<StudioWarmEditWaterfall | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(resolve(observationFilePath), 'utf8'));
    return buildWarmEditWaterfallFromObservation(raw);
  } catch {
    return undefined;
  }
}

/**
 * Parses an `M104` DX-2 formatted compiler error (`CODE: summary`, `at: file:line:col`,
 * `why:`, `fix:`, `example:`) into a structured click-to-editor Studio diagnostic card.
 */
export function parseActionableDiagnosticForStudio(
  rawMessage: string,
  workspaceRoot?: string,
  severity: 'error' | 'warning' = 'error',
): StudioDiagnosticCard {
  const lines = rawMessage.split(/\r?\n/u);
  const firstLine = (lines[0] ?? '').trim();
  const codeMatch = /^([A-Z][A-Z0-9_]{2,}):\s*(.+)$/u.exec(firstLine);
  const code = codeMatch?.[1] ?? 'COMPILER_DIAGNOSTIC';
  const summary = codeMatch?.[2] ?? firstLine;

  let file: string | undefined;
  let line: number | undefined;
  let column: number | undefined;
  let why: string | undefined;
  let fix: string | undefined;
  const exampleLines: string[] = [];
  let readingExample = false;

  for (const rawLine of lines.slice(1)) {
    const trimmed = rawLine.trim();
    if (readingExample) {
      if (rawLine.startsWith('    ') || trimmed.length === 0) {
        exampleLines.push(rawLine.replace(/^ {4}/u, ''));
        continue;
      }
      readingExample = false;
    }
    if (trimmed.startsWith('at:')) {
      const span = trimmed.slice('at:'.length).trim();
      const spanMatch = /^([^:\r\n]+):(\d+)(?::(\d+))?$/u.exec(span);
      if (spanMatch?.[1] && spanMatch[2]) {
        file = spanMatch[1];
        line = Number(spanMatch[2]);
        column = spanMatch[3] ? Number(spanMatch[3]) : undefined;
      }
    } else if (trimmed.startsWith('why:')) {
      why = trimmed.slice('why:'.length).trim();
    } else if (trimmed.startsWith('fix:')) {
      fix = trimmed.slice('fix:'.length).trim();
    } else if (trimmed === 'example:') {
      readingExample = true;
    }
  }

  let editorLinks: StudioDiagnosticCard['editorLinks'];
  if (file && line !== undefined) {
    const resolvedFile = workspaceRoot && !file.startsWith('/')
      ? resolve(workspaceRoot, file)
      : file;
    const suffix = column !== undefined ? `${line}:${column}` : `${line}`;
    editorLinks = Object.freeze({
      vscode: `vscode://file/${resolvedFile.replace(/^\/+/u, '')}:${suffix}`,
      cursor: `cursor://file/${resolvedFile.replace(/^\/+/u, '')}:${suffix}`,
    });
  }

  const example = exampleLines.join('\n').trim();
  return Object.freeze({
    code,
    severity,
    summary,
    ...(file !== undefined ? { file } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    ...(editorLinks ? { editorLinks } : {}),
    ...(why !== undefined ? { why } : {}),
    ...(fix !== undefined ? { fix } : {}),
    ...(example.length > 0 ? { example } : {}),
  });
}

const GUARDRAIL_1_CHECKS = [
  { code: 'MANIFEST_LINK_CURSOR_SECRET_MISMATCH', label: 'Shared Cursor Secret Alignment' },
  { code: 'MANIFEST_LINK_ENDPOINT_SERVICE_MISSING', label: 'Runtime Endpoint Service Links' },
  { code: 'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED', label: 'Workflow Token Projection' },
  { code: 'MANIFEST_LINK_UNSAFE_RUNTIME_URL', label: 'Envoy-Safe Runtime URLs' },
] as const;

/** Maps Guardrail #1 `validateKubernetesManifestLinks` findings into the Studio checklist UI. */
export function buildManifestLinkerChecklist(
  findings: readonly { readonly code: string; readonly message: string }[],
): readonly StudioManifestLinkerCheckItem[] {
  return Object.freeze(
    GUARDRAIL_1_CHECKS.map((check) => {
      const matched = findings.filter((finding) => finding.code === check.code);
      if (matched.length === 0) {
        return Object.freeze({
          code: check.code,
          label: check.label,
          status: 'pass' as const,
        });
      }
      return Object.freeze({
        code: check.code,
        label: check.label,
        status: 'fail' as const,
        detail: matched.map((entry) => entry.message).join(' | '),
      });
    }),
  );
}

export {
  type CreateLiveTelemetryStreamerOptions,
  createLiveTelemetryStreamer,
  diffTwoWarmEdits,
  loadAdmissionObservations,
  loadProcessStartupObservations,
  parseAdmissionObservationRecord,
  parseProcessStartupObservation,
  type StudioAdmissionObservationRecord,
  type StudioAdmissionObservationRun,
  type StudioLiveTelemetrySnapshot,
  type StudioLiveTelemetryStreamer,
  type StudioProcessStartupObservation,
  type StudioTelemetryEventPublisher,
  type StudioWarmEditComparison,
  type StudioWarmEditPhaseDiff,
} from './telemetry/loader.js';
