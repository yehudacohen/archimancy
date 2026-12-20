import { localDevBodyPreservesLexicalScope } from './local-dev-body-scope.js';
import { inspectApplicationCallbackDependencyPreparation } from '@archimancy/archimancy/provider-extension-runtime';
import type { ApplicationSerializedCallbackContract } from '@archimancy/core';
import ts from 'typescript';
import { isLocalDevBodySourceCandidate, type LocalDevBodySourceCandidate } from './local-dev-body-source-tracker.js';

const maximumSourceBytes = 4 * 1024 * 1024;
type Checkpoint = Readonly<{ kind: 'checkpoint-required'; reason: 'callback-provenance' | 'callback-syntax' | 'capture-unresolved' | 'capture-changed' | 'capture-scope' }>;
const refuse = (reason: Checkpoint['reason']): Checkpoint => Object.freeze({ kind: 'checkpoint-required', reason });
const remainingChecks = Object.freeze(['capture-closure', 'affected-artifact-closure', 'selected-envelope', 'source-currentness', 'module-resolution']);

function expression(source: string): string | undefined {
  if (typeof source !== 'string' || Buffer.byteLength(source) > maximumSourceBytes) return;
  const output = ts.transpileModule(`const __archimancyBody = (${source});`, { fileName: 'local-dev-body.ts', reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } });
  if (output.diagnostics?.some(value => value.category === ts.DiagnosticCategory.Error)) return;
  const tree = ts.createSourceFile('local-dev-body.js', output.outputText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  // TypeScript 6 emits a "use strict" prologue for this script by default (strict is on); TypeScript 5 does not.
  // Only the directive prologue is skipped; the wrapped expression must still be the one remaining statement.
  let first = 0;
  while (first < tree.statements.length) {
    const directive = tree.statements[first];
    if (!directive || !ts.isExpressionStatement(directive) || !ts.isStringLiteral(directive.expression)) break;
    first += 1;
  }
  if (tree.statements.length - first !== 1) return;
  const statement = tree.statements[first]; if (!statement || !ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) return;
  let value = statement.declarationList.declarations[0]?.initializer;
  while (value && ts.isParenthesizedExpression(value)) value = value.expression;
  if (!value || !ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return;
  return ts.createPrinter({ removeComments: false }).printNode(ts.EmitHint.Expression, value, tree);
}

/** @internal Pure source materialization for the future warm owner, NOT callback
 * origin, graph/authority admission, path currentness or an executable receipt.
 * Caller must supply the compiler's captured baseline. Only an exact captured
 * direct source expression and unchanged resolved helper declarations qualify
 * for further preparation. No module import/evaluation or graph mutation occurs.
 * The maintained resolver is a dependency materializer, not a complete lexical
 * scope checker; capture-closure remains pending at the owning compiler gate.
 * Original ordered injected-binding/provider inputs are copied by the owning
 * resolver; no new handle or provider right is supplied by an edited body. */
export function prepareLocalDevBodyCapture(candidate: LocalDevBodySourceCandidate,
  captured: ApplicationSerializedCallbackContract): Checkpoint | Readonly<{
    kind: 'capture-candidate'; source: string; baselineSourceDigest: string; nextSourceDigest: string;
    dependencies?: ApplicationSerializedCallbackContract['dependencies']; remainingChecks: typeof remainingChecks;
  }> {
  const location = captured.location;
  if (!isLocalDevBodySourceCandidate(candidate) || !location || location.file !== candidate.sourceName || location.line !== candidate.position.line || location.column !== candidate.position.column
    || typeof location.file !== 'string' || !location.file || captured.unresolved?.length) return refuse('callback-provenance');
  const original = expression(candidate.baselineCallbackSource), recorded = expression(captured.source), next = expression(candidate.callbackSource);
  if (!original || !recorded || !next) return refuse('callback-syntax');
  if (original !== recorded) return refuse('callback-provenance');
  try {
    const capture = captured.dependencies?.queryDatabaseCapture;
    if (capture && (!/^__archimancyQueryDatabase_*$/u.test(capture.identifier)
      || !Array.isArray(capture.bindings) || !capture.bindings.length || capture.bindings.length > 32
      || new Set(capture.bindings).size !== capture.bindings.length
      || capture.bindings.some(binding => !/^[A-Za-z_$][\w$]*$/u.test(binding)))) return refuse('capture-unresolved');
    const dependencyCallbackSource = capture
      ? `((${capture.bindings.join(', ')}) => (${next}))(${capture.bindings.map(() => capture.identifier).join(', ')})`
      : next;
    const inspection = inspectApplicationCallbackDependencyPreparation(dependencyCallbackSource, location.file,
      captured.dependencies?.preparationInput);
    if (inspection.kind === 'unresolved') return refuse('capture-unresolved');
    const inspected = inspection.kind === 'resolved' ? inspection.dependencies : undefined;
    const resolved = capture ? { ...inspected, source: inspected?.source ?? '',
      // typecast: a resolved capture always carries its original dependencies.
      resolveDir: inspected?.resolveDir ?? captured.dependencies!.resolveDir, queryDatabaseCapture: capture } : inspected;
    const previous = captured.dependencies;
    // preparationKey includes the whole module digest, which changes for the
    // body edit by definition. It is a pure syntax key, never origin authority.
    // Compare executable declarations and resolution root, not that old key.
    if (resolved?.source !== previous?.source || resolved?.analysisSource !== previous?.analysisSource
      || resolved?.resolveDir !== previous?.resolveDir) return refuse('capture-changed');
    if (!localDevBodyPreservesLexicalScope(original, next, resolved?.source)) return refuse('capture-scope');
    return Object.freeze({ kind: 'capture-candidate', source: next, baselineSourceDigest: candidate.baselineSourceDigest,
      nextSourceDigest: candidate.nextSourceDigest,
      ...(resolved ? { dependencies: Object.freeze({ ...resolved }) } : {}), remainingChecks });
  } catch { return refuse('capture-unresolved'); }
}
