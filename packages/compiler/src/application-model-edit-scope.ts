import ts from 'typescript';

const modelReadMethods = new Set(['get', 'find', 'findPage', 'count', 'aggregate', 'require']);
const modelCreateMethods = new Set(['insert']);
const modelMutateMethods = new Set(['edit', 'delete', 'deleteMany']);

const safeGlobalIdentifiers = new Set([
  'Array',
  'BigInt',
  'Boolean',
  'Buffer',
  'Date',
  'Error',
  'Intl',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'Promise',
  'RangeError',
  'ReferenceError',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'SyntaxError',
  'TextDecoder',
  'TextEncoder',
  'TypeError',
  'URIError',
  'URL',
  'URLSearchParams',
  'WeakMap',
  'WeakSet',
  'console',
  'crypto',
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
  'isFinite',
  'isNaN',
  'parseFloat',
  'parseInt',
  'queueMicrotask',
  'structuredClone',
]);

const safeValueMethods = new Set([
  'add',
  'at',
  'charAt',
  'charCodeAt',
  'clear',
  'concat',
  'endsWith',
  'entries',
  'every',
  'fill',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'flat',
  'flatMap',
  'forEach',
  'get',
  'getDate',
  'getDay',
  'getFullYear',
  'getHours',
  'getMilliseconds',
  'getMinutes',
  'getMonth',
  'getSeconds',
  'getTime',
  'getTimezoneOffset',
  'getUTCDate',
  'getUTCDay',
  'getUTCFullYear',
  'getUTCHours',
  'getUTCMilliseconds',
  'getUTCMinutes',
  'getUTCMonth',
  'getUTCSeconds',
  'has',
  'includes',
  'indexOf',
  'isArray',
  'join',
  'keys',
  'lastIndexOf',
  'localeCompare',
  'map',
  'match',
  'matchAll',
  'normalize',
  'padEnd',
  'padStart',
  'pop',
  'push',
  'reduce',
  'reduceRight',
  'repeat',
  'replace',
  'replaceAll',
  'reverse',
  'search',
  'set',
  'shift',
  'slice',
  'some',
  'sort',
  'splice',
  'split',
  'startsWith',
  'substring',
  'test',
  'toDateString',
  'toExponential',
  'toFixed',
  'toISOString',
  'toJSON',
  'toLocaleLowerCase',
  'toLocaleString',
  'toLocaleUpperCase',
  'toLowerCase',
  'toPrecision',
  'toString',
  'toTimeString',
  'toUpperCase',
  'toUTCString',
  'trim',
  'trimEnd',
  'trimStart',
  'unshift',
  'valueOf',
  'values',
]);

const higherOrderValueMethods = new Set([
  'every',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'flatMap',
  'forEach',
  'map',
  'reduce',
  'reduceRight',
  'some',
  'sort',
]);

const scopeHelperSource =
  'const __archimancyScopeModelEdit = (fn, editModels, createOnlyModels) => (Object.defineProperty(fn, Symbol.for("archimancy.nativeModelEditWriteScope"), { value: Object.freeze(createOnlyModels ? { editModels: Object.freeze(editModels), createOnlyModels: Object.freeze(createOnlyModels) } : { editModels: Object.freeze(editModels) }), configurable: true }), fn);';

interface ModelBindingEntry {
  readonly modelName: string;
  readonly kind: 'whole' | 'read' | 'create' | 'mutate';
}

interface TextReplacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface ScopedModelEditCallbacksResult {
  readonly source: string;
  readonly locals: string;
  readonly helper: string;
}

function unwrapParens(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isTypeAssertionExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function memberPathOf(expression: ts.Expression): string | undefined {
  const unwrapped = unwrapParens(expression);
  if (ts.isIdentifier(unwrapped)) return unwrapped.text;
  if (ts.isPropertyAccessExpression(unwrapped)) {
    const prefix = memberPathOf(unwrapped.expression);
    return prefix ? `${prefix}.${unwrapped.name.text}` : undefined;
  }
  return undefined;
}

function rootIdentifierOf(path: string): string {
  const dot = path.indexOf('.');
  return dot === -1 ? path : path.slice(0, dot);
}

function collectBindingPatternNames(pattern: ts.BindingName, names: Set<string>): void {
  if (ts.isIdentifier(pattern)) {
    names.add(pattern.text);
    return;
  }
  if (ts.isObjectBindingPattern(pattern)) {
    for (const element of pattern.elements) collectBindingPatternNames(element.name, names);
    return;
  }
  for (const element of pattern.elements) {
    if (ts.isBindingElement(element)) collectBindingPatternNames(element.name, names);
  }
}

function isLexicalDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing)) !== 0;
}

