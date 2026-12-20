/**
 * How much an Alchemy run in this process prints. `detailed` is Alchemy's
 * own line per transition plus every runtime log; `compact` prints one line
 * per resource that reaches a terminal state, the application's own output and
 * runtime warnings. The process that owns the terminal selects it once (the
 * CLI for `archimancy dev`); every Alchemy run in the process renders with it.
 */
import type { PlanStatusSession } from 'alchemy/Cli/Cli';
import type { ApplyEvent, ApplyStatus } from 'alchemy/Cli/Event';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as LogLevel from 'effect/LogLevel';
import * as References from 'effect/References';

export type ApplicationOutputDetail = 'compact' | 'detailed';

let selectedDetail: ApplicationOutputDetail = 'detailed';

/** The detail Alchemy runs in this process render with. */
export function applicationOutputDetail(): ApplicationOutputDetail {
  return selectedDetail;
}

/** Selects the detail for this process's Alchemy runs; the returned function restores the previous one. */
export function selectApplicationOutputDetail(detail: ApplicationOutputDetail): () => void {
  if (detail !== 'compact' && detail !== 'detailed') throw new Error(`APPLICATION_OUTPUT_DETAIL_UNSUPPORTED: ${String(detail)}`);
  const previous = selectedDetail;
  selectedDetail = detail;
  return () => { selectedDetail = previous; };
}

const eventKey = (event: Extract<ApplyEvent, { kind: 'status-change' }>) => event.bindingId ? `${event.id}/${event.bindingId}` : event.id;

/**
 * Alchemy reports every transition while it applies, then emits each
 * resource's final state again once the plan converges. A transition is a
 * change of status; repeating the current status is not one.
 */
export function applicationApplyTransitions(session: PlanStatusSession): PlanStatusSession {
  const current = new Map<string, ApplyStatus>();
  return {
    emit: event => Effect.suspend(() => {
      if (event.kind !== 'status-change') return session.emit(event);
      const key = eventKey(event);
      if (current.get(key) === event.status) return Effect.void;
      current.set(key, event.status);
      return session.emit(event);
    }),
    done: () => session.done(),
  };
}

/** Terminal outcomes the compact view reports, in summary order. */
const reportedOutcomes: readonly ApplyStatus[] = ['created', 'updated', 'replaced', 'deleted', 'ran', 'fail'];

const useColor = process.stdout.hasColors?.() ?? !!process.stdout.isTTY;
const color = (code: string, text: string) => useColor ? `\x1b[${code}m${text}\x1b[0m` : text;

/** One line per resource that reaches a terminal outcome, then a one-line summary. */
export function compactApplySession(): PlanStatusSession {
  const counts = new Map<ApplyStatus, number>();
  return {
    emit: event => Effect.suspend(() => {
      if (event.kind !== 'status-change' || !reportedOutcomes.includes(event.status)) return Effect.void;
      counts.set(event.status, (counts.get(event.status) ?? 0) + 1);
      const id = eventKey(event);
      return event.status === 'fail'
        ? Console.error(`  ${color('31', '✗')} ${id} failed${event.message ? ` — ${event.message}` : ''}`)
        : Console.log(`  ${color('32', '✓')} ${id} ${event.status}`);
    }),
    done: () => Effect.suspend(() => {
      const summary = reportedOutcomes.filter(outcome => counts.has(outcome))
        .map(outcome => `${counts.get(outcome)} ${outcome === 'fail' ? 'failed' : outcome}`);
      return summary.length ? Console.log(`Done: ${summary.join(', ')}`) : Effect.void;
    }),
  };
}

/**
 * Routes Effect logs by source and level. A line an application process
 * wrote (annotated with `applicationProcess` and `channel`) is the
 * application's output and is printed as written, except an Archimancy
 * runtime record (a JSON object whose `event` is in the `archimancy-`
 * namespace) on stdout, which is routine framework observation. Logs of the
 * deployment runtime itself are printed from Warning up. `detailed` prints
 * everything in Effect's default format.
 */
export const applicationLogger = Logger.make<unknown, void>(options => {
  if (selectedDetail === 'detailed') return Logger.defaultLogger.log(options);
  const annotations = options.fiber.getRef(References.CurrentLogAnnotations);
  const channel = annotations.channel;
  if (annotations.applicationProcess !== undefined && (channel === 'stdout' || channel === 'stderr')) {
    const text = (Array.isArray(options.message) ? options.message : [options.message]).map(String).join(' ').replace(/\n$/u, '');
    if (channel === 'stdout' && isArchimancyRuntimeRecord(text)) return;
    const console = options.fiber.getRef(Console.Console);
    if (channel === 'stderr') console.error(text);
    else console.log(text);
    return;
  }
  if (LogLevel.isGreaterThanOrEqualTo(options.logLevel, 'Warn')) Logger.defaultLogger.log(options);
});

function isArchimancyRuntimeRecord(line: string): boolean {
  if (!line.startsWith('{')) return false;
  try {
    const record: unknown = JSON.parse(line);
    return typeof record === 'object' && record !== null && !Array.isArray(record)
      && typeof Reflect.get(record, 'event') === 'string' && String(Reflect.get(record, 'event')).startsWith('archimancy-');
  } catch { return false; }
}

/** Alchemy runs log through {@link applicationLogger} in place of Effect's default logger; other installed loggers stay. */
export const applicationLoggerLayer = Layer.effect(Logger.CurrentLoggers, Effect.gen(function* () {
  const current = yield* Logger.CurrentLoggers;
  return new Set([...current].map(logger => logger === Logger.defaultLogger ? applicationLogger : logger));
}));
