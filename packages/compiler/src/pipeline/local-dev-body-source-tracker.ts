import { createHash } from 'node:crypto';
import ts from 'typescript';

// DEV eligibility policy only, never a new full-admission source limit. The
// warm owner must separately bound module count/aggregate memory and lifetime.
export const maximumLocalDevModuleBytes = 4 * 1024 * 1024;
const maximumModuleBytes = maximumLocalDevModuleBytes, maximumCallbacks = 256;
export interface LocalDevCallbackPosition { readonly line: number; readonly column: number; }
type RefusalReason = 'source-size' | 'module-syntax' | 'callback-count' | 'callback-location'
  | 'outside-callback-body' | 'ambiguous-callback-body' | 'callback-boundary' | 'candidate-origin';
interface Refusal { readonly kind: 'checkpoint-required'; readonly reason: RefusalReason; }
interface BodyRange { readonly line: number; readonly column: number; readonly start: number; readonly end: number;
  readonly callbackStart: number; readonly callbackEnd: number; readonly kind: ts.SyntaxKind; }
const remainingChecks = Object.freeze(['capture-closure', 'affected-artifact-closure', 'selected-envelope', 'source-currentness', 'module-resolution']);
export type LocalDevBodySourceCandidate = Readonly<{ kind: 'body-candidate'; sourceName: string; baselineSourceDigest: string; nextSourceDigest: string;
  position: LocalDevCallbackPosition; baselineCallbackSource: string; callbackSource: string; remainingChecks: typeof remainingChecks }>;
export type LocalDevBodySourceChange = Refusal | Readonly<{ kind: 'unchanged'; sourceDigest: string }> | LocalDevBodySourceCandidate;
export type LocalDevBodyModuleChange = Refusal | Readonly<{ kind: 'unchanged'; sourceDigest: string }>
  | Readonly<{ kind: 'body-set-candidate'; baselineSourceDigest: string; nextSourceDigest: string;
    bodies: readonly LocalDevBodySourceCandidate[] }>;
export interface LocalDevModuleBodyTracker {
  readonly kind: 'captured'; readonly baselineSourceDigest: string;
  inspect(nextSource: string): LocalDevBodySourceChange;
  /** Independent cold-template comparison of all captured bodies. Data only;
   * no Ready adoption or permission to select multi-query emission. */
  inspectAll(nextSource: string, includeUnchanged?: boolean): LocalDevBodyModuleChange;
}
interface ColdCapture { readonly source: string; readonly digest: string; readonly ranges: readonly BodyRange[]; }
interface TrackerOrigin { readonly sourceName: string; readonly source: string; readonly ranges: readonly BodyRange[]; readonly cold: ColdCapture; }
const trackerOrigins = new WeakMap<object, TrackerOrigin>();
const inspectedCandidates = new WeakMap<object, { readonly tracker: object; readonly nextSource: string; readonly selectedIndex: number }>();
/** @internal Syntax provenance only, never application/authority admission. */
export const isLocalDevBodySourceCandidate = (value: unknown): value is LocalDevBodySourceCandidate =>
  typeof value === 'object' && value !== null && inspectedCandidates.has(value);
const refuse = (reason: RefusalReason): Refusal => Object.freeze({ kind: 'checkpoint-required', reason });
const digest = (source: string) => `sha256:${createHash('sha256').update(source).digest('hex')}`;
function boundedSource(value: unknown): value is string {
  return typeof value === 'string' && Buffer.byteLength(value) <= maximumModuleBytes;
}
function parse(sourceName: string, source: string): ts.SourceFile | undefined {
  // Public compiler API for syntactic diagnostics; no private TS fields and no
  // application import/evaluation. Emitted code from this pass is not executed.
  const syntax = ts.transpileModule(source, { fileName: sourceName, reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve } });
  if (syntax.diagnostics?.some(value => value.category === ts.DiagnosticCategory.Error)) return undefined;
  const kind = /\.[jt]sx$/iu.test(sourceName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(sourceName, source, ts.ScriptTarget.Latest, true, kind);
}
function callbackAt(tree: ts.SourceFile, offset: number): ts.ArrowFunction | ts.FunctionExpression | undefined {
  let found: ts.ArrowFunction | ts.FunctionExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found || node.end < offset || node.getStart(tree) > offset) return;
    if (node.getStart(tree) === offset) {
      let expression = node;
      while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) expression = expression.expression;
      if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) { found = expression; return; }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree); return found;
}

/** @internal Cold syntax classification only. Unsupported, duplicate or
 * overlapping captures are left OUTSIDE the editable body set, so an edit to
 * them still requires a cold checkpoint. No source is evaluated or admitted. */