function collectDeclarationListNames(list: ts.VariableDeclarationList, names: Set<string>): void {
  for (const declaration of list.declarations) {
    collectBindingPatternNames(declaration.name, names);
  }
}

function collectDirectLexicalStatementNames(statement: ts.Statement, names: Set<string>): void {
  if (ts.isFunctionDeclaration(statement) && statement.name) {
    names.add(statement.name.text);
  } else if (ts.isClassDeclaration(statement) && statement.name) {
    names.add(statement.name.text);
  } else if (ts.isVariableStatement(statement) && isLexicalDeclarationList(statement.declarationList)) {
    collectDeclarationListNames(statement.declarationList, names);
  }
}

/** Collects lexical bindings that belong strictly to a single block, case block, or source file. */
function collectLexicalBlockDeclarations(container: ts.Block | ts.CaseBlock | ts.SourceFile, names: Set<string>): void {
  if (ts.isCaseBlock(container)) {
    for (const clause of container.clauses) {
      for (const statement of clause.statements) {
        collectDirectLexicalStatementNames(statement, names);
      }
    }
    return;
  }
  for (const statement of container.statements) {
    collectDirectLexicalStatementNames(statement, names);
  }
}

/** Collects hoisted `var` declarations inside a function body without crossing nested function boundaries. */
function collectHoistedVarDeclarations(root: ts.Node, names: Set<string>): void {
  const visit = (node: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(node)
      || ts.isFunctionExpression(node)
      || ts.isArrowFunction(node)
      || ts.isMethodDeclaration(node)
      || ts.isGetAccessorDeclaration(node)
      || ts.isSetAccessorDeclaration(node)
      || ts.isConstructorDeclaration(node)
    ) {
      return;
    }
    if (ts.isVariableDeclarationList(node) && !isLexicalDeclarationList(node)) {
      collectDeclarationListNames(node, names);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}

/**
 * Collects bindings visible directly in a function body:
 * - direct-statement lexical declarations (`let`/`const`/`class`/`function`/`using`),
 * - hoisted `var` declarations anywhere inside the function (never crossing nested functions).
 * Nested `Block`, `CaseBlock`, `CatchClause`, `For*` lexical bindings are intentionally excluded
 * so they never leak into the enclosing scope.
 */
function collectScopeDeclarations(body: ts.Node, names: Set<string>): void {
  if (ts.isBlock(body) || ts.isCaseBlock(body) || ts.isSourceFile(body)) {
    collectLexicalBlockDeclarations(body, names);
  }
  collectHoistedVarDeclarations(body, names);
}

function collectLoopLexicalDeclarations(
  node: ts.ForStatement | ts.ForOfStatement | ts.ForInStatement,
  names: Set<string>,
): void {
  if (node.initializer && ts.isVariableDeclarationList(node.initializer) && isLexicalDeclarationList(node.initializer)) {
    collectDeclarationListNames(node.initializer, names);
  }
}

function collectTopLevelFunctions(
  file: ts.SourceFile,
  target: Map<string, ts.FunctionLikeDeclaration>,
): void {
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      target.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        const init = unwrapParens(declaration.initializer);
        if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body) {
          target.set(declaration.name.text, init);
        }
      }
    }
  }
}

function collectExternalImports(importsSource: string): Set<string> {
  const external = new Set<string>();
  if (!importsSource.trim()) return external;
  const file = ts.createSourceFile('callback-imports.ts', importsSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    // Relative, absolute, and project path-alias specifiers (@/, ~/, #) may import
    // local helpers that mutate models without appearing in callback locals.
    if (
      specifier.startsWith('.')
      || specifier.startsWith('/')
      || specifier.startsWith('@/')
      || specifier.startsWith('~/')
      || specifier.startsWith('#')
      || specifier === '~'
    ) {
      continue;
    }
    const clause = statement.importClause;
    if (!clause) continue;
    if (clause.name) external.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      external.add(bindings.name.text);
    } else {
      for (const element of bindings.elements) external.add(element.name.text);
    }
  }
  return external;
}

