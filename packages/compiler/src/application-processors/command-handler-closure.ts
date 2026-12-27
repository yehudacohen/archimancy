import type { ApplicationCommandHandlerNode, ApplicationGraph, Diagnostic } from '@archimancy/core';
import ts from 'typescript';

// Matches the runtime globals supplied by generated command processors
// (mirrors `application-route-source.ts` in @archimancy/archimancy so compile
// and runtime closure checks never drift).
const COMMAND_HANDLER_ALLOWED_GLOBALS = new Set<string>([
  'AbortController', 'AbortSignal', 'AggregateError', 'Array', 'ArrayBuffer', 'Atomics',
  'BigInt', 'BigInt64Array', 'BigUint64Array', 'Blob', 'Boolean', 'Buffer',
  'CustomEvent', 'DOMException', 'DataView', 'Date', 'Error', 'EvalError',
  'Event', 'EventTarget', 'Float32Array', 'Float64Array', 'FormData', 'Function',
  'Headers', 'Infinity', 'Int16Array', 'Int32Array', 'Int8Array', 'Intl',
  'Iterator', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise',
  'Proxy', 'RangeError', 'ReadableStream', 'ReferenceError', 'Reflect',
  'RegExp', 'Request', 'Response', 'Set', 'SharedArrayBuffer', 'String',
  'Symbol', 'SyntaxError', 'TextDecoder', 'TextEncoder', 'TransformStream',
  'TypeError', 'URIError', 'Uint16Array', 'Uint32Array', 'Uint8Array',
  'Uint8ClampedArray', 'URL', 'URLSearchParams', 'WeakMap', 'WeakSet',
  'WritableStream', 'atob', 'btoa', 'clearImmediate', 'clearInterval',
  'clearTimeout', 'console', 'crypto', 'decodeURI', 'decodeURIComponent',
  'encodeURI', 'encodeURIComponent', 'fetch', 'globalThis', 'isFinite',
  'isNaN', 'parseFloat', 'parseInt', 'performance', 'process',
  'queueMicrotask', 'setImmediate', 'setInterval', 'setTimeout',
  'structuredClone', 'undefined',
]);

function isBlockScopedDeclarationList(flags: ts.NodeFlags): boolean {
  return (flags & (ts.NodeFlags.BlockScoped | ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing)) !== 0;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      collectBindingNames(element.name, out);
    }
  }
}

function visitBindingInitializers(
  name: ts.BindingName,
  visit: (node: ts.Node) => void,
): void {
  if (ts.isIdentifier(name)) return;
  for (const element of name.elements) {
    if (!ts.isBindingElement(element)) continue;
    if (element.propertyName && ts.isComputedPropertyName(element.propertyName)) {
      visit(element.propertyName.expression);
    }
    visitBindingInitializers(element.name, visit);
    if (element.initializer) visit(element.initializer);
  }
}

function collectHoistedFunctionScopeNames(node: ts.Node, out: Set<string>): void {
  const visit = (current: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(current)
      || ts.isFunctionExpression(current)
      || ts.isArrowFunction(current)
      || ts.isMethodDeclaration(current)
      || ts.isGetAccessorDeclaration(current)
      || ts.isSetAccessorDeclaration(current)
      || ts.isConstructorDeclaration(current)
    ) {
      if (ts.isFunctionDeclaration(current) && current.name) {
        out.add(current.name.text);
      }
      return;
    }
    if (ts.isVariableStatement(current)) {
      if (!isBlockScopedDeclarationList(current.declarationList.flags)) {
        for (const decl of current.declarationList.declarations) {
          collectBindingNames(decl.name, out);
        }
      }
    } else if (ts.isForStatement(current) && current.initializer && ts.isVariableDeclarationList(current.initializer)) {
      if (!isBlockScopedDeclarationList(current.initializer.flags)) {
        for (const decl of current.initializer.declarations) {
          collectBindingNames(decl.name, out);
        }
      }
    } else if (
      (ts.isForInStatement(current) || ts.isForOfStatement(current))
      && ts.isVariableDeclarationList(current.initializer)
    ) {
      if (!isBlockScopedDeclarationList(current.initializer.flags)) {
        for (const decl of current.initializer.declarations) {
          collectBindingNames(decl.name, out);
        }
      }
    }
    ts.forEachChild(current, visit);
  };
  ts.forEachChild(node, visit);
}

function collectBlockScopeNames(statements: readonly ts.Statement[], out: Set<string>): void {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      if (isBlockScopedDeclarationList(statement.declarationList.flags)) {
        for (const decl of statement.declarationList.declarations) {
          collectBindingNames(decl.name, out);
        }
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      out.add(statement.name.text);
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      out.add(statement.name.text);
    } else if (ts.isEnumDeclaration(statement)) {
      out.add(statement.name.text);
    }
  }
}

