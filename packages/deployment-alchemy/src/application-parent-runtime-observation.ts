import { AsyncLocalStorage } from 'node:async_hooks';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

export type ApplicationParentRuntimePhase = 'provider-context' | 'apply-currentness-before' | 'apply-compile'
  | 'apply-currentness-after-compile' | 'apply-plan' | 'apply-effects' | 'apply-currentness-after-effects'
  | 'destroy-currentness-before' | 'destroy-compile' | 'destroy-plan' | 'destroy-effects' | 'destroy-currentness-after-effects';
export type ApplicationParentSyncSection = 'state-decode' | 'state-credential-check' | 'state-encode' | 'record-json-roundtrip';
interface PhaseSample {
  readonly phase: ApplicationParentRuntimePhase;
  readonly startedAfterMs: number;
  readonly elapsedMs: number;
  readonly cpuUserMs: number;
  readonly cpuSystemMs: number;
  readonly eventLoopActiveMs: number;
  readonly eventLoopUtilization: number;
}
interface SectionSample {
  readonly section: ApplicationParentSyncSection;
  readonly count: number;
  readonly totalMs: number;
  readonly maxMs: number;
}
/** @internal Numeric observation only; no identities, paths, messages or inputs. */
export interface ApplicationParentRuntimeObservation {
  readonly scope: 'configured-root-lifetime';
  readonly status: 'enabled' | 'unavailable' | 'closed';
  readonly elapsedMs: number;
  readonly eventLoop: Readonly<{ status: 'sampled' | 'not-sampled'; resolutionMs: 20; sampleCount: number; maxMs: number; p99Ms: number }>;
  readonly activePhase?: Readonly<PhaseSample>;
  readonly recentPhases: readonly Readonly<PhaseSample>[];
  readonly synchronousSections: readonly Readonly<SectionSample>[];
}
interface ApplicationParentRuntimeObserver {
  run<T>(action: () => T): T;
  phase(phase: ApplicationParentRuntimePhase): () => void;
  section(section: ApplicationParentSyncSection, elapsed: number): void;
  snapshot(): ApplicationParentRuntimeObservation;
  close(): void;
}
const current = new AsyncLocalStorage<ApplicationParentRuntimeObserver>();
const finite = (value: number) => Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) : 0;
const milliseconds = (value: number) => Math.round(finite(value) * 1000) / 1000;

/** @internal One observer per configured root, closed after its scoped finalizers.
 * Histogram samples arrive only after the loop resumes. They are lifetime
 * observations, not exact phase attribution. Phase CPU/ELU deltas include
 * other concurrent work on this same parent; no causal claim follows. */
export function createApplicationParentRuntimeObserver(): ApplicationParentRuntimeObserver {
  const begun = performance.now();
  let histogram: ReturnType<typeof monitorEventLoopDelay> | undefined;
  let closed = false;
  let finishedAt: number | undefined;
  try { histogram = monitorEventLoopDelay({ resolution: 20 }); histogram.enable(); }
  catch { try { histogram?.disable(); } catch { /* Unsupported. */ } histogram = undefined; }
  const phases: Readonly<PhaseSample>[] = [];
  const sections = new Map<ApplicationParentSyncSection, SectionSample>();
  let active: { phase: ApplicationParentRuntimePhase; began: number; cpu: NodeJS.CpuUsage; utilization: ReturnType<typeof performance.eventLoopUtilization> } | undefined;
  const sample = (span: NonNullable<typeof active>): Readonly<PhaseSample> => {
    const cpu = process.cpuUsage(span.cpu), utilization = performance.eventLoopUtilization(span.utilization);
    return Object.freeze({ phase: span.phase, startedAfterMs: milliseconds(span.began - begun), elapsedMs: milliseconds(performance.now() - span.began),
      cpuUserMs: milliseconds(cpu.user / 1000), cpuSystemMs: milliseconds(cpu.system / 1000),
      eventLoopActiveMs: milliseconds(utilization.active), eventLoopUtilization: Math.min(1, finite(utilization.utilization)) });
  };
  const observer: ApplicationParentRuntimeObserver = {
    run<T>(action: () => T): T { return current.run(observer, action); },
    phase(phase: ApplicationParentRuntimePhase): () => void {
      if (closed) return () => {};
      let span: NonNullable<typeof active> | undefined;
      try { span = { phase, began: performance.now(), cpu: process.cpuUsage(), utilization: performance.eventLoopUtilization() }; active = span; }
      catch { /* Diagnostic APIs cannot refuse an apply. */ }
      let ended = false;
      return () => {
        if (ended || !span) return; ended = true;
        try { phases.push(sample(span)); if (phases.length > 16) phases.shift(); }
        catch { /* Numeric sampling cannot replace an effect result. */ }
        if (active === span) active = undefined;
      };
    },
    section(section: ApplicationParentSyncSection, elapsed: number): void {
      if (closed) return;
      const prior = sections.get(section), duration = milliseconds(elapsed);
      sections.set(section, Object.freeze({ section, count: finite((prior?.count ?? 0) + 1),
        totalMs: milliseconds((prior?.totalMs ?? 0) + duration), maxMs: Math.max(prior?.maxMs ?? 0, duration) }));
    },
    snapshot(): ApplicationParentRuntimeObservation {
      let sampleCount = 0, maxMs = 0, p99Ms = 0;
      try { if (histogram) { sampleCount = finite(histogram.count); if (sampleCount) {
        maxMs = milliseconds(histogram.max / 1e6); p99Ms = milliseconds(histogram.percentile(99) / 1e6);
      } } } catch { /* Missing histogram readings stay explicitly not-sampled. */ }
      let activePhase: Readonly<PhaseSample> | undefined;
      try { if (active) activePhase = sample(active); } catch { /* Numeric only. */ }
      return Object.freeze({ scope: 'configured-root-lifetime', status: closed ? 'closed' : histogram ? 'enabled' : 'unavailable', elapsedMs: milliseconds((finishedAt ?? performance.now()) - begun),
        eventLoop: Object.freeze({ status: sampleCount ? 'sampled' : 'not-sampled', resolutionMs: 20, sampleCount, maxMs, p99Ms }),
        ...(activePhase ? { activePhase } : {}), recentPhases: Object.freeze(phases.slice()),
        synchronousSections: Object.freeze([...sections.values()]) });
    },
    close(): void {
      if (closed) return; closed = true; finishedAt = performance.now();
      try { histogram?.disable(); } catch { /* No lifecycle authority. */ }
    },
  };
  return observer;
}

/** @internal Measure the existing synchronous section without cloning/serializing it again. */
export function observeApplicationParentSyncSection<T>(section: ApplicationParentSyncSection, action: () => T): T {
  const observer = current.getStore();
  if (!observer) return action();
  const begun = performance.now();
  try { return action(); }
  finally { try { observer.section(section, performance.now() - begun); } catch { /* Preserve exact return/throw. */ } }
}