function classifyModelBindings(
  modelBindingNames: Readonly<Record<string, string>>,
): {
  readonly editBindings: ReadonlyMap<string, string>;
  readonly modelPaths: ReadonlyMap<string, ModelBindingEntry>;
  readonly modelNames: ReadonlySet<string>;
} {
  const editBindings = new Map<string, string>();
  const modelPaths = new Map<string, ModelBindingEntry>();
  const modelNames = new Set<string>();
  for (const [identifier, modelName] of Object.entries(modelBindingNames)) {
    modelNames.add(modelName);
    const lastDot = identifier.lastIndexOf('.');
    const tail = lastDot === -1 ? undefined : identifier.slice(lastDot + 1);
    if (tail && modelReadMethods.has(tail)) {
      modelPaths.set(identifier, { modelName, kind: 'read' });
      const owner = identifier.slice(0, lastDot);
      if (owner && !modelPaths.has(owner)) {
        modelPaths.set(owner, { modelName, kind: 'whole' });
      }
    } else if (tail && modelCreateMethods.has(tail)) {
      modelPaths.set(identifier, { modelName, kind: 'create' });
      const owner = identifier.slice(0, lastDot);
      if (owner && !modelPaths.has(owner)) {
        modelPaths.set(owner, { modelName, kind: 'whole' });
      }
    } else if (tail && modelMutateMethods.has(tail)) {
      modelPaths.set(identifier, { modelName, kind: 'mutate' });
      if (tail === 'edit') editBindings.set(identifier, modelName);
      const owner = identifier.slice(0, lastDot);
      if (owner && !modelPaths.has(owner)) {
        modelPaths.set(owner, { modelName, kind: 'whole' });
      }
    } else {
      modelPaths.set(identifier, { modelName, kind: 'whole' });
      editBindings.set(`${identifier}.edit`, modelName);
    }
  }
  return { editBindings, modelPaths, modelNames };
}

function resolveModelCallKind(
  path: string,
  modelPaths: ReadonlyMap<string, ModelBindingEntry>,
): { readonly modelName: string; readonly kind: 'read' | 'create' | 'mutate' } | undefined {
  const direct = modelPaths.get(path);
  if (direct && direct.kind !== 'whole') {
    return { modelName: direct.modelName, kind: direct.kind };
  }
  const lastDot = path.lastIndexOf('.');
  if (lastDot === -1) return undefined;
  const receiver = path.slice(0, lastDot);
  const method = path.slice(lastDot + 1);
  const owner = modelPaths.get(receiver);
  if (owner?.kind !== 'whole') return undefined;
  if (modelReadMethods.has(method)) return { modelName: owner.modelName, kind: 'read' };
  if (modelCreateMethods.has(method)) return { modelName: owner.modelName, kind: 'create' };
  if (modelMutateMethods.has(method)) return { modelName: owner.modelName, kind: 'mutate' };
  return undefined;
}

function isInsideFunctionLike(node: ts.Node, target: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current && current !== target) {
    if (ts.isFunctionLike(current)) return true;
    current = current.parent;
  }
  return false;
}