function collectLoopInitializerNames(
  initializer: ts.ForInitializer | undefined,
  out: Set<string>,
): void {
  if (!initializer || !ts.isVariableDeclarationList(initializer)) return;
  if (!isBlockScopedDeclarationList(initializer.flags)) return;
  for (const decl of initializer.declarations) {
    collectBindingNames(decl.name, out);
  }
}

function isFunctionLikeWithBody(node: ts.Node): node is ts.FunctionLikeDeclarationBase {
  return (
    ts.isFunctionDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node)
    || ts.isGetAccessorDeclaration(node)
    || ts.isSetAccessorDeclaration(node)
    || ts.isConstructorDeclaration(node)
  );
}

function isIdentifierValueReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return false;
  if (ts.isGetAccessorDeclaration(parent) && parent.name === node) return false;
  if (ts.isSetAccessorDeclaration(parent) && parent.name === node) return false;
  if (ts.isEnumMember(parent) && parent.name === node) return false;
  if (ts.isLabeledStatement(parent) && parent.label === node) return false;
  if (ts.isBreakOrContinueStatement(parent) && parent.label === node) return false;
  if (ts.isMetaProperty(parent)) return false;
  if (ts.isTypeOfExpression(parent)) return false;
  if (ts.isParameter(parent) && parent.name === node) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
  if (ts.isFunctionExpression(parent) && parent.name === node) return false;
  if (ts.isClassDeclaration(parent) && parent.name === node) return false;
  if (ts.isClassExpression(parent) && parent.name === node) return false;
  if (ts.isEnumDeclaration(parent) && parent.name === node) return false;
  if (ts.isTypeReferenceNode(parent) || ts.isTypeParameterDeclaration(parent)) return false;
  if (ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent)) return false;
  return true;
}

/**
 * Finds free runtime value identifiers referenced by a serialized model command
 * handler expression that are not lexically declared or in `allowed`.
 */
export function findUnsupportedCommandHandlerIdentifiers(
  handlerSource: string,
  allowed: ReadonlySet<string>,
): readonly string[] {
  const source = handlerSource.trim();
  if (!source) return [];
  const file = ts.createSourceFile(
    'archimancy-command-handler.ts',
    `const __archimancyHandler = (${source});`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const statement = file.statements[0];
  if (!statement || !ts.isVariableStatement(statement)) return [];
  const initializer = statement.declarationList.declarations[0]?.initializer;
  if (!initializer) return [];

  const unresolved = new Set<string>();
  const isBound = (name: string, scopes: readonly ReadonlySet<string>[]): boolean => {
    if (COMMAND_HANDLER_ALLOWED_GLOBALS.has(name) || allowed.has(name)) return true;
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      if (scopes[index]?.has(name)) return true;
    }
    return false;
  };

  const visit = (node: ts.Node, scopes: readonly ReadonlySet<string>[]): void => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      return;
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
      visit(node.expression, scopes);
      return;
    }
    if (isFunctionLikeWithBody(node)) {
      const paramScope = new Set<string>();
      if (!ts.isArrowFunction(node)) paramScope.add('arguments');
      if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) {
        paramScope.add(node.name.text);
      }
      // Evaluate each parameter's default initializer against outer scopes and
      // preceding parameters only (never later parameters or body-hoisted vars).
      const paramScopes = [...scopes, paramScope];
      for (const param of node.parameters) {
        visitBindingInitializers(param.name, (child) => visit(child, paramScopes));
        if (param.initializer) visit(param.initializer, paramScopes);
        collectBindingNames(param.name, paramScope);
      }
      const fnScope = new Set<string>(paramScope);
      if (node.body && ts.isBlock(node.body)) {
        collectHoistedFunctionScopeNames(node.body, fnScope);
        collectBlockScopeNames(node.body.statements, fnScope);
      }
      const nextScopes = [...scopes, fnScope];
      if (node.body) {
        if (ts.isBlock(node.body)) {
          for (const stmt of node.body.statements) visit(stmt, nextScopes);
        } else {
          visit(node.body, nextScopes);
        }
      }
      return;
    }
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const classScope = new Set<string>();
      if (node.name) classScope.add(node.name.text);
      const nextScopes = [...scopes, classScope];
      for (const heritage of node.heritageClauses ?? []) {
        if (heritage.token === ts.SyntaxKind.ExtendsKeyword) {
          for (const type of heritage.types) visit(type.expression, scopes);
        }
      }
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) {
          visit(member.name.expression, scopes);
        }
        if (ts.isPropertyDeclaration(member) && member.initializer) {
          visit(member.initializer, nextScopes);
        } else if (ts.isClassStaticBlockDeclaration(member)) {
          visit(member.body, nextScopes);
        } else if (
          ts.isMethodDeclaration(member)
          || ts.isGetAccessorDeclaration(member)
          || ts.isSetAccessorDeclaration(member)
          || ts.isConstructorDeclaration(member)
        ) {
          visit(member, nextScopes);
        }
      }
      return;
    }
    if (ts.isBlock(node)) {
      const blockScope = new Set<string>();
      collectBlockScopeNames(node.statements, blockScope);
      const nextScopes = [...scopes, blockScope];
      for (const stmt of node.statements) visit(stmt, nextScopes);
      return;
    }
    if (ts.isForStatement(node)) {
      const loopScope = new Set<string>();
      collectLoopInitializerNames(node.initializer, loopScope);
      const nextScopes = [...scopes, loopScope];
      if (node.initializer) visit(node.initializer, nextScopes);
      if (node.condition) visit(node.condition, nextScopes);
      if (node.incrementor) visit(node.incrementor, nextScopes);
      visit(node.statement, nextScopes);
      return;
    }
    if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      const loopScope = new Set<string>();
      collectLoopInitializerNames(node.initializer, loopScope);
      const nextScopes = [...scopes, loopScope];
      visit(node.expression, scopes);
      visit(node.statement, nextScopes);
      return;
    }
    if (ts.isCatchClause(node)) {
      const catchScope = new Set<string>();
      if (node.variableDeclaration) {
        collectBindingNames(node.variableDeclaration.name, catchScope);
      }
      const nextScopes = [...scopes, catchScope];
      if (node.variableDeclaration) {
        visitBindingInitializers(node.variableDeclaration.name, (child) => visit(child, nextScopes));
      }
      visit(node.block, nextScopes);
      return;
    }
    if (ts.isSwitchStatement(node)) {
      const switchScope = new Set<string>();
      for (const clause of node.caseBlock.clauses) {
        collectBlockScopeNames(clause.statements, switchScope);
      }
      visit(node.expression, scopes);
      const nextScopes = [...scopes, switchScope];
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) visit(clause.expression, nextScopes);
        for (const stmt of clause.statements) visit(stmt, nextScopes);
      }
      return;
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      if (!isBound(node.name.text, scopes)) unresolved.add(node.name.text);
      if (node.objectAssignmentInitializer) visit(node.objectAssignmentInitializer, scopes);
      return;
    }
    if (ts.isIdentifier(node)) {
      if (isIdentifierValueReference(node) && !isBound(node.text, scopes)) {
        unresolved.add(node.text);
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, scopes));
  };

  visit(initializer, []);
  return [...unresolved].sort();
}