export function selectLocalDevModuleBodyCallbacks(input: {
  readonly sourceName: string; readonly source: string; readonly callbacks: readonly LocalDevCallbackPosition[];
}): Refusal | Readonly<{ kind: 'callback-selection'; callbacks: readonly LocalDevCallbackPosition[]; rejected: number }> {
  if (!boundedSource(input.source) || typeof input.sourceName !== 'string'
    || input.sourceName.length > 32768 || /[\0\r\n]/u.test(input.sourceName)) return refuse('source-size');
  if (!Array.isArray(input.callbacks) || input.callbacks.length < 1 || input.callbacks.length > maximumCallbacks) return refuse('callback-count');
  let tree: ts.SourceFile | undefined;
  try { tree = parse(input.sourceName, input.source); } catch { return refuse('module-syntax'); }
  if (!tree) return refuse('module-syntax');
  const rows: { position: LocalDevCallbackPosition; start: number; end: number }[] = [];
  for (const position of input.callbacks) {
    if (!Number.isSafeInteger(position.line) || !Number.isSafeInteger(position.column) || position.line < 1 || position.column < 1) continue;
    try {
      const callback = callbackAt(tree, tree.getPositionOfLineAndCharacter(position.line - 1, position.column - 1));
      if (callback) rows.push({ position: Object.freeze({ line: position.line, column: position.column }), start: callback.getStart(tree), end: callback.end });
    } catch { /* An unsupported captured location stays outside the body set. */ }
  }
  const callbacks = rows.filter((row, index) => !rows.some((other, otherIndex) => index !== otherIndex
    && row.start < other.end && other.start < row.end)).map(row => row.position);
  return Object.freeze({ kind: 'callback-selection', callbacks: Object.freeze(callbacks), rejected: input.callbacks.length - callbacks.length });
}

/** @internal Pure source candidate, NOT an authority/capture/currentness receipt.
 * Positions must come from the owning compiler's captured callback metadata.
 * This first tier accepts direct inline arrow/function expressions (including
 * parentheses), not identifier/import alias reconstruction. Unknown locations
 * use full checkpoints; callers must not ask consumers to inline helpers.
 * No graph is mutated, rebranded or evaluated, and no file/plugin is loaded. */