function analyzeEditCallback(
  callback: ts.ArrowFunction | ts.FunctionExpression,
  editModelName: string,
  modelPaths: ReadonlyMap<string, ModelBindingEntry>,
  localFunctions: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  externalImports: ReadonlySet<string>,
  eventBindingPaths: ReadonlySet<string>,
  outerShadowed: ReadonlySet<string>,
): { readonly editModels: readonly string[]; readonly createOnlyModels: readonly string[] } | undefined {
  const mutated = new Set<string>([editModelName]);
  const created = new Set<string>();
  const walkedFunctions = new Set<ts.FunctionLikeDeclaration>();
  let unknown = false;

  const targetParam = callback.parameters[0]?.name && ts.isIdentifier(callback.parameters[0].name)
    ? callback.parameters[0].name.text
    : undefined;
  const contextParam = callback.parameters[1]?.name && ts.isIdentifier(callback.parameters[1].name)
    ? callback.parameters[1].name.text
    : undefined;

  const walkFunctionBody = (
    fn: ts.FunctionLikeDeclaration,
    inheritedShadowed: ReadonlySet<string>,
    isRootCallback: boolean,
  ): void => {
    if (unknown || !fn.body || walkedFunctions.has(fn)) return;
    walkedFunctions.add(fn);

    const localShadowed = new Set(inheritedShadowed);
    const localFns = new Map<string, ts.FunctionLikeDeclaration>();
    for (const parameter of fn.parameters) collectBindingPatternNames(parameter.name, localShadowed);
    if (fn.name && ts.isIdentifier(fn.name)) localShadowed.add(fn.name.text);
    collectScopeDeclarations(fn.body, localShadowed);
    if (ts.isBlock(fn.body)) {
      for (const statement of fn.body.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
          localFns.set(statement.name.text, statement);
        } else if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
            const init = unwrapParens(declaration.initializer);
            if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body) {
              localFns.set(declaration.name.text, init);
            }
          }
        }
      }
    }

    const resolveHelper = (
      name: string,
      shadowed: ReadonlySet<string>,
    ): ts.FunctionLikeDeclaration | undefined =>
      localFns.get(name) ?? (shadowed.has(name) ? undefined : localFunctions.get(name));

    const isUnshadowedModelPath = (path: string, shadowed: ReadonlySet<string>): boolean =>
      !shadowed.has(rootIdentifierOf(path));

    const checkModelReference = (
      node: ts.Expression,
      shadowed: ReadonlySet<string>,
    ): boolean => {
      const path = memberPathOf(node);
      if (!path || !isUnshadowedModelPath(path, shadowed)) return false;
      const entry = modelPaths.get(path);
      if (!entry) return false;
      // Only a direct call handled in ts.isCallExpression avoids mutating;
      // any bare model reference (passed to a helper, aliased, computed access)
      // conservatively treats that model as mutable.
      mutated.add(entry.modelName);
      return true;
    };

    const walkEditTarget = (
      editFn: ts.ArrowFunction | ts.FunctionExpression,
      shadowed: ReadonlySet<string>,
      visitNode: (node: ts.Node, shadowed: ReadonlySet<string>, targetScope?: EditTargetScope) => void,
    ): void => {
      const innerShadowed = new Set(shadowed);
      if (editFn.name && ts.isIdentifier(editFn.name)) innerShadowed.add(editFn.name.text);
      for (const parameter of editFn.parameters) collectBindingPatternNames(parameter.name, innerShadowed);
      const innerTarget = editFn.parameters[0]?.name && ts.isIdentifier(editFn.parameters[0].name)
        ? editFn.parameters[0].name.text
        : undefined;
      const innerContext = editFn.parameters[1]?.name && ts.isIdentifier(editFn.parameters[1].name)
        ? editFn.parameters[1].name.text
        : undefined;
      if (editFn.body) {
        collectScopeDeclarations(editFn.body, innerShadowed);
        visitNode(editFn.body, innerShadowed, {
          owner: editFn,
          targetParam: innerTarget,
          contextParam: innerContext,
        });
      }
    };

    interface EditTargetScope {
      readonly owner: ts.FunctionLikeDeclaration;
      readonly targetParam?: string | undefined;
      readonly contextParam?: string | undefined;
    }

    const rootTargetScope: EditTargetScope | undefined = isRootCallback
      ? { owner: callback, targetParam, contextParam }
      : undefined;

    const visit = (
      node: ts.Node,
      shadowed: ReadonlySet<string>,
      editScope?: EditTargetScope,
    ): void => {
      if (unknown) return;
      if (ts.isTypeNode(node)) return;

      if (ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isFunctionDeclaration(node)
        || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
        const innerShadowed = new Set(shadowed);
        if (node.name && ts.isIdentifier(node.name)) innerShadowed.add(node.name.text);
        for (const parameter of node.parameters) collectBindingPatternNames(parameter.name, innerShadowed);
        if (node.body) {
          collectScopeDeclarations(node.body, innerShadowed);
          visit(node.body, innerShadowed, undefined);
        }
        return;
      }

      if (ts.isBlock(node) && node !== fn.body) {
        const blockShadowed = new Set(shadowed);
        collectLexicalBlockDeclarations(node, blockShadowed);
        ts.forEachChild(node, (child) => visit(child, blockShadowed, editScope));
        return;
      }

      if (ts.isCaseBlock(node)) {
        const caseShadowed = new Set(shadowed);
        collectLexicalBlockDeclarations(node, caseShadowed);
        ts.forEachChild(node, (child) => visit(child, caseShadowed, editScope));
        return;
      }

      if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
        const loopShadowed = new Set(shadowed);
        collectLoopLexicalDeclarations(node, loopShadowed);
        if (node.initializer) visit(node.initializer, loopShadowed, editScope);
        if (ts.isForStatement(node)) {
          if (node.condition) visit(node.condition, loopShadowed, editScope);
          if (node.incrementor) visit(node.incrementor, loopShadowed, editScope);
        } else {
          visit(node.expression, loopShadowed, editScope);
        }
        visit(node.statement, loopShadowed, editScope);
        return;
      }

      if (ts.isCatchClause(node)) {
        const catchShadowed = new Set(shadowed);
        if (node.variableDeclaration) collectBindingPatternNames(node.variableDeclaration.name, catchShadowed);
        visit(node.block, catchShadowed, editScope);
        return;
      }

      if (ts.isCallExpression(node)) {
        const callee = unwrapParens(node.expression);
        const calleePath = memberPathOf(callee);

        if (calleePath && isUnshadowedModelPath(calleePath, shadowed)) {
          const modelCall = resolveModelCallKind(calleePath, modelPaths);
          if (modelCall) {
            if (modelCall.kind === 'create') created.add(modelCall.modelName);
            else if (modelCall.kind === 'mutate') mutated.add(modelCall.modelName);
            const isNestedEdit = modelCall.kind === 'mutate' && calleePath.endsWith('.edit');
            node.arguments.forEach((arg, index) => {
              const unwrappedArg = unwrapParens(arg);
              if (
                isNestedEdit
                && index === 1
                && (ts.isArrowFunction(unwrappedArg) || ts.isFunctionExpression(unwrappedArg))
              ) {
                walkEditTarget(unwrappedArg, shadowed, visit);
              } else {
                visit(arg, shadowed, editScope);
              }
            });
            return;
          }
          if (eventBindingPaths.has(calleePath)) {
            for (const arg of node.arguments) visit(arg, shadowed, editScope);
            return;
          }
        }

        if (ts.isPropertyAccessExpression(callee)) {
          const receiver = unwrapParens(callee.expression);
          const methodName = callee.name.text;
          const receiverPath = memberPathOf(receiver);

          if (editScope?.targetParam && ts.isIdentifier(receiver) && receiver.text === editScope.targetParam
            && !isInsideFunctionLike(receiver, editScope.owner)
            && (methodName === 'update' || methodName === 'delete')) {
            for (const arg of node.arguments) visit(arg, shadowed, editScope);
            return;
          }
          if (editScope?.contextParam && ts.isIdentifier(receiver) && receiver.text === editScope.contextParam
            && !isInsideFunctionLike(receiver, editScope.owner)
            && (methodName === 'id' || methodName === 'recordingTime')) {
            for (const arg of node.arguments) visit(arg, shadowed, editScope);
            return;
          }

          if (receiverPath) {
            const receiverRoot = rootIdentifierOf(receiverPath);
            if (!shadowed.has(receiverRoot) && (safeGlobalIdentifiers.has(receiverRoot) || externalImports.has(receiverRoot))) {
              for (const arg of node.arguments) visit(arg, shadowed, editScope);
              return;
            }
            if (modelPaths.has(receiverPath) && isUnshadowedModelPath(receiverPath, shadowed)) {
              // Unknown method on a bound model handle.
              const entry = modelPaths.get(receiverPath);
              if (entry) mutated.add(entry.modelName);
              for (const arg of node.arguments) visit(arg, shadowed, editScope);
              return;
            }
          }

          if (safeValueMethods.has(methodName)) {
            visit(receiver, shadowed, editScope);
            for (const arg of node.arguments) {
              const unwrappedArg = unwrapParens(arg);
              if (higherOrderValueMethods.has(methodName) && ts.isIdentifier(unwrappedArg)) {
                const helper = resolveHelper(unwrappedArg.text, shadowed);
                if (helper) {
                  walkFunctionBody(helper, outerShadowed, false);
                } else if (
                  shadowed.has(unwrappedArg.text)
                  || (!safeGlobalIdentifiers.has(unwrappedArg.text) && !externalImports.has(unwrappedArg.text))
                ) {
                  unknown = true;
                  return;
                }
              } else {
                visit(arg, shadowed, editScope);
              }
            }
            return;
          }

          unknown = true;
          return;
        }

        if (ts.isIdentifier(callee)) {
          const helper = resolveHelper(callee.text, shadowed);
          if (helper) {
            walkFunctionBody(helper, outerShadowed, false);
            for (const arg of node.arguments) visit(arg, shadowed, editScope);
            return;
          }
          if (
            !shadowed.has(callee.text)
            && (safeGlobalIdentifiers.has(callee.text) || externalImports.has(callee.text))
          ) {
            for (const arg of node.arguments) visit(arg, shadowed, editScope);
            return;
          }
          unknown = true;
          return;
        }

        // Inline IIFE or computed call.
        if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
          visit(callee, shadowed, undefined);
          for (const arg of node.arguments) visit(arg, shadowed, editScope);
          return;
        }

        unknown = true;
        return;
      }

      if (ts.isNewExpression(node)) {
        const callee = unwrapParens(node.expression);
        const calleePath = memberPathOf(callee);
        const calleeRoot = calleePath ? rootIdentifierOf(calleePath) : undefined;
        if (calleeRoot && !shadowed.has(calleeRoot) && (safeGlobalIdentifiers.has(calleeRoot) || externalImports.has(calleeRoot))) {
          for (const arg of node.arguments ?? []) visit(arg, shadowed, editScope);
          return;
        }
        unknown = true;
        return;
      }

      if (ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)) {
        if (ts.isPropertyAccessExpression(node)) {
          if (checkModelReference(node, shadowed)) return;
          visit(node.expression, shadowed, editScope);
          return;
        }
        checkModelReference(node, shadowed);
        return;
      }

      ts.forEachChild(node, (child) => visit(child, shadowed, editScope));
    };

    visit(fn.body, localShadowed, rootTargetScope);
  };

  walkFunctionBody(callback, outerShadowed, true);
  if (unknown) return undefined;
  const createOnlyModels = [...created].filter((name) => !mutated.has(name)).sort();
  return {
    editModels: [...mutated].sort(),
    createOnlyModels,
  };
}