function bindingRoot(identifier: string): string {
  return identifier.split('.')[0] ?? identifier;
}

function commandHandlerAllowedIdentifiers(handler: ApplicationCommandHandlerNode): ReadonlySet<string> {
  const allowed = new Set<string>();
  for (const binding of handler.eventBindings ?? []) allowed.add(bindingRoot(binding.identifier));
  for (const binding of handler.commandBindings ?? []) allowed.add(bindingRoot(binding.identifier));
  for (const binding of handler.transaction.modelBindings ?? []) allowed.add(bindingRoot(binding.identifier));
  if (handler.beforeCommit) {
    allowed.add('__archimancyBeforeCommit');
    allowed.add('__archimancyRunBeforeCommit');
    for (const binding of handler.queryBindings ?? []) allowed.add(bindingRoot(binding.identifier));
  }
  return allowed;
}

/**
 * Compile-time mirror of `validateApplicationCommandHandlerClosure`: fails
 * fast when a serialized model command handler without `handlerCallback`
 * references module-scope identifiers unavailable in the generated runtime.
 */
export function diagnoseApplicationCommandHandlerClosures(
  graph: ApplicationGraph,
): readonly Diagnostic[] {
  const modelNameById = new Map<string, string>();
  const commandNameById = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind === 'model') modelNameById.set(node.id, node.name);
    else if (node.kind === 'command') commandNameById.set(node.id, node.name);
  }
  const diagnostics: Diagnostic[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== 'commandHandler' || node.handlerCallback) continue;
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      node.handlerSource,
      commandHandlerAllowedIdentifiers(node),
    );
    if (unsupported.length === 0) continue;
    const modelName = modelNameById.get(node.model.nodeId) ?? node.model.nodeId;
    const commandName = commandNameById.get(node.command.nodeId) ?? node.command.nodeId;
    diagnostics.push({
      severity: 'error',
      code: 'COMPATIBILITY_FAILED',
      message: `APPLICATION_COMMAND_HANDLER_CLOSURE_INVALID: Model ${modelName} command ${commandName} handler references module-scope identifier(s) that are not available inside the generated runtime: ${unsupported.join(', ')}.`,
      recovery: {
        summary: 'Keep deterministic helpers inside the handler, emit only declared event/command bindings, or move reusable helpers to module scope so they can be bundled with the command handler.',
      },
    });
  }
  return diagnostics;
}