export function createLocalDevModuleBodyTracker(input: {
  readonly sourceName: string; readonly source: string; readonly callbacks: readonly LocalDevCallbackPosition[];
}): LocalDevModuleBodyTracker | Refusal { return captureModuleBodyTracker(input); }
function captureModuleBodyTracker(input: {
  readonly sourceName: string; readonly source: string; readonly callbacks: readonly LocalDevCallbackPosition[];
}, inheritedCold?: ColdCapture): LocalDevModuleBodyTracker | Refusal {
  const sourceName = input.sourceName, source = input.source;
  if (!boundedSource(source) || typeof sourceName !== 'string' || sourceName.length > 32768 || /[\0\r\n]/u.test(sourceName)) return refuse('source-size');
  if (!Array.isArray(input.callbacks) || input.callbacks.length < 1 || input.callbacks.length > maximumCallbacks) return refuse('callback-count');
  try {
    const tree = parse(sourceName, source); if (!tree) return refuse('module-syntax');
    const ranges: BodyRange[] = [];
    for (const location of input.callbacks) {
      const line = location.line, column = location.column;
      if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return refuse('callback-location');
      let offset: number;
      try { offset = tree.getPositionOfLineAndCharacter(line - 1, column - 1); } catch { return refuse('callback-location'); }
      const callback = callbackAt(tree, offset);
      if (!callback) return refuse('callback-location');
      ranges.push(Object.freeze({ line, column, start: callback.body.pos, end: callback.body.end,
        callbackStart: callback.getStart(tree), callbackEnd: callback.end, kind: callback.kind }));
    }
    const currentDigest = digest(source), cold = inheritedCold ?? Object.freeze({ source, digest: currentDigest, ranges: Object.freeze([...ranges]) });
    if (cold.ranges.length !== ranges.length) return refuse('callback-location');
    const baselineSourceDigest = cold.digest;
    const tracker: LocalDevModuleBodyTracker = Object.freeze({ kind: 'captured', baselineSourceDigest, inspect(nextSource: string): LocalDevBodySourceChange {
      if (!boundedSource(nextSource)) return refuse('source-size');
      if (nextSource === source) return Object.freeze({ kind: 'unchanged', sourceDigest: currentDigest });
      // One linear changed-span scan per module. Do not compare/print the whole
      // module separately for every callback, and do not ignore comment pragmas.
      let first = 0, beforeEnd = source.length, afterEnd = nextSource.length;
      while (first < beforeEnd && first < afterEnd && source.charCodeAt(first) === nextSource.charCodeAt(first)) first++;
      while (beforeEnd > first && afterEnd > first && source.charCodeAt(beforeEnd - 1) === nextSource.charCodeAt(afterEnd - 1)) { beforeEnd--; afterEnd--; }
      const candidates = ranges.filter(range => first >= range.start && beforeEnd <= range.end);
      if (!candidates.length) return refuse('outside-callback-body');
      if (candidates.length !== 1) return refuse('ambiguous-callback-body');
      const selected = candidates[0]; if (!selected) return refuse('callback-location');
      try {
        const nextTree = parse(sourceName, nextSource); if (!nextTree) return refuse('module-syntax');
        const callback = callbackAt(nextTree, selected.callbackStart), delta = nextSource.length - source.length;
        if (!callback || callback.kind !== selected.kind || callback.body.pos !== selected.start
          || callback.body.end !== selected.end + delta || callback.end !== selected.callbackEnd + delta) return refuse('callback-boundary');
        const selectedIndex = ranges.indexOf(selected), original = cold.ranges[selectedIndex]; if (!original) return refuse('callback-location');
        const candidate: LocalDevBodySourceCandidate = Object.freeze({ kind: 'body-candidate', sourceName, baselineSourceDigest, nextSourceDigest: digest(nextSource),
          position: Object.freeze({ line: original.line, column: original.column }),
          baselineCallbackSource: cold.source.slice(original.callbackStart, original.callbackEnd),
          callbackSource: nextSource.slice(callback.getStart(nextTree), callback.end), remainingChecks });
        inspectedCandidates.set(candidate, { tracker, nextSource, selectedIndex }); return candidate;
      } catch { return refuse('module-syntax'); }
    }, inspectAll(nextSource: string, includeUnchanged = false): LocalDevBodyModuleChange {
      if (typeof includeUnchanged !== 'boolean') return refuse('candidate-origin');
      if (!boundedSource(nextSource)) return refuse('source-size');
      if (nextSource === cold.source && !includeUnchanged) return Object.freeze({ kind: 'unchanged', sourceDigest: cold.digest });
      try {
        const nextTree = parse(sourceName, nextSource); if (!nextTree) return refuse('module-syntax');
        const ordered = cold.ranges.map((range, index) => ({ range, index }))
          .sort((left, right) => left.range.callbackStart - right.range.callbackStart);
        const nextSourceDigest = digest(nextSource), bodies: LocalDevBodySourceCandidate[] = [];
        let beforeCursor = 0, afterCursor = 0, previousCallbackEnd = 0;
        for (const { range, index } of ordered) {
          // Nested/duplicate captures cannot independently nominate body edits.
          if (range.callbackStart < previousCallbackEnd) return refuse('ambiguous-callback-body');
          const delta = afterCursor - beforeCursor;
          const callback = callbackAt(nextTree, range.callbackStart + delta);
          if (!callback || callback.kind !== range.kind || callback.getStart(nextTree) !== range.callbackStart + delta
            || callback.body.pos !== range.start + delta) return refuse('callback-boundary');
          if (cold.source.slice(beforeCursor, range.start) !== nextSource.slice(afterCursor, callback.body.pos)) {
            return refuse('outside-callback-body');
          }
          const bodyDelta = callback.body.end - callback.body.pos - (range.end - range.start);
          if (callback.end !== range.callbackEnd + delta + bodyDelta) return refuse('callback-boundary');
          if (includeUnchanged || cold.source.slice(range.start, range.end) !== nextSource.slice(callback.body.pos, callback.body.end)) {
            const candidate: LocalDevBodySourceCandidate = Object.freeze({ kind: 'body-candidate', sourceName,
              baselineSourceDigest: cold.digest, nextSourceDigest,
              position: Object.freeze({ line: range.line, column: range.column }),
              baselineCallbackSource: cold.source.slice(range.callbackStart, range.callbackEnd),
              callbackSource: nextSource.slice(callback.getStart(nextTree), callback.end), remainingChecks });
            inspectedCandidates.set(candidate, { tracker, nextSource, selectedIndex: index }); bodies.push(candidate);
          }
          beforeCursor = range.end; afterCursor = callback.body.end; previousCallbackEnd = range.callbackEnd;
        }
        if (cold.source.slice(beforeCursor) !== nextSource.slice(afterCursor)) return refuse('outside-callback-body');
        if (!bodies.length) return refuse('outside-callback-body');
        return Object.freeze({ kind: 'body-set-candidate', baselineSourceDigest: cold.digest,
          nextSourceDigest, bodies: Object.freeze(bodies) });
      } catch { return refuse('module-syntax'); }
    } });
    trackerOrigins.set(tracker, { sourceName, source, ranges: Object.freeze([...ranges]), cold }); return tracker;
  } catch { return refuse('module-syntax'); }
}