function applyReplacements(source: string, replacements: readonly TextReplacement[]): string {
  if (replacements.length === 0) return source;
  // Drop replacements strictly contained inside another replacement: nested Model.edit
  // calls execute inside the outer transaction's participant clients and never consult
  // per-edit write scope metadata.
  const sorted = [...replacements].sort((left, right) =>
    left.start !== right.start ? left.start - right.start : right.end - left.end);
  const outermost: TextReplacement[] = [];
  let cursor = -1;
  for (const replacement of sorted) {
    if (replacement.start < cursor) continue;
    outermost.push(replacement);
    cursor = replacement.end;
  }
  let output = '';
  let position = 0;
  for (const replacement of outermost) {
    output += source.slice(position, replacement.start) + replacement.text;
    position = replacement.end;
  }
  output += source.slice(position);
  return output;
}

function rewriteModelEditSites(
  text: string,
  fileName: string,
  editBindings: ReadonlyMap<string, string>,
  modelPaths: ReadonlyMap<string, ModelBindingEntry>,
  localFunctions: ReadonlyMap<string, ts.FunctionLikeDeclaration>,
  externalImports: ReadonlySet<string>,
  eventBindingPaths: ReadonlySet<string>,
  isExpressionRoot: boolean,
): { readonly text: string; readonly changed: boolean } {
  if (!text.trim()) return { text, changed: false };
  const parseText = isExpressionRoot ? `(${text})` : text;
  const offset = isExpressionRoot ? 1 : 0;
  const file = ts.createSourceFile(fileName, parseText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const replacements: TextReplacement[] = [];

  const visit = (node: ts.Node, shadowed: ReadonlySet<string>): void => {
    if (ts.isTypeNode(node)) return;

    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isFunctionDeclaration(node)
      || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
      const innerShadowed = new Set(shadowed);
      if (node.name && ts.isIdentifier(node.name)) innerShadowed.add(node.name.text);
      for (const parameter of node.parameters) collectBindingPatternNames(parameter.name, innerShadowed);
      if (node.body) {
        collectScopeDeclarations(node.body, innerShadowed);
        visit(node.body, innerShadowed);
      }
      return;
    }

    if (ts.isBlock(node)) {
      const blockShadowed = new Set(shadowed);
      collectLexicalBlockDeclarations(node, blockShadowed);
      ts.forEachChild(node, (child) => visit(child, blockShadowed));
      return;
    }

    if (ts.isCaseBlock(node)) {
      const caseShadowed = new Set(shadowed);
      collectLexicalBlockDeclarations(node, caseShadowed);
      ts.forEachChild(node, (child) => visit(child, caseShadowed));
      return;
    }

    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const loopShadowed = new Set(shadowed);
      collectLoopLexicalDeclarations(node, loopShadowed);
      if (node.initializer) visit(node.initializer, loopShadowed);
      if (ts.isForStatement(node)) {
        if (node.condition) visit(node.condition, loopShadowed);
        if (node.incrementor) visit(node.incrementor, loopShadowed);
      } else {
        visit(node.expression, loopShadowed);
      }
      visit(node.statement, loopShadowed);
      return;
    }

    if (ts.isCatchClause(node)) {
      const catchShadowed = new Set(shadowed);
      if (node.variableDeclaration) collectBindingPatternNames(node.variableDeclaration.name, catchShadowed);
      visit(node.block, catchShadowed);
      return;
    }

    if (ts.isCallExpression(node) && node.arguments.length >= 2) {
      const calleePath = memberPathOf(node.expression);
      const editModelName = calleePath ? editBindings.get(calleePath) : undefined;
      if (editModelName && calleePath && !shadowed.has(rootIdentifierOf(calleePath))) {
        const rawArg = node.arguments[1];
        const callbackArg = rawArg ? unwrapParens(rawArg) : undefined;
        if (rawArg && callbackArg && (ts.isArrowFunction(callbackArg) || ts.isFunctionExpression(callbackArg))) {
          const scoped = analyzeEditCallback(
            callbackArg,
            editModelName,
            modelPaths,
            localFunctions,
            externalImports,
            eventBindingPaths,
            shadowed,
          );
          if (scoped) {
            const start = rawArg.getStart(file) - offset;
            const end = rawArg.getEnd() - offset;
            const original = text.slice(start, end);
            const createOnlyArg = scoped.createOnlyModels.length > 0
              ? `, ${JSON.stringify(scoped.createOnlyModels)}`
              : '';
            replacements.push({
              start,
              end,
              text: `__archimancyScopeModelEdit(${original}, ${JSON.stringify(scoped.editModels)}${createOnlyArg})`,
            });
          }
          return;
        }
      }
    }

    ts.forEachChild(node, (child) => visit(child, shadowed));
  };

  visit(file, new Set());
  if (replacements.length === 0) return { text, changed: false };
  return { text: applyReplacements(text, replacements), changed: true };
}

/**
 * Attaches conservative per-edit write-scope metadata onto inline `Model.edit(...)`
 * callbacks inside generated callback factory modules so unrelated handler-level
 * `writeModels` keep shared locks on read-only participants and foreign-key parents.
 *
 * When fewer than two distinct models are bound, or when a callback invokes an
 * opaque/unknown callable, the call site is left untouched and falls back to the
 * enclosing handler's broad `writeModels`.
 */
export function scopeGeneratedModelEditCallbacks(
  handlerSource: string,
  dependencyLocals: string,
  dependencyImports: string,
  modelBindingNames: Readonly<Record<string, string>> | undefined,
  eventBindingPaths: readonly string[] = [],
): ScopedModelEditCallbacksResult {
  if (!modelBindingNames) {
    return { source: handlerSource, locals: dependencyLocals, helper: '' };
  }
  const { editBindings, modelPaths, modelNames } = classifyModelBindings(modelBindingNames);
  if (editBindings.size === 0 || modelNames.size < 2) {
    return { source: handlerSource, locals: dependencyLocals, helper: '' };
  }
  const localFunctions = new Map<string, ts.FunctionLikeDeclaration>();
  if (dependencyLocals.trim()) {
    const localsFile = ts.createSourceFile('callback-locals.ts', dependencyLocals, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    collectTopLevelFunctions(localsFile, localFunctions);
  }
  const externalImports = collectExternalImports(dependencyImports);
  const events = new Set(eventBindingPaths);

  const rewrittenSource = rewriteModelEditSites(
    handlerSource,
    'callback-handler.ts',
    editBindings,
    modelPaths,
    localFunctions,
    externalImports,
    events,
    true,
  );
  const rewrittenLocals = rewriteModelEditSites(
    dependencyLocals,
    'callback-locals.ts',
    editBindings,
    modelPaths,
    localFunctions,
    externalImports,
    events,
    false,
  );
  if (!rewrittenSource.changed && !rewrittenLocals.changed) {
    return { source: handlerSource, locals: dependencyLocals, helper: '' };
  }
  return {
    source: rewrittenSource.text,
    locals: rewrittenLocals.text,
    helper: `${scopeHelperSource}\n`,
  };
}