/** Pure syntax rebase only. The owner must call this AFTER its actual Ready
 * commit; neither a candidate nor this returned tracker proves Ready, authority,
 * file currentness, execution, pins or custody. The parent/child committed-ledger
 * adapters do not exist yet; multi-target emission remains refused in product.
 * Keep original cold callback identity/text while comparison offsets advance.
 * Old trackers are immutable and remain unchanged; owner adoption is separate. */
export function rebaseLocalDevModuleBodyTracker(value: unknown, candidate: unknown): LocalDevModuleBodyTracker | Refusal {
  const origin = value && typeof value === 'object' ? trackerOrigins.get(value) : undefined;
  const next = candidate && typeof candidate === 'object' ? inspectedCandidates.get(candidate) : undefined;
  if (!origin || !next || next.tracker !== value) return refuse('candidate-origin');
  const selected = origin.ranges[next.selectedIndex]; if (!selected) return refuse('callback-location');
  try {
    const tree = parse(origin.sourceName, next.nextSource); if (!tree) return refuse('module-syntax');
    const delta = next.nextSource.length - origin.source.length, callbacks: LocalDevCallbackPosition[] = [];
    for (const [index, range] of origin.ranges.entries()) {
      // A change to an outer callback can replace an inner captured callback.
      // Do not infer the latter's identity through a body rewrite.
      if (index !== next.selectedIndex && !(range.callbackEnd <= selected.callbackStart || range.callbackStart >= selected.callbackEnd)) return refuse('callback-boundary');
      const shift = range.callbackStart >= selected.callbackEnd ? delta : 0;
      const offset = range.callbackStart + shift, callback = callbackAt(tree, offset);
      if (!callback || callback.kind !== range.kind || callback.getStart(tree) !== offset
        || callback.end !== range.callbackEnd + (index === next.selectedIndex ? delta : shift)) return refuse('callback-boundary');
      if (index !== next.selectedIndex && next.nextSource.slice(callback.getStart(tree),callback.end) !== origin.source.slice(range.callbackStart,range.callbackEnd)) return refuse('callback-boundary');
      const position = tree.getLineAndCharacterOfPosition(offset); callbacks.push(Object.freeze({ line: position.line + 1, column: position.character + 1 }));
    }
    return captureModuleBodyTracker({ sourceName: origin.sourceName, source: next.nextSource, callbacks }, origin.cold);
  } catch { return refuse('callback-boundary'); }
}

/** @internal Syntax-only projection of a retained callback onto the SAME cold
 * lineage's current module text. Earlier same-module overlays cannot keep an
 * old whole-module digest after a sibling callback changes. This grants no
 * Ready, disk-currentness, graph, emission, or execution authority. */
export function refreshLocalDevModuleBodyCandidate(value: unknown, candidate: unknown): LocalDevBodySourceCandidate | Refusal {
  const origin = value && typeof value === 'object' ? trackerOrigins.get(value) : undefined;
  const old = candidate && typeof candidate === 'object' ? inspectedCandidates.get(candidate) : undefined;
  const previous = old && trackerOrigins.get(old.tracker);
  if (!origin || !old || !previous || origin.cold !== previous.cold) return refuse('candidate-origin');
  const range = origin.ranges[old.selectedIndex], cold = origin.cold.ranges[old.selectedIndex];
  if (!range || !cold) return refuse('callback-location');
  const result: LocalDevBodySourceCandidate = Object.freeze({ kind: 'body-candidate', sourceName: origin.sourceName,
    baselineSourceDigest: origin.cold.digest, nextSourceDigest: digest(origin.source),
    position: Object.freeze({ line: cold.line, column: cold.column }),
    baselineCallbackSource: origin.cold.source.slice(cold.callbackStart, cold.callbackEnd),
    callbackSource: origin.source.slice(range.callbackStart, range.callbackEnd), remainingChecks });
  if (!value || typeof value !== 'object') return refuse('candidate-origin');
  inspectedCandidates.set(result, { tracker: value, nextSource: origin.source, selectedIndex: old.selectedIndex });
  return result;
}
