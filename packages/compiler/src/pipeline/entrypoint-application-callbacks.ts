// typecast-file-boundary: TypeScript AST nodes are narrowed by syntax kind before callback declarations and imports are inspected.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { applicationFeedCallbackOptions } from '@archimancy/core';
import ts from 'typescript';
import { transformSync } from '../bundling/compiler-esbuild-api.js';
import {
  formatActionableCompilerDiagnostic,
  sourceSpanFromTsNode,
} from '../diagnostics/actionable-diagnostic.js';

const compilerGeneratedSourceMetadataMarker = Symbol('archimancy.compilerGeneratedSourceMetadata');
const javascriptCallbackMetadataCache = new Map<string, string>();
const maximumJavascriptCallbackMetadataEntries = 4_096;
let callbackProvenanceReadObserver: ((path: string, source: string) => void) | undefined;

/** @internal Synchronously observe external source files read by callback provenance resolution. */
export function withCallbackProvenanceReadObserver<T>(
  observer: (path: string, source: string) => void,
  use: () => T,
): T {
  const previous = callbackProvenanceReadObserver;
  callbackProvenanceReadObserver = observer;
  try {
    return use();
  } finally {
    callbackProvenanceReadObserver = previous;
  }
}

/**
 * Marks a source-location property created by this compiler pass. The marker
 * lives only on the in-memory AST node, so authored TypeScript cannot forge it
 * with a lookalike object, Symbol.for key, spread, or alias.
 */
export function compilerGeneratedSourceMetadataProperty(
  name: 'file' | 'sourceFile',
  value: string,
): ts.PropertyAssignment {
  const property = ts.factory.createPropertyAssignment(name, ts.factory.createStringLiteral(value));
  Object.defineProperty(property, compilerGeneratedSourceMetadataMarker, { value: true });
  return property;
}

/** Internal instrumentation seam: recognizes only compiler-factory AST nodes. */
export function isCompilerGeneratedSourceMetadataProperty(
  node: ts.Node,
): node is ts.PropertyAssignment {
  return ts.isPropertyAssignment(node)
    && Reflect.get(node, compilerGeneratedSourceMetadataMarker) === true;
}

const applicationCallbackProperties: Readonly<Record<string, readonly string[]>> = {
  query: ['authorize', 'run'],
  view: ['authorize', 'run', 'kubernetes.project'],
  stream: ['partitionBy', 'authorize'],
  subscription: ['authorize'],
  projection: ['project'],
  gateway: ['authorizeCommand', 'deployment.authenticate'],
  on: ['reconcile', 'created', 'updated', 'deleted', 'statusChanged', 'finalize.handler'],
};

/** Preserves callback source provenance while esbuild evaluates an application entrypoint. */
export function decorateApplicationCallbackArguments(
  node: ts.CallExpression,
  file: ts.SourceFile,
  sourceFile: string,
  visit: ts.Visitor,
  maintainedProviderTokenOwner = false,
  providerRuntimeOnly = false,
): readonly ts.Expression[] | undefined {
  if (providerRuntimeOnly && !isApplicationProviderRuntimeRegistrar(node.expression, file)) return undefined;
  // Capture a nominal guard at its declaration before an optimizer changes
  // Function#toString. The later `validate: Token.accepts` registration must
  // preserve this defining source and the exact same function identity.
  const tokenRegistrar = applicationProviderTokenRegistrar(
    node.expression, file, maintainedProviderTokenOwner,
  );
  if (tokenRegistrar && node.arguments.length === 1) {
    const argument = node.arguments[0];
    if (argument && ts.isObjectLiteralExpression(argument)) {
      const visited = ts.visitNode(argument, visit);
      if (visited && ts.isObjectLiteralExpression(visited)) {
        return [ts.factory.updateObjectLiteralExpression(visited,
          visited.properties.map((property, index) => {
            const original = argument.properties[index];
            if (!original || objectPropertyName(original.name) !== 'accepts') return property;
            const callback = ts.isPropertyAssignment(original)
              ? original.initializer
              : ts.isShorthandPropertyAssignment(original)
                ? original.name
                : undefined;
            const defined = callback && (
              ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)
              || (ts.isIdentifier(callback)
                && lexicalApplicationCallbackResolution(callback, file))
            );
            // `options.accepts` forwarding is optional and carries no defining
            // source. Never decorate it or manufacture callback provenance.
            return defined || (ts.isMethodDeclaration(original) && original.body)
              ? decorateApplicationCallbackProperty(original, file, sourceFile,
                  tokenRegistrar, 'accepts')
              : property;
          }))];
      }
    }
  }
  // A provider-private constructor is executed only by generated selected
  // workloads, but it still needs the same authored-source provenance as an
  // HTTP or workflow callback. Discovery bundles otherwise rename its
  // module-local helpers before `defineApplicationProviderRuntime` can close
  // the generated constructor module over them.
  if (
    isApplicationProviderRuntimeRegistrar(node.expression, file)
    && node.arguments.length === 2
    && ts.isObjectLiteralExpression(node.arguments[1] as ts.Expression)
  ) {
    return node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === 1 && ts.isObjectLiteralExpression(visited)
        ? decorateApplicationCallbackObject(
            visited,
            ['construct', 'validate'],
            file,
            sourceFile,
            'defineApplicationProviderRuntime',
          )
        : visited;
    });
  }
  if (
    ts.isIdentifier(node.expression)
    && (node.arguments.length === 3 || node.arguments.length === 4)
    && isApplicationWorkflowRegistrar(node.expression, file)
  ) {
    const callbackIndex = node.arguments.length - 1;
    const optionsIndex = node.arguments.length === 4 ? 2 : -1;
    const argumentsWithCallbacks = node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === callbackIndex && isApplicationCallbackExpression(visited)
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            'workflow',
            'handler',
          )
        : visited;
    });
    const analysis = directApplicationCallAnalysis(
      node.arguments[callbackIndex] as ts.Expression,
      file,
      sourceFile,
      'workflow',
    );
    const captures = analysis.calls.map((candidate) =>
      ts.visitNode(candidate, visit) as ts.Expression);
    if (captures.length > 0) {
      const generatedProperty = ts.factory.createPropertyAssignment(
        '__generatedCalls',
        ts.factory.createArrayLiteralExpression(captures),
      );
      const generatedBindings = ts.factory.createPropertyAssignment(
        '__generatedBindings',
        ts.factory.createObjectLiteralExpression(
          captures
            .map((capture) =>
              ts.factory.createPropertyAssignment(
                ts.factory.createStringLiteral(capture.getText(file)),
                capture,
              )),
        ),
      );
      const generatedObjectOperations = analysis.objectOperations.size > 0
        ? ts.factory.createPropertyAssignment(
            '__generatedObjectOperations',
            ts.factory.createObjectLiteralExpression(
              [...analysis.objectOperations.entries()].map(([identifier, operations]) =>
                ts.factory.createPropertyAssignment(
                  ts.factory.createStringLiteral(identifier),
                  ts.factory.createArrayLiteralExpression(
                    operations.map((operation) => ts.factory.createStringLiteral(operation)),
                  ),
                )),
            ),
          )
        : undefined;
      if (optionsIndex === -1) {
        argumentsWithCallbacks.splice(
          callbackIndex,
          0,
          ts.factory.createObjectLiteralExpression([
            generatedProperty,
            generatedBindings,
            ...(generatedObjectOperations ? [generatedObjectOperations] : []),
          ]),
        );
      } else {
        const options = argumentsWithCallbacks[optionsIndex];
        if (
          options
          && ts.isObjectLiteralExpression(options)
          && !options.properties.some(
            (property) => objectPropertyName(property.name) === '__generatedCalls',
          )
        ) {
          argumentsWithCallbacks[optionsIndex] =
            ts.factory.updateObjectLiteralExpression(options, [
              ...options.properties,
              generatedProperty,
              generatedBindings,
              ...(generatedObjectOperations ? [generatedObjectOperations] : []),
            ]);
        }
      }
    }
    return argumentsWithCallbacks;
  }
  if (
    ts.isIdentifier(node.expression)
    && node.expression.text === 'schedule'
    && node.arguments.length === 2
    && isApplicationCallbackExpression(node.arguments[1] as ts.Expression)
  ) {
    return node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      if (index === 0 && ts.isObjectLiteralExpression(visited)) {
        // The principal-authority revalidator is a schedule-control callback too.
        return decorateApplicationCallbackObject(visited, ['authority.revalidate'], file, sourceFile, 'schedule');
      }
      return index === 1
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            'schedule',
            'handler',
          )
        : visited;
    });
  }
  // `feed(id, { key, entity, version, poll: { fetch }, resync: { page, complete, retire }, page: { state, complete }, handle })`:
  // every callback the feed node carries (`applicationFeedCallbackOptions`) has its imports captured.
  if (
    ts.isIdentifier(node.expression)
    && node.expression.text === 'feed'
    && node.arguments.length === 2
    && ts.isObjectLiteralExpression(node.arguments[1] as ts.Expression)
  ) {
    return node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === 1 && ts.isObjectLiteralExpression(visited)
        ? decorateApplicationCallbackObject(visited, Object.values(applicationFeedCallbackOptions), file, sourceFile, 'feed')
        : visited;
    });
  }
  if (!ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (
    (node.expression.name.text === 'from'
      || (node.expression.name.text === 'fromEvidence' && ts.isIdentifier(node.expression.expression)
        && node.expression.expression.text === 'IdentityProvider')) &&
    ts.isIdentifier(node.expression.expression) &&
    (node.expression.expression.text === 'IdentityProvider' ||
      node.expression.expression.text === 'OAuthAuthorizationServer' ||
      node.expression.expression.text === 'Authorization')
  ) {
    const registrar = node.expression.expression.text;
    const callbackProperty = registrar === 'IdentityProvider' ? 'authenticate' : 'decide';
    const callbackIndex = registrar === 'OAuthAuthorizationServer' ? 1 : 0;
    const optionsIndex = registrar === 'OAuthAuthorizationServer' ? 2 : 1;
    return node.arguments.map((argument, index) => {
      // typecast: identity/authorization constructors have fixed callback and options positions.
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === callbackIndex
        ? decorateApplicationCallbackExpression(visited, file, sourceFile, registrar, callbackProperty)
        : index === optionsIndex && ts.isObjectLiteralExpression(visited)
          ? decorateApplicationCallbackObject(visited, registrar === 'IdentityProvider' ? ['ready', 'handle'] : ['ready'], file, sourceFile, registrar)
          : visited;
    });
  }
  const registrar = node.expression.name.text;
  if (
    node.arguments.length === 1
    && isApplicationCallbackExpression(node.arguments[0] as ts.Expression)
  ) {
    const actorRegistrar = classifyApplicationActorHandlerRegistrar(
      node.expression.expression,
      file,
      sourceFile,
      registrar,
    );
    if (actorRegistrar === 'unresolvable') {
      const receiverExpression = node.expression.expression.getText(file);
      const receiverKind = ts.SyntaxKind[node.expression.expression.kind] ?? 'Expression';
      throw new Error(
        formatActionableCompilerDiagnostic({
          code: 'ACTOR_HANDLER_REGISTRAR_UNRESOLVABLE',
          summary: `ACTOR_HANDLER_REGISTRAR_UNRESOLVABLE: Actor handler registration "${node.expression.getText(file)}(...)" in ${sourceFile} uses a non-resolvable dynamic receiver that the compiler cannot statically instrument.`,
          location: sourceSpanFromTsNode(file, node.expression, sourceFile),
          expression: receiverExpression,
          reason: `The receiver before \`.on.${registrar}\` is a dynamic ${receiverKind}, so static analysis cannot prove which \`app.actor(...)\` definition owns this handler.`,
          hint: `Bind the actor to a static local or imported identifier and register handlers directly on that identifier as \`MyActor.on.${registrar}(handler)\`.`,
          example: `export const MyActor = app.actor('my-actor', { /* protocol */ });\nMyActor.on.${registrar}(async (input, context) => { /* ... */ });`,
        }),
      );
    }
    if (actorRegistrar === 'actor') {
      return node.arguments.map((argument, index) => {
        const visited = ts.visitNode(argument, visit) as ts.Expression;
        return index === 0
          ? decorateApplicationCallbackExpression(
              visited,
              file,
              sourceFile,
              'Actor.on',
              registrar,
            )
          : visited;
      });
    }
  }
  if (
    (registrar === 'post' || registrar === 'postPublic' || registrar === 'webhook')
    && isApplicationHttpPostRegistrar(node.expression.expression, file)
    && node.arguments.length === 4
    && ts.isObjectLiteralExpression(node.arguments[2] as ts.Expression)
    && isApplicationCallbackExpression(node.arguments[3] as ts.Expression)
  ) {
    const registrarName = registrar === 'webhook'
      ? 'app.http.webhook'
      : registrar === 'postPublic' ? 'app.http.postPublic' : 'app.http.post';
    const rawContract = node.arguments[2] as ts.ObjectLiteralExpression;
    const contract = ts.visitNode(
      rawContract,
      visit,
    ) as ts.ObjectLiteralExpression;
    const handler = node.arguments[3] as ts.Expression;
    const authentication = registrar === 'webhook'
      ? rawContract.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property)
            && objectPropertyName(property.name) === 'authenticate'
            && isApplicationCallbackExpression(property.initializer),
        )?.initializer
      : undefined;
    const verificationContract = registrar === 'webhook'
      ? rawContract.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property)
            && objectPropertyName(property.name) === 'verification'
            && ts.isObjectLiteralExpression(property.initializer),
        )?.initializer
      : undefined;
    const verification = verificationContract && ts.isObjectLiteralExpression(verificationContract)
      ? verificationContract.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property)
            && objectPropertyName(property.name) === 'respond'
            && isApplicationCallbackExpression(property.initializer),
        )?.initializer
      : undefined;
    const analyses = [handler, ...(authentication ? [authentication] : []), ...(verification ? [verification] : [])]
      .map((callback) =>
        directApplicationCallAnalysis(
          callback,
          file,
          sourceFile,
          registrarName,
        ));
    const calls = analyses.flatMap((analysis) => analysis.calls)
      .filter(
        (candidate, index, candidates) =>
          candidates.findIndex(
            (other) => other.getText(file) === candidate.getText(file),
          ) === index,
      );
    const awaited = analyses.flatMap((analysis) => analysis.awaited)
      .filter(
        (candidate, index, candidates) =>
          candidates.findIndex(
            (other) => other.getText(file) === candidate.getText(file),
          ) === index,
      );
    const captures = calls.map((candidate) =>
      ts.visitNode(candidate, visit) as ts.Expression);
    const generated = captures.length === 0
      ? []
      : [
          ts.factory.createPropertyAssignment(
            '__generatedCalls',
            ts.factory.createArrayLiteralExpression(captures),
          ),
          ts.factory.createPropertyAssignment(
            '__generatedBindings',
            ts.factory.createObjectLiteralExpression(
              captures.map((capture) =>
                ts.factory.createPropertyAssignment(
                  ts.factory.createStringLiteral(capture.getText(file)),
                  capture,
                )),
            ),
          ),
          ...(awaited.length > 0
            ? [
                ts.factory.createPropertyAssignment(
                  '__generatedAwaitedCalls',
                  ts.factory.createObjectLiteralExpression(
                    awaited.map((capture) =>
                      ts.factory.createPropertyAssignment(
                        ts.factory.createStringLiteral(capture.getText(file)),
                        ts.visitNode(capture, visit) as ts.Expression,
                      )),
                  ),
                ),
              ]
            : []),
        ];
    return node.arguments.map((argument, index) => {
      if (index === 2) {
        const decorated = decorateApplicationCallbackObject(
          contract,
          registrar === 'postPublic' ? [] : registrar === 'webhook' ? ['authenticate', 'verification.respond'] : ['authorize'],
          file,
          sourceFile,
          registrarName,
        );
        return ts.factory.updateObjectLiteralExpression(decorated, [
          ...decorated.properties,
          ...generated,
        ]);
      }
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === 3
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            registrarName,
            'handler',
          )
        : visited;
    });
  }
  const functionNativeLifecycleRegistrar =
    (registrar === 'create'
      || registrar === 'update'
      || registrar === 'delete')
    && isResourceReconcileRegistrar(node.expression.expression);
  // Model.operation(name, options, handler): a declared domain operation whose
  // handler runs inside its record's create transaction, like beforeCommit.
  const modelOperationRegistrar =
    registrar === 'operation'
    && node.arguments.length === 3
    && ts.isStringLiteralLike(node.arguments[0] as ts.Expression)
    && ts.isObjectLiteralExpression(node.arguments[1] as ts.Expression)
    && isApplicationCallbackExpression(node.arguments[2] as ts.Expression);
  // application.command(name, options, handler): gateway-admissible transactional
  // command whose handler and options callbacks preserve module closure provenance.
  const applicationCommandRegistrar =
    registrar === 'command'
    && node.arguments.length === 3
    && ts.isStringLiteralLike(node.arguments[0] as ts.Expression)
    && ts.isObjectLiteralExpression(node.arguments[1] as ts.Expression)
    && isApplicationCallbackExpression(node.arguments[2] as ts.Expression);
  if (
    registrar === 'reconcile'
    && isResourceReconcileRegistrar(node.expression.expression)
    && node.arguments.length === 1
    && isApplicationCallbackExpression(node.arguments[0] as ts.Expression)
  ) {
    return node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === 0
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            'Resource.on.reconcile',
            'handler',
          )
        : visited;
    });
  }
  // application.job(id, contract, options, handler): a finite Job whose handler's captures are analyzed like a task's.
  const applicationJobRegistrar =
    registrar === 'job'
    && node.arguments.length === 4
    && ts.isStringLiteralLike(node.arguments[0] as ts.Expression)
    && isApplicationCallbackExpression(node.arguments[3] as ts.Expression);
  if (
    registrar === 'task'
    || registrar === 'workflow'
    || registrar === 'process'
    || registrar === 'onEvent'
    || registrar === 'onBatch'
    || registrar === 'schedule'
    || registrar === 'agent'
    || registrar === 'beforeCommit'
    || modelOperationRegistrar
    || applicationCommandRegistrar
    || applicationJobRegistrar
    || functionNativeLifecycleRegistrar
  ) {
    const argumentsWithCallbacks = node.arguments.map((argument, index) => {
      // typecast: the TypeScript visitor preserves expression arguments while recursively instrumenting their children.
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      if (index === 1 && applicationCommandRegistrar && ts.isObjectLiteralExpression(visited)) {
        return decorateApplicationCallbackObject(
          visited,
          ['key', 'idempotencyKey', 'missing.initialize'],
          file,
          sourceFile,
          'app.command',
        );
      }
      const callbackIndex = registrar === 'onEvent' || registrar === 'onBatch' || registrar === 'process' || registrar === 'beforeCommit' || modelOperationRegistrar || applicationCommandRegistrar || applicationJobRegistrar
        ? node.arguments.length - 1
        : registrar === 'schedule'
          ? 1
        : functionNativeLifecycleRegistrar
          ? node.arguments.length - 1
        : registrar === 'workflow'
          ? node.arguments.length - 1
          : 2;
      return index === callbackIndex && isApplicationCallbackExpression(visited)
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            registrar === 'process' || registrar === 'onEvent' || registrar === 'onBatch'
              ? `stream.${registrar}`
              : registrar === 'schedule'
                ? 'schedule'
              : modelOperationRegistrar
                ? 'Model.operation'
              : applicationCommandRegistrar
                ? 'app.command'
              : functionNativeLifecycleRegistrar
                ? `Model.on.${registrar}`
                : registrar,
            'handler',
          )
        : visited;
    });
    const capturePositions = registrar === 'agent'
      ? { options: 1, callback: 2 }
      : registrar === 'workflow'
      ? {
          options:
            node.arguments.length === 4
              ? 2
              : applicationFunctionNativeWorkflowContract(
                    node.arguments[1],
                  )
                ? -2
                : 1,
          callback: node.arguments.length - 1,
        }
      : registrar === 'onEvent' || registrar === 'onBatch'
        ? { options: node.arguments.length === 1 ? -1 : 0, callback: node.arguments.length - 1 }
      : registrar === 'schedule'
        ? { options: 0, callback: 1 }
      : registrar === 'beforeCommit'
          ? { options: 0, callback: 1 }
      : modelOperationRegistrar || applicationCommandRegistrar
          ? { options: 1, callback: 2 }
        : functionNativeLifecycleRegistrar
          ? {
              options: node.arguments.length === 2 ? 0 : 1,
              callback: node.arguments.length - 1,
            }
        : registrar === 'process'
          ? { options: node.arguments.length === 2 ? 0 : 1, callback: node.arguments.length - 1 }
        : applicationJobRegistrar
          ? { options: 2, callback: 3 }
          : undefined;
    if (capturePositions && node.arguments[capturePositions.callback]) {
      const analysis = directApplicationCallAnalysis(
        node.arguments[capturePositions.callback] as ts.Expression,
        file,
        sourceFile,
        registrar,
      );
      const captures = analysis.calls.map((candidate) =>
        ts.visitNode(candidate, visit) as ts.Expression);
      if (captures.length > 0) {
        const generatedProperty = ts.factory.createPropertyAssignment(
          '__generatedCalls',
          ts.factory.createArrayLiteralExpression(captures),
        );
        const generatedBindings = ts.factory.createPropertyAssignment(
          '__generatedBindings',
          ts.factory.createObjectLiteralExpression(
            captures
              .map((capture) =>
                ts.factory.createPropertyAssignment(
                  ts.factory.createStringLiteral(capture.getText(file)),
                  capture,
                )),
          ),
        );
        const generatedModelBindings = registrar === 'beforeCommit' || modelOperationRegistrar || applicationCommandRegistrar
          ? ts.factory.createPropertyAssignment(
              '__generatedModelBindings',
              ts.factory.createObjectLiteralExpression(
                captures
                  .map((capture) =>
                    ts.factory.createPropertyAssignment(
                      ts.factory.createStringLiteral(capture.getText(file)),
                      capture,
                    )),
                ),
            )
          : undefined;
        const generatedAwaitedCalls =
          analysis.awaited.length > 0
            ? ts.factory.createPropertyAssignment(
                '__generatedAwaitedCalls',
                ts.factory.createObjectLiteralExpression(
                  analysis.awaited.map((capture) =>
                    ts.factory.createPropertyAssignment(
                      ts.factory.createStringLiteral(capture.getText(file)),
                      ts.visitNode(capture, visit) as ts.Expression,
                    )),
                ),
              )
            : undefined;
        const generatedObjectOperations =
          (registrar === 'workflow' || registrar === 'task' || applicationJobRegistrar)
          && analysis.objectOperations.size > 0
            ? ts.factory.createPropertyAssignment(
                '__generatedObjectOperations',
                ts.factory.createObjectLiteralExpression(
                  [...analysis.objectOperations.entries()].map(([identifier, operations]) =>
                    ts.factory.createPropertyAssignment(
                      ts.factory.createStringLiteral(identifier),
                      ts.factory.createArrayLiteralExpression(
                        operations.map((operation) => ts.factory.createStringLiteral(operation)),
                      ),
                    )),
                ),
              )
            : undefined;
        if (capturePositions.options === -1) {
          argumentsWithCallbacks.unshift(ts.factory.createObjectLiteralExpression([
            generatedProperty,
            generatedBindings,
            ...(generatedModelBindings ? [generatedModelBindings] : []),
            ...(generatedAwaitedCalls ? [generatedAwaitedCalls] : []),
            ...(generatedObjectOperations ? [generatedObjectOperations] : []),
          ]));
        } else if (capturePositions.options === -2) {
          argumentsWithCallbacks.splice(
            capturePositions.callback,
            0,
            ts.factory.createObjectLiteralExpression([
              generatedProperty,
              generatedBindings,
              ...(generatedModelBindings ? [generatedModelBindings] : []),
              ...(generatedAwaitedCalls ? [generatedAwaitedCalls] : []),
              ...(generatedObjectOperations ? [generatedObjectOperations] : []),
            ]),
          );
        } else {
          const options = argumentsWithCallbacks[capturePositions.options];
          if (
            options
            && ts.isObjectLiteralExpression(options)
            && !options.properties.some((property) => objectPropertyName(property.name) === '__generatedCalls')
          ) {
            argumentsWithCallbacks[capturePositions.options] = ts.factory.updateObjectLiteralExpression(options, [
              ...options.properties,
              generatedProperty,
              generatedBindings,
              ...(generatedModelBindings ? [generatedModelBindings] : []),
              ...(generatedAwaitedCalls ? [generatedAwaitedCalls] : []),
              ...(generatedObjectOperations ? [generatedObjectOperations] : []),
            ]);
          }
        }
      }
    }
    // A transactional handler's writes through its context's participant clients, so the runtime reads those models
    // for edit: `context.models.Ledger.get(k)` then `context.models.Ledger.patch(k)` takes turns instead of upgrading.
    if (
      capturePositions
      && capturePositions.options >= 0
      && (registrar === 'beforeCommit' || modelOperationRegistrar || applicationCommandRegistrar)
    ) {
      const resolvedCallback = analyzableApplicationCallback(node.arguments[capturePositions.callback] as ts.Expression, file);
      const writeModes = resolvedCallback
        ? callbackContextModelWriteModes(resolvedCallback)
        : { mutated: [] as readonly string[], createOnly: [] as readonly string[] };
      const contextModelWrites = [
        ...writeModes.mutated,
        ...writeModes.createOnly.map((name) => `create:${name}`),
      ];
      const options = argumentsWithCallbacks[capturePositions.options];
      if (
        contextModelWrites.length > 0
        && options
        && ts.isObjectLiteralExpression(options)
        && !options.properties.some((property) => objectPropertyName(property.name) === '__generatedContextModelWrites')
      ) {
        argumentsWithCallbacks[capturePositions.options] = ts.factory.updateObjectLiteralExpression(options, [
          ...options.properties,
          ts.factory.createPropertyAssignment(
            '__generatedContextModelWrites',
            ts.factory.createArrayLiteralExpression(contextModelWrites.map((name) => ts.factory.createStringLiteral(name))),
          ),
        ]);
      }
    }
    return argumentsWithCallbacks;
  }
  if (
    (registrar === 'query' || registrar === 'view') &&
    node.arguments.length === 2 &&
    isApplicationCallbackExpression(node.arguments[1] as ts.Expression)
  ) {
    const contract = node.arguments[0] as ts.Expression;
    const modelNativeKubernetes = ts.isObjectLiteralExpression(contract)
      && contract.properties.some((property) => objectPropertyName(property.name) === 'select');
    return node.arguments.map((argument, index) => {
      // typecast: the TypeScript visitor preserves expression arguments while recursively instrumenting their children.
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      if (index === 0 && ts.isObjectLiteralExpression(visited)) {
        return decorateApplicationCallbackObject(
          visited,
          modelNativeKubernetes
            ? [
                'authorize',
                'select.namespace',
                'select.labelSelector',
                'select.fieldSelector',
                'select.where',
                'select.orderBy',
                'select.limit',
              ]
            : ['authorize', 'kubernetes.project'],
          file,
          sourceFile,
          registrar,
        );
      }
      return index === 1
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            registrar,
            modelNativeKubernetes ? 'kubernetes.project' : 'run',
            undefined,
            !modelNativeKubernetes && ts.isObjectLiteralExpression(contract)
              ? applicationCallbackQueryDatabase(contract, registrar) : undefined,
          )
        : visited;
    });
  }
  if (
    registrar === 'project'
    && node.arguments.length === 2
    && isApplicationCallbackExpression(node.arguments[1] as ts.Expression)
  ) {
    return node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === 1
        ? decorateApplicationCallbackExpression(
            visited,
            file,
            sourceFile,
            registrar,
            'transform',
          )
        : visited;
    });
  }
  if (
    registrar === 'publish'
    && node.arguments.length === 3
    && isApplicationCallbackExpression(node.arguments[2] as ts.Expression)
  ) {
    return node.arguments.map((argument, index) => {
      const visited = ts.visitNode(argument, visit) as ts.Expression;
      return index === 2
        ? decorateApplicationCallbackExpression(visited, file, sourceFile, 'event.publish', 'transform')
        : visited;
    });
  }
  if (
    registrar === 'partitionBy'
    && node.arguments.length === 1
    && isApplicationCallbackExpression(node.arguments[0] as ts.Expression)
  ) {
    return [decorateApplicationCallbackExpression(
      ts.visitNode(node.arguments[0] as ts.Expression, visit) as ts.Expression,
      file,
      sourceFile,
      'lakehouse.partitionBy',
      'partition',
    )];
  }
  // A property-access call can have any JavaScript member name. Looking it up
  // directly on a normal object accidentally exposes Object.prototype entries
  // such as `toLocaleString`, `constructor`, and `valueOf` as if they were
  // callback registrar definitions. JSX-heavy application modules exercise
  // these ordinary methods frequently, so require an authored registry entry.
  const properties = Object.hasOwn(
    applicationCallbackProperties,
    registrar,
  )
    ? applicationCallbackProperties[registrar]
    : undefined;
  if (!properties) return undefined;
  const optionsIndex = node.arguments.length === 1 ? 0 : 1;
  return node.arguments.map((argument, index) => {
    // typecast: the TypeScript visitor preserves expression arguments while recursively instrumenting their children.
    const visited = ts.visitNode(argument, visit) as ts.Expression;
    if (index !== optionsIndex || !ts.isObjectLiteralExpression(visited)) return visited;
    const decorated = decorateApplicationCallbackObject(
      visited,
      properties,
      file,
      sourceFile,
      registrar,
    );
    if (
      registrar !== 'query'
      && registrar !== 'view'
    ) return decorated;
    const original = node.arguments[optionsIndex];
    if (!original || !ts.isObjectLiteralExpression(original)) return decorated;
    const run = original.properties.find(
      (property): property is ts.PropertyAssignment =>
        ts.isPropertyAssignment(property)
        && objectPropertyName(property.name) === 'run'
        && isApplicationCallbackExpression(property.initializer),
    )?.initializer;
    if (!run) return decorated;
    const analysis = directApplicationCallAnalysis(
      run,
      file,
      sourceFile,
      registrar,
    );
    const captureCandidates = [
      ...analysis.calls,
      ...applicationQueryProviderArgumentCaptures(run),
    ].filter(
      (candidate, index, candidates) =>
        candidates.findIndex(
          (other) => other.getText(file) === candidate.getText(file),
        ) === index,
    );
    const captures = captureCandidates.map(
      (candidate) => ts.visitNode(candidate, visit) as ts.Expression,
    );
    if (
      captures.length === 0
      || decorated.properties.some(
        (property) => objectPropertyName(property.name) === '__generatedCalls',
      )
    ) return decorated;
    return ts.factory.updateObjectLiteralExpression(decorated, [
      ...decorated.properties,
      ts.factory.createPropertyAssignment(
        '__generatedCalls',
        ts.factory.createArrayLiteralExpression(captures),
      ),
      ts.factory.createPropertyAssignment(
        '__generatedBindings',
        ts.factory.createObjectLiteralExpression(
          captures.map((capture) =>
            ts.factory.createPropertyAssignment(
              ts.factory.createStringLiteral(capture.getText(file)),
              capture,
            )),
        ),
      ),
    ]);
  });
}

/** Exact public registrar or declaration-owned maintained token factory. */
function applicationProviderTokenRegistrar(
  expression: ts.Expression,
  file: ts.SourceFile,
  maintainedProviderTokenOwner: boolean,
): 'defineApplicationProvider' | 'applicationQualifiableProviderToken' | undefined {
  if (!ts.isIdentifier(expression)) return undefined;
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.importClause?.isTypeOnly
      || !statement.importClause?.namedBindings
      || !ts.isNamedImports(statement.importClause.namedBindings)) continue;
    const imported = statement.importClause.namedBindings.elements.find(
      element => !element.isTypeOnly && element.name.text === expression.text,
    );
    const name = imported?.propertyName?.text ?? imported?.name.text;
    if (statement.moduleSpecifier.text === '@archimancy/archimancy'
      && name === 'defineApplicationProvider') return name;
    if (maintainedProviderTokenOwner
      && statement.moduleSpecifier.text === './application-provider-qualification.js'
      && name === 'applicationQualifiableProviderToken') return name;
  }
  return undefined;
}

/**
 * Recognize only a named import of the public authoring registrar. An
 * application-local function with the same spelling must remain ordinary
 * JavaScript and must never gain compiler metadata as a side effect.
 */
function isApplicationProviderRuntimeRegistrar(
  expression: ts.Expression,
  file: ts.SourceFile,
): boolean {
  if (!ts.isIdentifier(expression)) return false;
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== '@archimancy/archimancy'
      || statement.importClause?.isTypeOnly
      || !statement.importClause?.namedBindings
      || !ts.isNamedImports(statement.importClause.namedBindings)
    ) continue;
    const imported = statement.importClause.namedBindings.elements.find(
      (element) => !element.isTypeOnly && element.name.text === expression.text,
    );
    if (
      imported
      && (imported.propertyName?.text ?? imported.name.text)
        === 'defineApplicationProviderRuntime'
    ) return true;
  }
  return false;
}

function isApplicationHttpPostRegistrar(
  expression: ts.Expression,
  file: ts.SourceFile,
): boolean {
  const isHttpRegistrar = (candidate: ts.Expression): boolean =>
    ts.isCallExpression(candidate)
    && ts.isPropertyAccessExpression(candidate.expression)
    && candidate.expression.name.text === 'http';
  if (isHttpRegistrar(expression)) return true;
  if (!ts.isIdentifier(expression)) return false;
  const binding = authoredRegistrarBinding(expression, file);
  return binding.kind === 'initializer' && isHttpRegistrar(binding.expression);
}

/**
 * The application's workflow registrar however the author reaches it:
 * `application.workflow`, a module builder's `current.workflow`, an alias of
 * either under any local name, an imported alias, or a destructured
 * `{ workflow }` binding. Only bindings decide; the local name never does.
 */
function isApplicationWorkflowRegistrar(
  expression: ts.Expression,
  file: ts.SourceFile,
): boolean {
  const isWorkflowMember = (candidate: ts.Expression): boolean => {
    const unwrapped = unwrapParenthesizedExpression(candidate);
    return ts.isPropertyAccessExpression(unwrapped) && unwrapped.name.text === 'workflow';
  };
  const unwrapped = unwrapParenthesizedExpression(expression);
  if (isWorkflowMember(unwrapped)) return true;
  if (!ts.isIdentifier(unwrapped)) return false;
  const binding = authoredRegistrarBinding(unwrapped, file);
  return binding.kind === 'initializer'
    ? isWorkflowMember(binding.expression)
    : binding.kind === 'member' && binding.name === 'workflow';
}

type AuthoredRegistrarBinding =
  /** `const local = <expression>`, or an imported binding's exported initializer. */
  | { readonly kind: 'initializer'; readonly expression: ts.Expression }
  /** `const { name: local } = owner`, or the same pattern as a parameter. */
  | { readonly kind: 'member'; readonly name: string }
  | { readonly kind: 'unresolved' };

function authoredBindingFromName(
  binding: ts.BindingName,
  initializer: ts.Expression | undefined,
  name: string,
): AuthoredRegistrarBinding {
  if (ts.isIdentifier(binding)) {
    return initializer ? { kind: 'initializer', expression: initializer } : { kind: 'unresolved' };
  }
  if (ts.isObjectBindingPattern(binding)) {
    const element = binding.elements.find((candidate) =>
      ts.isIdentifier(candidate.name) && candidate.name.text === name);
    const member = element && !element.dotDotDotToken
      ? element.propertyName ? objectPropertyName(element.propertyName) : name
      : undefined;
    if (member) return { kind: 'member', name: member };
  }
  return { kind: 'unresolved' };
}

/**
 * Resolves an identifier used as a registrar to its nearest authored binding.
 * A registrar may be declared inside an installer, not just at module scope,
 * and a parameter/local shadow must never inherit a same-named outer
 * registrar. An unshadowed import resolves through its static provenance
 * (including named re-exports); the defining module is never evaluated.
 */
function authoredRegistrarBinding(
  identifier: ts.Identifier,
  file: ts.SourceFile,
): AuthoredRegistrarBinding {
  const name = identifier.text;
  const fromStatements = (statements: readonly ts.Statement[]): AuthoredRegistrarBinding | undefined => {
    for (const statement of statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (bindingNameContains(declaration.name, name)) {
          return authoredBindingFromName(declaration.name, declaration.initializer, name);
        }
      }
    }
    return undefined;
  };
  let scope: ts.Node | undefined = identifier.parent;
  while (scope) {
    if (ts.isFunctionLike(scope)) {
      const parameter = scope.parameters.find(candidate => bindingNameContains(candidate.name, name));
      if (parameter) return authoredBindingFromName(parameter.name, undefined, name);
    }
    if (namedLexicalScopeBinds(scope, name)) return { kind: 'unresolved' };
    if (ts.isCatchClause(scope) && scope.variableDeclaration
      && bindingNameContains(scope.variableDeclaration.name, name)) return { kind: 'unresolved' };
    if ((ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope))
      && scope.initializer && ts.isVariableDeclarationList(scope.initializer)
      && scope.initializer.declarations.some(declaration => bindingNameContains(declaration.name, name))) {
      return { kind: 'unresolved' };
    }
    const statements = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope)
      ? scope.statements : ts.isCaseBlock(scope) ? scope.clauses.flatMap(clause => [...clause.statements]) : undefined;
    if (statements) {
      const selected = fromStatements(statements);
      if (selected) return selected;
      if (callbackResolutionFromStatements(statements, name) !== undefined) {
        if (ts.isSourceFile(scope) && applicationCallbackIsImported(name, file)) break;
        return { kind: 'unresolved' };
      }
    }
    // A var in a nested statement still shadows an outer receiver for this
    // whole function. Never borrow module provenance for that uncertain local.
    if (ts.isFunctionLike(scope) && functionDeclaresVar(scope, name)) return { kind: 'unresolved' };
    scope = scope.parent;
  }
  // Internal factory AST nodes may have no parents. Keep module-level
  // resolution for that representation without overriding authored shadows.
  if (!identifier.parent) {
    const selected = fromStatements(file.statements);
    if (selected) return selected;
  }
  const imported = importedApplicationCallbackProvenance(identifier, file, file.fileName);
  const initializer = imported?.source ? parseExpressionInitializer(imported.source, imported.file) : undefined;
  return initializer ? { kind: 'initializer', expression: initializer } : { kind: 'unresolved' };
}

/** A method/accessor name is a property, never the body's lexical self name. */
function namedLexicalScopeBinds(node: ts.Node, name: string): boolean {
  return (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)
    || ts.isClassDeclaration(node) || ts.isClassExpression(node))
    && node.name?.text === name;
}


function functionDeclaresVar(owner: ts.Node, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || (node !== owner && ts.isFunctionLike(node))) return;
    if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)
      && node.declarations.some(declaration => bindingNameContains(declaration.name, name))) {
      found = true; return;
    }
    ts.forEachChild(node, visit);
  };
  visit(owner);
  return found;
}

function applicationFunctionNativeWorkflowContract(
  expression: ts.Expression | undefined,
): boolean {
  if (!expression || !ts.isObjectLiteralExpression(expression)) return false;
  const properties = new Set(
    expression.properties.map((property) => objectPropertyName(property.name)),
  );
  return properties.has('input') && properties.has('output');
}

function isResourceReconcileRegistrar(expression: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expression)) return false;
  if (expression.name.text === 'on') return true;
  return expression.name.text === 'context'
    && ts.isPropertyAccessExpression(expression.expression)
    && expression.expression.name.text === 'on';
}

const nonActorLifecycleOnMembers = new Set([
  'create',
  'update',
  'delete',
  'reconcile',
  'finalize',
]);

function unwrapParenthesizedExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function isActorFactoryExpression(expression: ts.Expression): boolean {
  const unwrapped = unwrapParenthesizedExpression(expression);
  if (!ts.isCallExpression(unwrapped)) return false;
  const factory = unwrapped.expression;
  if (ts.isIdentifier(factory) && factory.text === 'createApplicationActor') {
    return true;
  }
  return ts.isPropertyAccessExpression(factory) && factory.name.text === 'actor';
}

function parseExpressionInitializer(source: string, fileName: string): ts.Expression | undefined {
  const declarationFile = ts.createSourceFile(
    fileName,
    `const __archimancyRef = ${source};`,
    ts.ScriptTarget.Latest,
    true,
  );
  const statement = declarationFile.statements[0];
  return statement && ts.isVariableStatement(statement)
    ? statement.declarationList.declarations[0]?.initializer
    : undefined;
}

function actorPropertyExpressionFromObjectLiteral(
  initializer: ts.Expression | undefined,
  propertyName: string,
): ts.Expression | undefined {
  if (!initializer) return undefined;
  const unwrapped = unwrapParenthesizedExpression(initializer);
  if (!ts.isObjectLiteralExpression(unwrapped)) return undefined;
  for (const property of unwrapped.properties) {
    if (ts.isPropertyAssignment(property) && objectPropertyName(property.name) === propertyName) {
      return property.initializer;
    }
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === propertyName) {
      return property.name;
    }
  }
  return undefined;
}

function isActorInitializerInFile(
  initializer: ts.Expression | undefined,
  file: ts.SourceFile | undefined,
  sourceFile: string,
  visitedModules: Set<string>,
): boolean {
  if (!initializer) return false;
  if (isActorFactoryExpression(initializer)) return true;
  const unwrapped = unwrapParenthesizedExpression(initializer);
  if (!ts.isIdentifier(unwrapped)) return false;
  const visitKey = `${sourceFile}#${unwrapped.text}`;
  if (visitedModules.has(visitKey)) return false;
  visitedModules.add(visitKey);
  const targetFile = file ?? (existsSync(sourceFile)
    ? ts.createSourceFile(sourceFile, readFileSync(sourceFile, 'utf8'), ts.ScriptTarget.Latest, true)
    : undefined);
  if (!targetFile) return false;
  return resolveIdentifierActorBinding(
    ts.factory.createIdentifier(unwrapped.text),
    targetFile,
    sourceFile,
    visitedModules,
  );
}

function actorBindingFromStatements(
  statements: readonly ts.Statement[],
  name: string,
  visited = new Set<string>(),
): boolean | undefined {
  if (visited.has(name)) return false;
  visited.add(name);
  for (const statement of statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!bindingNameContains(declaration.name, name)) continue;
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return false;
      if (isActorFactoryExpression(declaration.initializer)) return true;
      const unwrapped = unwrapParenthesizedExpression(declaration.initializer);
      if (ts.isIdentifier(unwrapped)) {
        return actorBindingFromStatements(statements, unwrapped.text, visited);
      }
      return false;
    }
  }
  return undefined;
}

function importedNamespaceActorProvenance(
  namespaceName: string,
  propertyName: string,
  file: ts.SourceFile,
  sourceFile: string,
): ApplicationCallbackProvenance | undefined {
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.importClause) {
      continue;
    }
    const bindings = statement.importClause.namedBindings;
    if (!bindings || !ts.isNamespaceImport(bindings) || bindings.name.text !== namespaceName) continue;
    const target = resolveCallbackModule(sourceFile, statement.moduleSpecifier.text);
    if (!target) return undefined;
    return callbackDeclarationProvenance(target, propertyName, new Set());
  }
  return undefined;
}

function resolveIdentifierActorBinding(
  identifier: ts.Identifier,
  file: ts.SourceFile,
  sourceFile: string,
  visitedModules = new Set<string>(),
): boolean {
  let scope: ts.Node | undefined = identifier.parent;
  while (scope) {
    if (ts.isFunctionLike(scope)
      && scope.parameters.some((parameter) => bindingNameContains(parameter.name, identifier.text))) {
      return false;
    }
    if (namedLexicalScopeBinds(scope, identifier.text)) return false;
    if (ts.isCatchClause(scope) && scope.variableDeclaration
      && bindingNameContains(scope.variableDeclaration.name, identifier.text)) {
      return false;
    }
    if ((ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope))
      && scope.initializer && ts.isVariableDeclarationList(scope.initializer)
      && scope.initializer.declarations.some((declaration) => bindingNameContains(declaration.name, identifier.text))) {
      return false;
    }
    const statements = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope)
      ? scope.statements
      : ts.isCaseBlock(scope)
        ? scope.clauses.flatMap((clause) => [...clause.statements])
        : undefined;
    if (statements) {
      const local = actorBindingFromStatements(statements, identifier.text);
      if (local !== undefined) return local;
      if (callbackResolutionFromStatements(statements, identifier.text) !== undefined) {
        if (ts.isSourceFile(scope) && applicationCallbackIsImported(identifier.text, file)) break;
        return false;
      }
    }
    if (ts.isFunctionLike(scope) && functionDeclaresVar(scope, identifier.text)) return false;
    scope = scope.parent;
  }
  if (!identifier.parent) {
    const moduleLocal = actorBindingFromStatements(file.statements, identifier.text);
    if (moduleLocal !== undefined) return moduleLocal;
  }
  const imported = importedApplicationCallbackProvenance(identifier, file, sourceFile);
  if (!imported?.source) return false;
  const initializer = parseExpressionInitializer(imported.source, imported.file);
  return isActorInitializerInFile(initializer, undefined, imported.file, visitedModules);
}

function resolvePropertyActorBinding(
  receiver: ts.PropertyAccessExpression,
  file: ts.SourceFile,
  sourceFile: string,
): boolean {
  if (!ts.isIdentifier(receiver.expression)) return false;
  const containerName = receiver.expression.text;
  const propertyName = receiver.name.text;
  const visitedModules = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== containerName) continue;
      const propExpr = actorPropertyExpressionFromObjectLiteral(declaration.initializer, propertyName);
      if (propExpr) return isActorInitializerInFile(propExpr, file, sourceFile, visitedModules);
    }
  }
  const namespaceImport = importedNamespaceActorProvenance(containerName, propertyName, file, sourceFile);
  if (namespaceImport?.source) {
    const initializer = parseExpressionInitializer(namespaceImport.source, namespaceImport.file);
    if (isActorInitializerInFile(initializer, undefined, namespaceImport.file, visitedModules)) return true;
  }
  const importedContainer = importedApplicationCallbackProvenance(receiver.expression, file, sourceFile);
  if (importedContainer?.source) {
    const initializer = parseExpressionInitializer(importedContainer.source, importedContainer.file);
    const propExpr = actorPropertyExpressionFromObjectLiteral(initializer, propertyName);
    if (propExpr) return isActorInitializerInFile(propExpr, undefined, importedContainer.file, visitedModules);
  }
  return false;
}

function classifyApplicationActorHandlerRegistrar(
  expression: ts.Expression,
  file: ts.SourceFile,
  sourceFile: string,
  memberName: string,
): 'actor' | 'unresolvable' | 'other' {
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'on') {
    return 'other';
  }
  const receiver = expression.expression;
  if (isActorFactoryExpression(receiver)) return 'actor';
  if (ts.isIdentifier(receiver)) {
    return resolveIdentifierActorBinding(receiver, file, sourceFile) ? 'actor' : 'other';
  }
  if (ts.isPropertyAccessExpression(receiver)) {
    return resolvePropertyActorBinding(receiver, file, sourceFile) ? 'actor' : 'other';
  }
  if (nonActorLifecycleOnMembers.has(memberName)) {
    return 'other';
  }
  return 'unresolvable';
}

interface DirectApplicationCallAnalysis {
  readonly calls: readonly ts.Expression[];
  readonly awaited: readonly ts.Expression[];
  readonly returned: readonly ts.Expression[];
  readonly objectOperations: ReadonlyMap<string, readonly string[]>;
  /**
   * Module values passed as call arguments to a helper the analysis cannot follow (an imported helper, or one
   * reached through a bound parameter). They are metadata only: the runtime keeps one solely when it is a plain
   * record of models, which the transaction inference then binds model by model.
   */
  readonly argumentCaptures?: readonly ts.Expression[];
  /** Identities of argument captures held only inside a literal argument whose root is an import of the module. */
  readonly importedNestedArgumentCaptures?: readonly string[];
}

/**
 * Provider operations may receive another qualified provider as structured
 * input. Lakehouse queries use this to select the exact dataset without a
 * second dependency declaration. Preserve that inert handle alongside the
 * called operation so placement and target IAM remain resource-scoped.
 */
function applicationQueryProviderArgumentCaptures(
  callback: ts.Expression,
): readonly ts.Expression[] {
  const captures: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {

      if (
        ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'query'
        && (
          ts.isIdentifier(node.expression.expression)
          || ts.isPropertyAccessExpression(node.expression.expression)
        )
      ) captures.push(node.expression.expression);
      for (const argument of node.arguments) {
        if (!ts.isObjectLiteralExpression(argument)) continue;
        for (const property of argument.properties) {
          if (
            !ts.isPropertyAssignment(property)
            || objectPropertyName(property.name) !== 'dataset'
          ) continue;
          if (
            ts.isIdentifier(property.initializer)
            || ts.isPropertyAccessExpression(property.initializer)
          ) captures.push(property.initializer);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(callback);
  return captures;
}

type AnalyzableApplicationCallback =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | (ts.FunctionDeclaration & { readonly body: ts.Block });

/**
 * Attaches dependency metadata to top-level functions after their module has
 * initialized. Importing modules can therefore recover transitive capability
 * leaves without requiring private helper dependencies to be re-exported.
 */
export function applicationCallbackDependencyMetadataStatements(
  file: ts.SourceFile,
  sourceFile: string,
): readonly ts.Statement[] {
  return [...applicationCallbackDependencyMetadataStatementsByName(
    file,
    sourceFile,
    sourceFile.split(/[\\/]/).at(-1) ?? sourceFile,
  ).values()].flat();
}

/**
 * Returns compiler metadata keyed by the declaration that owns it. The
 * instrumentation pass places these statements immediately after the
 * declaration, so same-module authority and tool registrations observe the
 * exact same decorated function as imported consumers.
 */
export function applicationCallbackDependencyMetadataStatementsByName(
  file: ts.SourceFile,
  sourceFile: string,
  moduleIdentity: string,
  deferDependencyValueReads = true,
): ReadonlyMap<string, readonly ts.Statement[]> {
  const statements = new Map<string, readonly ts.Statement[]>();
  const exported = exportedApplicationCallableNames(file);
  for (const [name, callable] of topLevelApplicationCallables(file)) {
    const callback = ts.factory.createIdentifier(name);
    const analysis = directApplicationCallAnalysis(
      callback,
      file,
      sourceFile,
      'application helper',
      deferDependencyValueReads,
    );
    const awaited = new Set(
      analysis.awaited.map((candidate) => applicationNodeText(candidate, file)),
    );
    const returned = new Set(
      analysis.returned.map((candidate) => applicationNodeText(candidate, file)),
    );
    const argumentCaptures = new Set((analysis.argumentCaptures ?? []).map(candidate => applicationNodeText(candidate, file)));
    const dependencies = [
      ...analysis.calls,
      ...(analysis.argumentCaptures ?? []),
    ].map((candidate) => {
      const identifier = applicationNodeText(candidate, file);
      return ts.factory.createObjectLiteralExpression([
        ...(argumentCaptures.has(identifier) ? [ts.factory.createPropertyAssignment('argument', ts.factory.createTrue())] : []),
        ...(analysis.importedNestedArgumentCaptures?.includes(identifier)
          ? [ts.factory.createPropertyAssignment('importedNested', ts.factory.createTrue())] : []),
        ts.factory.createPropertyAssignment(
          'identifier',
          ts.factory.createStringLiteral(identifier),
        ),
        ts.factory.createPropertyAssignment('value', candidate),
        ts.factory.createPropertyAssignment(
          'awaited',
          awaited.has(identifier)
            ? ts.factory.createTrue()
            : ts.factory.createFalse(),
        ),
        ts.factory.createPropertyAssignment(
          'returned',
          returned.has(identifier)
            ? ts.factory.createTrue()
            : ts.factory.createFalse(),
        ),
        ...applicationObjectOperationsMetadata(
          identifier,
          analysis.objectOperations,
        ),
      ]);
    });
    const ownedStatements: ts.Statement[] = [
      applicationCallbackDeclarationSourceStatement(
        callback,
        name,
        callable,
        sourceFile,
        declaredQueryDatabaseImport(callable, file),
      ),
      ts.factory.createExpressionStatement(
        ts.factory.createCallExpression(
          ts.factory.createPropertyAccessExpression(
            ts.factory.createIdentifier('Object'),
            'defineProperty',
          ),
          undefined,
          [
            callback,
            ts.factory.createCallExpression(
              ts.factory.createPropertyAccessExpression(
                ts.factory.createIdentifier('Symbol'),
                'for',
              ),
              undefined,
              [
                ts.factory.createStringLiteral(
                  'archimancy.applicationCallbackDependencies',
                ),
              ],
            ),
            ts.factory.createObjectLiteralExpression([
              ts.factory.createPropertyAssignment(
                'configurable',
                ts.factory.createTrue(),
              ),
              deferDependencyValueReads
                ? ts.factory.createPropertyAssignment(
                    'get',
                    ts.factory.createArrowFunction(
                      undefined,
                      undefined,
                      [],
                      undefined,
                      ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                      ts.factory.createArrayLiteralExpression(dependencies),
                    ),
                  )
                : ts.factory.createPropertyAssignment(
                    'value',
                    ts.factory.createArrayLiteralExpression(dependencies),
                  ),
            ]),
          ],
        ),
      ),
    ];
    const functionOperation = applicationFunctionOperationMetadata(
      name,
      callable,
      sourceFile,
      moduleIdentity,
      exported.has(name),
    );
    if (functionOperation) {
      ownedStatements.push(functionOperation);
    }
    statements.set(name, ownedStatements);
  }
  return statements;
}

function applicationCallbackDeclarationSourceStatement(
  callback: ts.Identifier,
  name: string,
  callable: AnalyzableApplicationCallback,
  sourceFile: string,
  databaseImport?: QueryDatabaseImport,
): ts.Statement {
  const position = callable.getSourceFile().getLineAndCharacterOfPosition(
    callable.getStart(callable.getSourceFile()),
  );
  return ts.factory.createExpressionStatement(
    ts.factory.createCallExpression(
      ts.factory.createPropertyAccessExpression(
        ts.factory.createIdentifier('Object'),
        'defineProperty',
      ),
      undefined,
      [
        callback,
        ts.factory.createCallExpression(
          ts.factory.createPropertyAccessExpression(
            ts.factory.createIdentifier('Symbol'),
            'for',
          ),
          undefined,
          [ts.factory.createStringLiteral('archimancy.applicationCallbackDeclarationSource')],
        ),
        ts.factory.createObjectLiteralExpression([
          ts.factory.createPropertyAssignment('configurable', ts.factory.createTrue()),
          ts.factory.createPropertyAssignment('value', ts.factory.createObjectLiteralExpression([
            compilerGeneratedSourceMetadataProperty('file', sourceFile),
            ts.factory.createPropertyAssignment('line', ts.factory.createNumericLiteral(position.line + 1)),
            ts.factory.createPropertyAssignment('column', ts.factory.createNumericLiteral(position.character + 1)),
            ts.factory.createPropertyAssignment('name', ts.factory.createStringLiteral(name)),
            ...(databaseImport ? [queryDatabaseImportProperty(databaseImport, true)] : []),
          ])),
        ]),
      ],
    ),
  );
}

function applicationFunctionOperationMetadata(
  name: string,
  callable: AnalyzableApplicationCallback,
  sourceFile: string,
  moduleIdentity: string,
  exported: boolean,
): ts.Statement | undefined {
  if (!exported) return undefined;
  if (callable.parameters.length !== 1) return undefined;
  const input = applicationSchemaExpressionForType(callable.parameters[0]?.type);
  const output = applicationSchemaExpressionForReturnType(callable.type);
  if (!input || !output) return undefined;
  const callback = ts.factory.createIdentifier(name);
  const contract = ts.factory.createObjectLiteralExpression([
    ts.factory.createPropertyAssignment(
      'apiVersion',
      ts.factory.createStringLiteral('archimancy.operation/v1alpha1'),
    ),
    ts.factory.createPropertyAssignment(
      'kind',
      ts.factory.createStringLiteral('applicationOperation'),
    ),
    ts.factory.createPropertyAssignment(
      'id',
      ts.factory.createStringLiteral(
        `archimancy://functions/${encodeURIComponent(`${moduleIdentity}#${name}`)}/operations/invoke`,
      ),
    ),
    ts.factory.createPropertyAssignment(
      'model',
      ts.factory.createStringLiteral('Function'),
    ),
    ts.factory.createPropertyAssignment(
      'name',
      ts.factory.createStringLiteral(name),
    ),
    ts.factory.createPropertyAssignment(
      'operation',
      ts.factory.createStringLiteral('custom'),
    ),
    ts.factory.createPropertyAssignment(
      'transport',
      ts.factory.createStringLiteral('command'),
    ),
    ts.factory.createPropertyAssignment(
      'version',
      ts.factory.createStringLiteral('v1'),
    ),
  ]);
  return ts.factory.createExpressionStatement(
    ts.factory.createCallExpression(
      ts.factory.createPropertyAccessExpression(
        ts.factory.createIdentifier('Object'),
        'defineProperty',
      ),
      undefined,
      [
        callback,
        ts.factory.createCallExpression(
          ts.factory.createPropertyAccessExpression(
            ts.factory.createIdentifier('Symbol'),
            'for',
          ),
          undefined,
          [
            ts.factory.createStringLiteral(
              'archimancy.generatedFunctionOperation',
            ),
          ],
        ),
        ts.factory.createObjectLiteralExpression([
          ts.factory.createPropertyAssignment(
            'configurable',
            ts.factory.createTrue(),
          ),
          ts.factory.createPropertyAssignment(
            'value',
            ts.factory.createObjectLiteralExpression([
              ts.factory.createPropertyAssignment('contract', contract),
              ts.factory.createPropertyAssignment(
                'schemas',
                ts.factory.createObjectLiteralExpression([
                  ts.factory.createPropertyAssignment('input', input),
                  ts.factory.createPropertyAssignment('output', output),
                ]),
              ),
              compilerGeneratedSourceMetadataProperty('sourceFile', sourceFile),
              ts.factory.createPropertyAssignment(
                'moduleIdentity',
                ts.factory.createStringLiteral(moduleIdentity),
              ),
            ]),
          ),
        ]),
      ],
    ),
  );
}

function exportedApplicationCallableNames(
  file: ts.SourceFile,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (
      (
        ts.isFunctionDeclaration(statement)
        || ts.isVariableStatement(statement)
      )
      && statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      )
    ) {
      for (const name of topLevelCallableNamesForExport(statement)) {
        names.add(name);
      }
    }
    if (
      ts.isExportDeclaration(statement)
      && statement.exportClause
      && ts.isNamedExports(statement.exportClause)
      && !statement.moduleSpecifier
    ) {
      for (const element of statement.exportClause.elements) {
        names.add(element.propertyName?.text ?? element.name.text);
      }
    }
  }
  return names;
}

function topLevelCallableNamesForExport(
  statement: ts.FunctionDeclaration | ts.VariableStatement,
): readonly string[] {
  if (ts.isFunctionDeclaration(statement)) {
    return statement.name ? [statement.name.text] : [];
  }
  return statement.declarationList.declarations.flatMap((declaration) =>
    ts.isIdentifier(declaration.name)
    && declaration.initializer
    && (
      ts.isArrowFunction(declaration.initializer)
      || ts.isFunctionExpression(declaration.initializer)
    )
      ? [declaration.name.text]
      : []);
}

function applicationSchemaExpressionForReturnType(
  type: ts.TypeNode | undefined,
): ts.Expression | undefined {
  if (
    type
    && ts.isTypeReferenceNode(type)
    && ts.isIdentifier(type.typeName)
    && type.typeName.text === 'Promise'
  ) {
    return applicationSchemaExpressionForType(type.typeArguments?.[0]);
  }
  return applicationSchemaExpressionForType(type);
}

function applicationSchemaExpressionForType(
  type: ts.TypeNode | undefined,
): ts.Expression | undefined {
  if (!type || !ts.isTypeQueryNode(type)) return undefined;
  let expression = type.exprName;
  if (
    ts.isQualifiedName(expression)
    && expression.right.text === 'infer'
  ) {
    expression = expression.left;
  }
  return entityNameExpression(expression);
}

function entityNameExpression(
  name: ts.EntityName,
): ts.Expression {
  return ts.isIdentifier(name)
    ? ts.factory.createIdentifier(name.text)
    : ts.factory.createPropertyAccessExpression(
        entityNameExpression(name.left),
        name.right.text,
      );
}

function directApplicationCallAnalysis(
  callback: ts.Expression,
  file: ts.SourceFile,
  sourceFile: string,
  registrar: string,
  ignoreMutableModuleState = false,
): DirectApplicationCallAnalysis {
  const resolved = analyzableApplicationCallback(callback, file);
  if (!resolved) {
    if (
      ts.isIdentifier(callback)
      && applicationCallbackIsImported(callback.text, file)
    ) {
      const importedProvenance = importedApplicationCallbackProvenance(
        callback,
        file,
        sourceFile,
      );
      if (importedProvenance) {
        return { calls: [callback], awaited: [], returned: [], objectOperations: new Map() };
      }
      const position = importedApplicationBindingPosition(callback.text, file);
      const callbackName = callback.getText(file) || callback.text;
      throw new Error(
        formatActionableCompilerDiagnostic({
          summary: `${registrar} callback ${callbackName} at ${sourceFile}:${position.line + 1}:${position.character + 1} cannot be analyzed for application dependencies.`,
          location: {
            file: sourceFile,
            line: position.line + 1,
            column: position.character + 1,
          },
          expression: callbackName,
          reason: `\`${callbackName}\` is imported from a module that static callback analysis could not resolve to a local TypeScript/JavaScript source file, so its captured model, query, and operation dependencies cannot be traced.`,
          hint: 'Import the handler from a statically resolvable local relative module, declare it inline or in the same file, or provide an explicit authority envelope.',
          example: `import { ${callbackName} } from './handlers/${callbackName}.js';\n// Or inline directly:\n${registrar}(/* contract */, async (input, context) => { /* ... */ });`,
        }),
      );
    }
    return { calls: [], awaited: [], returned: [], objectOperations: new Map() };
  }
  const resolvedBody = resolved.body;
  const localNames = new Set<string>();
  for (const parameter of resolved.parameters) collectBindingNames(parameter.name, localNames);
  if (resolved.name) localNames.add(resolved.name.text);
  if (ts.isIdentifier(callback)) localNames.add(callback.text);
  // Function declarations are hoisted and lexical bindings are visible for
  // the whole authored closure even when their declaration appears after a
  // call site. Collect them before dependency traversal so a local helper is
  // never emitted as a module-scope metadata value. The traversal still walks
  // each local helper body and captures any actual module dependencies it
  // reaches.
  collectFunctionLocalApplicationBindings(resolvedBody, localNames);
  const localConstInitializers = applicationLocalConstInitializers(resolvedBody);
  const candidates = new Map<string, ts.Expression>();
  const unconditionalCandidates = new Set<string>();
  const recordCandidate = (expression: ts.Expression, callNode: ts.Node): string => {
    const identity = applicationNodeText(expression, file);
    candidates.set(identity, expression);
    if (
      !ts.isOptionalChain(callNode)
      && !ts.isOptionalChain(expression)
      && !isGuardedApplicationEvaluation(callNode, resolvedBody)
    ) {
      unconditionalCandidates.add(identity);
    }
    return identity;
  };
  const awaited = new Map<string, ts.Expression>();
  const returned = new Map<string, ts.Expression>();
  const objectOperations = new Map<string, Set<string>>();
  const topLevelCallables = topLevelApplicationCallables(file);
  const mutableModuleState = ignoreMutableModuleState
    ? topLevelMutableApplicationBindings(file)
    : new Set<string>();
  const accessibleBindings = accessibleApplicationBindingsAtCallback(resolved, file);
  const resolvingHelpers = new Set<AnalyzableApplicationCallback>();
  // A module helper's parameter bound to an application handle at the call (`run(Feed)`, `run(source)` from a
  // helper that received it): a call on the parameter in the helper body reaches that handle.
  const handleParameters = new Map<string, ts.Expression>();
  const argumentCaptures = new Map<string, ts.Expression>();
  const unconditionalArgumentCaptures = new Set<string>();
  const directArgumentCaptures = new Set<string>();
  const importedNestedArgumentCaptures = new Set<string>();
  const unwrapHandleExpression = (expression: ts.Expression): ts.Expression => {
    let current = expression;
    while (
      ts.isParenthesizedExpression(current)
      || ts.isAsExpression(current)
      || ts.isSatisfiesExpression(current)
      || ts.isTypeAssertionExpression(current)
      || ts.isNonNullExpression(current)
    ) {
      current = current.expression;
    }
    return current;
  };
  const resolveHandleArgument = (
    argument: ts.Expression,
    scopedLocals: ReadonlySet<string>,
    scopedHandles: ReadonlyMap<string, ts.Expression>,
  ): ts.Expression | undefined => {
    const unwrapped = unwrapHandleExpression(argument);
    if (ts.isIdentifier(unwrapped) && scopedHandles.has(unwrapped.text)) {
      return scopedHandles.get(unwrapped.text);
    }
    if (!ts.isIdentifier(unwrapped) && !ts.isPropertyAccessExpression(unwrapped)) return undefined;
    const argumentRoot = expressionRootIdentifier(unwrapped);
    return argumentRoot
      && !scopedLocals.has(argumentRoot.text)
      && !mutableModuleState.has(argumentRoot.text)
      && !knownRuntimeGlobal(argumentRoot.text)
      && accessibleBindings.has(argumentRoot.text)
      ? unwrapped
      : undefined;
  };
  const handleArgument = (argument: ts.Expression): ts.Expression | undefined =>
    resolveHandleArgument(argument, localNames, handleParameters);
  const objectLiteralPropertyInitializer = (
    literal: ts.Expression | undefined,
    propertyName: string,
  ): ts.Expression | undefined => {
    if (!literal) return undefined;
    const unwrapped = unwrapHandleExpression(literal);
    if (!ts.isObjectLiteralExpression(unwrapped)) return undefined;
    for (const property of unwrapped.properties) {
      if (ts.isPropertyAssignment(property) && objectPropertyName(property.name) === propertyName) {
        return property.initializer;
      }
      if (ts.isShorthandPropertyAssignment(property) && property.name.text === propertyName) {
        return property.name;
      }
    }
    return undefined;
  };
  const arrayLiteralElementInitializer = (
    literal: ts.Expression | undefined,
    index: number,
  ): ts.Expression | undefined => {
    if (!literal) return undefined;
    const unwrapped = unwrapHandleExpression(literal);
    if (!ts.isArrayLiteralExpression(unwrapped)) return undefined;
    const element = unwrapped.elements[index];
    return element && !ts.isOmittedExpression(element) && !ts.isSpreadElement(element) ? element : undefined;
  };
  const bindBindingNameDefaults = (
    name: ts.BindingName,
    explicitSource: ts.Expression | undefined,
    defaultSource: ts.Expression | undefined,
    boundParameters: Map<string, ts.Expression | undefined>,
    callerLocals: ReadonlySet<string>,
    callerHandles: ReadonlyMap<string, ts.Expression>,
  ): void => {
    if (ts.isIdentifier(name)) {
      const bound = (explicitSource
        ? resolveHandleArgument(explicitSource, callerLocals, callerHandles)
        : undefined)
        ?? (defaultSource ? handleArgument(defaultSource) : undefined);
      if (!bound) return;
      if (!boundParameters.has(name.text)) boundParameters.set(name.text, handleParameters.get(name.text));
      handleParameters.set(name.text, bound);
      return;
    }
    if (ts.isObjectBindingPattern(name)) {
      for (const element of name.elements) {
        if (element.initializer) visit(element.initializer);
        if (element.dotDotDotToken) continue;
        const propKey = element.propertyName
          ? objectPropertyName(element.propertyName)
          : ts.isIdentifier(element.name) ? element.name.text : undefined;
        const nestedExplicit = propKey ? objectLiteralPropertyInitializer(explicitSource, propKey) : undefined;
        const nestedDefault = element.initializer
          ?? (propKey ? objectLiteralPropertyInitializer(defaultSource, propKey) : undefined);
        bindBindingNameDefaults(
          element.name,
          nestedExplicit,
          nestedDefault,
          boundParameters,
          callerLocals,
          callerHandles,
        );
      }
      return;
    }
    name.elements.forEach((element, index) => {
      if (!ts.isBindingElement(element)) return;
      if (element.initializer) visit(element.initializer);
      if (element.dotDotDotToken) return;
      const nestedExplicit = arrayLiteralElementInitializer(explicitSource, index);
      const nestedDefault = element.initializer ?? arrayLiteralElementInitializer(defaultSource, index);
      bindBindingNameDefaults(
        element.name,
        nestedExplicit,
        nestedDefault,
        boundParameters,
        callerLocals,
        callerHandles,
      );
    });
  };
  const bindParameterDefaults = (
    parameters: ts.NodeArray<ts.ParameterDeclaration>,
    callArguments?: ts.NodeArray<ts.Expression>,
    callerLocals: ReadonlySet<string> = localNames,
    callerHandles: ReadonlyMap<string, ts.Expression> = handleParameters,
  ): Map<string, ts.Expression | undefined> => {
    const boundParameters = new Map<string, ts.Expression | undefined>();
    parameters.forEach((parameter, index) => {
      if (parameter.initializer) visit(parameter.initializer);
      if (parameter.dotDotDotToken) return;
      const argument = callArguments?.[index];
      bindBindingNameDefaults(
        parameter.name,
        argument,
        parameter.initializer,
        boundParameters,
        callerLocals,
        callerHandles,
      );
    });
    return boundParameters;
  };
  const restoreBoundParameters = (boundParameters: Map<string, ts.Expression | undefined>): void => {
    for (const [name, previous] of boundParameters) {
      if (previous) handleParameters.set(name, previous);
      else handleParameters.delete(name);
    }
  };
  // Walking a helper body records into this analysis's maps and returns every
  // scope to its entry state, so its effect depends only on the helper and that
  // entry state. A helper reached again in the same state adds nothing: skip
  // the walk rather than re-walk its whole transitive helper graph per call.
  const walkedHelperStates = new Set<string>();
  const nodeOrdinals = new Map<ts.Node, number>();
  const nodeOrdinal = (node: ts.Node): number => {
    let ordinal = nodeOrdinals.get(node);
    if (ordinal === undefined) {
      ordinal = nodeOrdinals.size;
      nodeOrdinals.set(node, ordinal);
    }
    return ordinal;
  };
  const helperWalkState = (helper: AnalyzableApplicationCallback): string => JSON.stringify([
    nodeOrdinal(helper),
    [...localNames].sort(),
    [...handleParameters].map(([name, handle]) => [name, nodeOrdinal(handle)] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    [...resolvingHelpers].map(nodeOrdinal).sort((left, right) => left - right),
  ]);
  const visitTopLevelHelper = (
    helper: AnalyzableApplicationCallback,
    callNode: ts.CallExpression,
  ): void => {
    if (resolvingHelpers.has(helper)) {
      // A recursive edge does not introduce another dependency. The
      // active traversal continues after this call and retains every
      // capability leaf reached by the recursive helper graph.
      return;
    }
    resolvingHelpers.add(helper);
    const helperLocals = new Set<string>();
    for (const parameter of helper.parameters) {
      collectBindingNames(parameter.name, helperLocals);
    }
    if (helper.name) helperLocals.add(helper.name.text);
    collectFunctionLocalApplicationBindings(helper.body, helperLocals);
    const addedHelperLocals = [...helperLocals].filter(
      (name) => !localNames.has(name),
    );
    // Snapshot caller scope for explicit call arguments, then enter the helper's
    // local scope (and shadow any outer handleParameters with matching local
    // names) before evaluating parameter default initializers.
    const callerLocals = new Set(localNames);
    const callerHandles = new Map(handleParameters);
    const shadowedHandles = new Map<string, ts.Expression | undefined>();
    for (const name of helperLocals) {
      if (handleParameters.has(name)) {
        shadowedHandles.set(name, handleParameters.get(name));
        handleParameters.delete(name);
      }
    }
    for (const name of addedHelperLocals) localNames.add(name);
    let boundParameters = new Map<string, ts.Expression | undefined>();
    try {
      boundParameters = bindParameterDefaults(
        helper.parameters,
        callNode.arguments,
        callerLocals,
        callerHandles,
      );
      const state = helperWalkState(helper);
      if (!walkedHelperStates.has(state)) {
        walkedHelperStates.add(state);
        visit(helper.body);
      }
    } finally {
      restoreBoundParameters(boundParameters);
      restoreBoundParameters(shadowedHandles);
      for (const name of addedHelperLocals) localNames.delete(name);
      resolvingHelpers.delete(helper);
    }
    // The call's arguments run in the caller's scope: `helper(await Feed.poll())` reaches the feed here.
    for (const argument of callNode.arguments) visit(argument);
  };

  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node)) collectBindingNames(node.name, localNames);
    if (ts.isFunctionDeclaration(node) && node.name) localNames.add(node.name.text);
    if (ts.isFunctionLike(node)) {
      if (node.name && ts.isComputedPropertyName(node.name)) visit(node.name.expression);
      const nestedParameterNames = new Set<string>();
      for (const parameter of node.parameters) {
        collectBindingNames(parameter.name, nestedParameterNames);
      }
      const shadowedHandles = new Map<string, ts.Expression | undefined>();
      for (const name of nestedParameterNames) {
        localNames.add(name);
        if (handleParameters.has(name)) {
          shadowedHandles.set(name, handleParameters.get(name));
          handleParameters.delete(name);
        }
      }
      const boundParameters = bindParameterDefaults(node.parameters);
      try {
        if ('body' in node && node.body) visit(node.body);
      } finally {
        restoreBoundParameters(boundParameters);
        restoreBoundParameters(shadowedHandles);
      }
      return;
    }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      collectBindingNames(node.variableDeclaration.name, localNames);
    }
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression)
        && ['lookupWorkflowStart', 'readOriginalWorkflowResult'].includes(node.expression.name.text)) {
        const handle = node.arguments[0];
        const root = handle ? expressionRootIdentifier(handle) : undefined;
        if (handle && (ts.isIdentifier(handle) || ts.isPropertyAccessExpression(handle))
          && root && !localNames.has(root.text) && !mutableModuleState.has(root.text)
          && !knownRuntimeGlobal(root.text)) {
          recordCandidate(handle, node);
        }
        for (const argument of node.arguments) ts.forEachChild(argument, visit);
        return;
      }
      if (
        ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'send'
        && node.arguments[0]
      ) {
        const stagedArgument = node.arguments[0] as ts.Expression;
        const stagedOwner = ts.isPropertyAccessExpression(stagedArgument)
          ? stagedArgument.expression
          : stagedArgument;
        const stagedRoot = expressionRootIdentifier(stagedOwner);
        if (
          stagedRoot
          && !localNames.has(stagedRoot.text)
          && !mutableModuleState.has(stagedRoot.text)
          && !knownRuntimeGlobal(stagedRoot.text)
        ) {
          recordCandidate(stagedOwner, node);
          // A model operation staged through context.send(...) carries two
          // distinct pieces of compiler authority: the owning model is a
          // transaction participant, while the complete member expression is
          // the durable outbound command contract. Preserve both. Reducing
          // Document.create to Document silently produced a read-only model
          // facade and omitted the command from generated admission.
          if (stagedArgument !== stagedOwner) {
            recordCandidate(stagedArgument, node);
          }
        }
        for (const argument of node.arguments.slice(1)) {
          ts.forEachChild(argument, visit);
        }
        return;
      }
      if (
        ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'emitSignal'
        && isApplicationWorkflowRegistrar(node.expression.expression, file)
      ) {
        const signal = node.arguments[0];
        const root = signal ? expressionRootIdentifier(signal) : undefined;
        if (signal && root && !localNames.has(root.text)) {
          recordCandidate(signal, node);
        }
        for (const argument of node.arguments) ts.forEachChild(argument, visit);
        return;
      }
      const candidate = directCallTarget(node.expression);
      const root = candidate ? expressionRootIdentifier(candidate) : undefined;
      const handle = root && localNames.has(root.text) ? handleParameters.get(root.text) : undefined;
      if (handle && candidate) {
        if (ts.isIdentifier(candidate) && ts.isIdentifier(handle)) {
          const boundHelper = topLevelCallables.get(handle.text);
          if (boundHelper) {
            visitTopLevelHelper(boundHelper, node);
            return;
          }
        }
        // `source.poll()` in a helper called as `helper(Feed)` or `dep = defaultHelper` reaches `Feed` / `defaultHelper`.
        if (
          ts.isPropertyAccessExpression(node.expression)
          && ['put', 'get', 'head', 'delete'].includes(node.expression.name.text)
        ) {
          const handleIdentity = applicationNodeText(handle, file);
          const operations = objectOperations.get(handleIdentity) ?? new Set<string>();
          operations.add(node.expression.name.text);
          objectOperations.set(handleIdentity, operations);
        }
        const identity = recordCandidate(handle, node);
        if (applicationCallIsAwaited(node)) awaited.set(identity, handle);
        if (applicationCallIsReturned(node, helperOwner(node))) {
          returned.set(identity, handle);
        }
      }
      // `apply(models, item)` with an imported `apply`, `run({ references: Models, ...ports, audits: [Audit] })` or
      // `findAll(models.Entry)` in a helper called as `helper(models)`: every module value an argument reaches is
      // captured the same way, whatever literal, spread, branch or index holds it, so the runtime binds the models it
      // holds (or refuses a value it cannot rebuild) instead of leaving the generated handler a source import.
      const helperCall = candidate && ts.isIdentifier(candidate) && topLevelCallables.has(candidate.text);
      if (candidate && root && !helperCall && !knownRuntimeGlobal(root.text)) {
        const callGuarded = isGuardedApplicationEvaluation(node, resolvedBody);
        for (const argument of node.arguments) {
          for (const { expression: captured, nested } of applicationArgumentCaptureExpressions(argument, unwrapHandleExpression, localConstInitializers)) {
            const capturedRoot = expressionRootIdentifier(captured);
            if (!capturedRoot || topLevelCallables.has(capturedRoot.text)) continue;
            const bound = localNames.has(capturedRoot.text)
              ? handleParameters.get(capturedRoot.text)
              : handleArgument(captured);
            if (!bound) continue;
            const identity = applicationNodeText(bound, file);
            argumentCaptures.set(identity, bound);
            if (!callGuarded && !ts.isOptionalChain(bound)) unconditionalArgumentCaptures.add(identity);
            if (!nested) directArgumentCaptures.add(identity);
            else if (bound === captured && importedApplicationArgument(captured, file)) importedNestedArgumentCaptures.add(identity);
          }
        }
      }
      if (
        candidate
        && root
        && !localNames.has(root.text)
        && !mutableModuleState.has(root.text)
        && !knownRuntimeGlobal(root.text)
      ) {
        if (
          ts.isPropertyAccessExpression(node.expression)
          && ['put', 'get', 'head', 'delete'].includes(node.expression.name.text)
        ) {
          const identity = applicationNodeText(node.expression.expression, file);
          const operations = objectOperations.get(identity) ?? new Set<string>();
          operations.add(node.expression.name.text);
          objectOperations.set(identity, operations);
        }
        if (
          ts.isPropertyAccessExpression(candidate)
          && candidate.name.text === 'delete'
        ) {
          const owner = candidate.expression;
          const ownerRoot = expressionRootIdentifier(owner);
          if (
            ownerRoot
            && !localNames.has(ownerRoot.text)
            && !mutableModuleState.has(ownerRoot.text)
            && !knownRuntimeGlobal(ownerRoot.text)
          ) {
            recordCandidate(owner, node);
          }
        }
        const helperName = ts.isIdentifier(candidate)
          ? candidate.text
          : undefined;
        const helper = helperName
          ? topLevelCallables.get(helperName)
          : undefined;
        if (helper) {
          visitTopLevelHelper(helper, node);
          return;
        }
        const identity = recordCandidate(candidate, node);
        if (applicationCallIsAwaited(node)) awaited.set(identity, candidate);
        if (applicationCallIsReturned(node, helperOwner(node))) {
          returned.set(identity, candidate);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  const rootBoundParameters = bindParameterDefaults(resolved.parameters);
  try {
    visit(resolved.body);
  } finally {
    restoreBoundParameters(rootBoundParameters);
  }
  for (const identity of candidates.keys()) argumentCaptures.delete(identity);
  const importedNested = [...importedNestedArgumentCaptures]
    .filter(identity => argumentCaptures.has(identity) && !directArgumentCaptures.has(identity));
  const safeCapturedExpression = (
    identity: string,
    expression: ts.Expression,
    unconditional: ReadonlySet<string>,
  ): ts.Expression => (
    !unconditional.has(identity) && ts.isPropertyAccessExpression(expression)
      ? optionalChainedPropertyAccess(expression)
      : expression
  );
  return {
    calls: [...candidates.entries()].map(([identity, expression]) =>
      safeCapturedExpression(identity, expression, unconditionalCandidates)),
    ...(argumentCaptures.size > 0
      ? {
          argumentCaptures: [...argumentCaptures.entries()].map(([identity, expression]) =>
            safeCapturedExpression(identity, expression, unconditionalArgumentCaptures)),
        }
      : {}),
    ...(importedNested.length > 0 ? { importedNestedArgumentCaptures: importedNested } : {}),
    awaited: [...awaited.values()],
    returned: [...returned.values()],
    objectOperations: new Map(
      [...objectOperations.entries()].map(([identifier, operations]) => [
        identifier,
        [...operations].sort(),
      ]),
    ),
  };
}

function applicationObjectOperationsMetadata(
  identifier: string,
  operationsByIdentifier: ReadonlyMap<string, readonly string[]>,
): readonly ts.ObjectLiteralElementLike[] {
  const operations = operationsByIdentifier.get(identifier);
  return operations && operations.length > 0
    ? [
        ts.factory.createPropertyAssignment(
          'objectOperations',
          ts.factory.createArrayLiteralExpression(
            operations.map((operation) => ts.factory.createStringLiteral(operation)),
          ),
        ),
      ]
    : [];
}

function importedApplicationBindingPosition(
  name: string,
  file: ts.SourceFile,
): ts.LineAndCharacter {
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    const clause = statement.importClause;
    if (clause.name?.text === name) {
      return file.getLineAndCharacterOfPosition(clause.name.getStart(file));
    }
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === name) {
      return file.getLineAndCharacterOfPosition(bindings.name.getStart(file));
    }
    if (bindings && ts.isNamedImports(bindings)) {
      const element = bindings.elements.find(
        (candidate) => candidate.name.text === name,
      );
      if (element) {
        return file.getLineAndCharacterOfPosition(element.name.getStart(file));
      }
    }
  }
  return { line: 0, character: 0 };
}

// A body's lexical bindings are a pure function of its syntax tree. Every
// analysis that walks a module helper needs them again; collect each body once.
const functionLocalApplicationBindings = new WeakMap<ts.Node, readonly string[]>();

function collectFunctionLocalApplicationBindings(
  root: ts.Node,
  names: Set<string>,
): void {
  let collected = functionLocalApplicationBindings.get(root);
  if (!collected) {
    const found = new Set<string>();
    collectFunctionLocalApplicationBindingsOnce(root, found);
    collected = [...found];
    functionLocalApplicationBindings.set(root, collected);
  }
  for (const name of collected) names.add(name);
}

function collectFunctionLocalApplicationBindingsOnce(
  root: ts.Node,
  names: Set<string>,
): void {
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node)) collectBindingNames(node.name, names);
    if (ts.isFunctionDeclaration(node) && node.name) names.add(node.name.text);
    if (ts.isFunctionExpression(node) && node.name) names.add(node.name.text);
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name) {
      names.add(node.name.text);
    }
    if (ts.isFunctionLike(node)) {
      for (const parameter of node.parameters) {
        collectBindingNames(parameter.name, names);
      }
    }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      collectBindingNames(node.variableDeclaration.name, names);
    }
    ts.forEachChild(node, visit);
  }
  visit(root);
}

function hasStatementModifier(
  node: ts.HasModifiers,
  kind: ts.SyntaxKind,
): boolean {
  return Boolean(
    ts.canHaveModifiers(node)
      && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind),
  );
}

function collectRuntimeDeclarationNamesFromStatements(
  statements: readonly ts.Statement[],
  names: Set<string>,
): void {
  for (const statement of statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name) names.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        names.add(bindings.name.text);
      } else {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) names.add(element.name.text);
        }
      }
      continue;
    }
    if (ts.isImportEqualsDeclaration(statement)) {
      if (!statement.isTypeOnly) names.add(statement.name.text);
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      if (hasStatementModifier(statement, ts.SyntaxKind.DeclareKeyword)) continue;
      for (const declaration of statement.declarationList.declarations) {
        collectBindingNames(declaration.name, names);
      }
      continue;
    }
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.name && statement.body) names.add(statement.name.text);
      continue;
    }
    if (ts.isClassDeclaration(statement)) {
      if (statement.name && !hasStatementModifier(statement, ts.SyntaxKind.DeclareKeyword)) {
        names.add(statement.name.text);
      }
      continue;
    }
    if (ts.isEnumDeclaration(statement)) {
      if (
        !hasStatementModifier(statement, ts.SyntaxKind.DeclareKeyword)
        && !hasStatementModifier(statement, ts.SyntaxKind.ConstKeyword)
      ) {
        names.add(statement.name.text);
      }
      continue;
    }
    if (ts.isModuleDeclaration(statement)) {
      if (
        ts.isIdentifier(statement.name)
        && statement.body
        && !hasStatementModifier(statement, ts.SyntaxKind.DeclareKeyword)
      ) {
        names.add(statement.name.text);
      }
    }
  }
}

function accessibleApplicationBindingsAtCallback(
  callback: AnalyzableApplicationCallback,
  file: ts.SourceFile,
): ReadonlySet<string> {
  const names = new Set<string>();
  collectRuntimeDeclarationNamesFromStatements(file.statements, names);
  const original = ts.getOriginalNode(callback);
  let current: ts.Node | undefined = original.parent ?? callback.parent;
  while (current && !ts.isSourceFile(current)) {
    if (ts.isFunctionLike(current)) {
      for (const parameter of current.parameters) {
        collectBindingNames(parameter.name, names);
      }
      if (current.name && ts.isIdentifier(current.name)) {
        names.add(current.name.text);
      }
    } else if (ts.isClassLike(current) && current.name) {
      names.add(current.name.text);
    } else if (ts.isCatchClause(current) && current.variableDeclaration) {
      collectBindingNames(current.variableDeclaration.name, names);
    } else if (
      (ts.isForStatement(current) || ts.isForInStatement(current) || ts.isForOfStatement(current))
      && current.initializer
      && ts.isVariableDeclarationList(current.initializer)
    ) {
      for (const declaration of current.initializer.declarations) {
        collectBindingNames(declaration.name, names);
      }
    } else if (
      ts.isBlock(current)
      || ts.isCaseClause(current)
      || ts.isDefaultClause(current)
      || ts.isModuleBlock(current)
    ) {
      collectRuntimeDeclarationNamesFromStatements(current.statements, names);
    }
    current = current.parent;
  }
  return names;
}

function topLevelMutableApplicationBindings(file: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (
      !ts.isVariableStatement(statement)
      || (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
    ) continue;
    for (const declaration of statement.declarationList.declarations) {
      collectBindingNames(declaration.name, names);
    }
  }
  return names;
}

function topLevelApplicationCallables(
  file: ts.SourceFile,
): ReadonlyMap<string, AnalyzableApplicationCallback> {
  const callables = new Map<string, AnalyzableApplicationCallback>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      callables.set(
        statement.name.text,
        statement as ts.FunctionDeclaration & { readonly body: ts.Block },
      );
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name)
        && declaration.initializer
        && (
          ts.isArrowFunction(declaration.initializer)
          || ts.isFunctionExpression(declaration.initializer)
        )
      ) {
        callables.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  return callables;
}

function helperOwner(node: ts.Node): ts.SignatureDeclaration | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionLike(current)) return current;
    current = current.parent;
  }
  return undefined;
}

function analyzableApplicationCallback(
  callback: ts.Expression,
  file: ts.SourceFile,
): AnalyzableApplicationCallback | undefined {
  if (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) return callback;
  if (!ts.isIdentifier(callback)) return undefined;
  return lexicalApplicationCallbackResolution(callback, file)?.callback;
}

interface LexicalApplicationCallbackResolution {
  readonly callback: AnalyzableApplicationCallback;
  readonly declaration: ts.Statement;
}

/**
 * Resolves a named callback according to its authored lexical scope. Maintained
 * packages commonly install callbacks from inside a configuration function so
 * they can close over injected provider handles. Treating declarations as
 * source-file-global loses those bindings and makes otherwise ordinary
 * TypeScript impossible to serialize.
 */
function lexicalApplicationCallbackResolution(
  expression: ts.Identifier,
  file: ts.SourceFile,
): LexicalApplicationCallbackResolution | undefined {
  let current: ts.Node | undefined = expression.parent;
  while (current) {
    if (namedLexicalScopeBinds(current, expression.text)) return undefined;
    if (ts.isBlock(current) || ts.isSourceFile(current) || ts.isModuleBlock(current)) {
      if (ts.isBlock(current) && ts.isFunctionLike(current.parent)) {
        const owner = current.parent;
        if (
          owner.parameters.some((parameter) =>
            bindingNameContains(parameter.name, expression.text))
          || namedLexicalScopeBinds(owner, expression.text)
        ) {
          return undefined;
        }
      }
      if (
        ts.isBlock(current)
        && ts.isCatchClause(current.parent)
        && current.parent.variableDeclaration
        && bindingNameContains(
          current.parent.variableDeclaration.name,
          expression.text,
        )
      ) {
        return undefined;
      }
      const resolution = callbackResolutionFromStatements(
        current.statements,
        expression.text,
      );
      if (resolution === 'shadowed') return undefined;
      if (resolution) return resolution;
    }
    current = current.parent;
  }

  // Factory-created nodes used by a few internal transformation paths may not
  // retain parent pointers. Preserve the established source-file behavior for
  // those nodes without weakening lexical shadowing for authored nodes.
  const fallback = callbackResolutionFromStatements(file.statements, expression.text);
  return fallback === 'shadowed' ? undefined : fallback;
}

function callbackResolutionFromStatements(
  statements: readonly ts.Statement[],
  name: string,
): LexicalApplicationCallbackResolution | 'shadowed' | undefined {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      return statement.body
        ? {
            callback: statement as ts.FunctionDeclaration & { readonly body: ts.Block },
            declaration: statement,
          }
        : 'shadowed';
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!bindingNameContains(declaration.name, name)) continue;
        if (
          ts.isIdentifier(declaration.name)
          && declaration.initializer
          && (
            ts.isArrowFunction(declaration.initializer)
            || ts.isFunctionExpression(declaration.initializer)
          )
        ) {
          return { callback: declaration.initializer, declaration: statement };
        }
        return 'shadowed';
      }
    }
    if (
      (ts.isClassDeclaration(statement)
        || ts.isEnumDeclaration(statement)
        || ts.isModuleDeclaration(statement))
      && statement.name
      && ts.isIdentifier(statement.name)
      && statement.name.text === name
    ) {
      return 'shadowed';
    }
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const clause = statement.importClause;
      if (
        clause.name?.text === name
        || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)
          && clause.namedBindings.name.text === name)
        || (clause.namedBindings && ts.isNamedImports(clause.namedBindings)
          && clause.namedBindings.elements.some((element) => element.name.text === name))
      ) {
        return 'shadowed';
      }
    }
  }
  return undefined;
}

function bindingNameContains(
  binding: ts.BindingName,
  name: string,
): boolean {
  if (ts.isIdentifier(binding)) return binding.text === name;
  return binding.elements.some(
    (element) => !ts.isOmittedExpression(element)
      && bindingNameContains(element.name, name),
  );
}

function applicationCallbackIsImported(
  name: string,
  file: ts.SourceFile,
): boolean {
  return file.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) {
      return false;
    }
    if (statement.importClause.name?.text === name) return true;
    const bindings = statement.importClause.namedBindings;
    if (!bindings) return false;
    if (ts.isNamespaceImport(bindings)) return bindings.name.text === name;
    return bindings.elements.some(
      (element) => element.name.text === name,
    );
  });
}

function applicationCallIsAwaited(call: ts.CallExpression): boolean {
  let current: ts.Node = call;
  while (
    current.parent
    && (
      ts.isParenthesizedExpression(current.parent)
      || ts.isAsExpression(current.parent)
      || ts.isTypeAssertionExpression(current.parent)
      || ts.isNonNullExpression(current.parent)
      || ts.isSatisfiesExpression(current.parent)
    )
  ) {
    current = current.parent;
  }
  return Boolean(current.parent && ts.isAwaitExpression(current.parent));
}

function applicationCallIsReturned(
  call: ts.CallExpression,
  owner: ts.SignatureDeclaration | undefined,
): boolean {
  let current: ts.Node = call;
  while (
    current.parent
    && (
      ts.isParenthesizedExpression(current.parent)
      || ts.isAsExpression(current.parent)
      || ts.isTypeAssertionExpression(current.parent)
      || ts.isNonNullExpression(current.parent)
      || ts.isSatisfiesExpression(current.parent)
    )
  ) {
    current = current.parent;
  }
  if (current.parent && ts.isReturnStatement(current.parent)) return true;
  return Boolean(
    owner
    && ts.isArrowFunction(owner)
    && owner.body === current,
  );
}

function directCallTarget(expression: ts.LeftHandSideExpression): ts.Expression | undefined {
  if (ts.isIdentifier(expression)) return expression;
  if (ts.isPropertyAccessExpression(expression) && !ts.isCallExpression(expression.expression)) {
    if (new Set([
      'emit',
      'reconcile',
      'start',
      // Follow-up Job calls need the owning handle's runtime metadata too.
      'attach',
      'schedule',
      'signal',
      'put',
      'get',
      'find',
      'findPage',
      'head',
      'signUpload',
      'signDownload',
      'rebuild',
      'retire',
      // Drizzle-compatible database handles expose guarded getters. Capture
      // the handle itself; evaluating Database.select while instrumenting the
      // authoring module would execute the managed-runtime guard.
      'select',
      'transaction',
      'execute',
    ]).has(expression.name.text)) {
      return expression.expression;
    }
    return expression;
  }
  return undefined;
}

function expressionRootIdentifier(expression: ts.Expression): ts.Identifier | undefined {
  if (ts.isIdentifier(expression)) return expression;
  return ts.isPropertyAccessExpression(expression)
    ? expressionRootIdentifier(expression.expression)
    : undefined;
}

function collectBindingNames(name: ts.BindingName, target: Set<string>): void {
  if (ts.isIdentifier(name)) {
    target.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) collectBindingNames(element.name, target);
  }
}

function optionalChainedPropertyAccess(expression: ts.Expression): ts.Expression {
  if (!ts.isPropertyAccessExpression(expression)) return expression;
  const chained = ts.factory.createPropertyAccessChain(
    optionalChainedPropertyAccess(expression.expression),
    ts.factory.createToken(ts.SyntaxKind.QuestionDotToken),
    expression.name,
  );
  ts.setOriginalNode(chained, expression);
  return ts.setTextRange(chained, expression);
}

function isGuardedApplicationEvaluation(node: ts.Node, boundary: ts.Node): boolean {
  let current: ts.Node | undefined = node;
  while (current && current !== boundary) {
    const parent: ts.Node | undefined = current.parent;
    if (!parent) break;
    if (
      ts.isConditionalExpression(parent)
      && (parent.whenTrue === current || parent.whenFalse === current)
    ) {
      return true;
    }
    if (
      ts.isIfStatement(parent)
      && (parent.thenStatement === current || parent.elseStatement === current)
    ) {
      return true;
    }
    if (
      ts.isBinaryExpression(parent)
      && parent.right === current
      && (
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        || parent.operatorToken.kind === ts.SyntaxKind.BarBarToken
        || parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      )
    ) {
      return true;
    }
    if (ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      return true;
    }
    current = parent;
  }
  return false;
}

const knownRuntimeGlobals: ReadonlySet<string> = new Set([
  'AbortController',
  'AbortSignal',
  'Array',
  'BigInt',
  'Boolean',
  'Buffer',
  'Date',
  'TextDecoder',
  'TextEncoder',
  'Error',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'Promise',
  'queueMicrotask',
  'Reflect',
  'RegExp',
  'Set',
  'String',
  'URL',
  'URLSearchParams',
  'clearInterval',
  'clearTimeout',
  'console',
  'crypto',
  'decodeURIComponent',
  'encodeURIComponent',
  'fetch',
  // Browser, Node, and worker platform capabilities remain runtime lookups.
  // They are not application handles and eagerly evaluating a member such as
  // globalThis.location.assign or a runtime environment variable while
  // importing an authoring or SSR module can crash discovery before any
  // handler runs.
  'document',
  'globalThis',
  'localStorage',
  'location',
  'navigator',
  'process',
  'sessionStorage',
  'setInterval',
  'setTimeout',
  'structuredClone',
  'window',
]);

function knownRuntimeGlobal(name: string): boolean {
  return knownRuntimeGlobals.has(name);
}

/**
 * Callback instrumentation may visit an expression after one of its children
 * has already been rewritten. TypeScript then returns a synthesized parent
 * whose `getText()` assertion fails even though its original authored node is
 * still attached. Prefer that authored node and fall back to printing only
 * when no source-backed original exists.
 */
function applicationNodeText(node: ts.Node, file: ts.SourceFile): string {
  const authored = ts.getOriginalNode(node);
  if (authored.pos >= 0 && authored.end >= authored.pos) {
    return authored.getText(file);
  }
  return ts.createPrinter({ removeComments: true }).printNode(
    ts.EmitHint.Unspecified,
    node,
    file,
  );
}

function isApplicationCallbackExpression(expression: ts.Expression): boolean {
  return (
    ts.isArrowFunction(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isIdentifier(expression) ||
    ts.isPropertyAccessExpression(expression) ||
    ts.isElementAccessExpression(expression)
  );
}

function applicationCallbackQueryDatabase(object: ts.ObjectLiteralExpression, registrar: string): ts.Identifier | undefined {
  const databaseProperty = (registrar === 'query' || registrar === 'view')
    ? object.properties.find(property => objectPropertyName(property.name) === 'database') : undefined;
  return databaseProperty && ts.isShorthandPropertyAssignment(databaseProperty)
    ? databaseProperty.name
    : databaseProperty && ts.isPropertyAssignment(databaseProperty) && ts.isIdentifier(databaseProperty.initializer)
      ? databaseProperty.initializer : undefined;
}

function importedQueryDatabaseCandidates(callback: ts.Expression, file: ts.SourceFile): readonly ts.Identifier[] {
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return [];
  const imports = new Map<string, ts.Identifier>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
      || !statement.moduleSpecifier.text.startsWith('.') || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) if (!binding.isTypeOnly) imports.set(binding.name.text, binding.name);
    }
  }
  const candidates = new Set<ts.Identifier>();
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node)) {
      const binding = imports.get(node.text);
      if (binding && !(node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) candidates.add(binding);
    }
    ts.forEachChild(node, visit);
  }
  visit(callback.body);
  return [...candidates];
}

function isUnshadowedReference(reference: ts.Identifier, owner: ts.Node): boolean {
  const name = reference.text;
  let scope: ts.Node | undefined = ts.getOriginalNode(reference).parent;
  for (; scope && scope !== owner; scope = scope.parent) {
    if (ts.isModuleBlock(scope) || ts.isWithStatement(scope) || namedLexicalScopeBinds(scope, name)) return false;
    if (ts.isFunctionLike(scope) && (scope.parameters.some(value => bindingNameContains(value.name, name))
      || functionDeclaresVar(scope, name))) return false;
    if (ts.isCatchClause(scope) && scope.variableDeclaration && bindingNameContains(scope.variableDeclaration.name, name)) return false;
    if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer
      && ts.isVariableDeclarationList(scope.initializer)
      && scope.initializer.declarations.some(value => bindingNameContains(value.name, name))) return false;
    const statements = ts.isBlock(scope) ? scope.statements
      : ts.isCaseBlock(scope) ? scope.clauses.flatMap(clause => [...clause.statements]) : undefined;
    if (statements && callbackResolutionFromStatements(statements, name) !== undefined) return false;
  }
  return scope === owner;
}

interface QueryDatabaseImport {
  readonly identifier: ts.Identifier;
  readonly imported: string;
  readonly specifier: string;
}

function queryDatabaseImportBinding(file: ts.SourceFile, database: ts.Identifier): QueryDatabaseImport | undefined {
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
      || !/^\.\.?\//u.test(statement.moduleSpecifier.text) || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const binding = bindings.elements.find(element => !element.isTypeOnly && element.name.text === database.text);
    if (binding) return { identifier: binding.name, imported: (binding.propertyName ?? binding.name).text,
      specifier: statement.moduleSpecifier.text };
  }
  return undefined;
}

function namedQueryDatabaseImport(file: ts.SourceFile, database: ts.Identifier, callback: ts.Identifier,
  declaration: ts.Statement | undefined): QueryDatabaseImport | undefined {
  if (!declaration || !ts.isFunctionDeclaration(declaration) || declaration.parent !== file) return;
  // An installer may reference both module bindings. Neither a shadowed
  // callback nor a shadowed database can acquire module-import provenance.
  if (!isUnshadowedReference(database, file) || !isUnshadowedReference(callback, file)) return;
  return queryDatabaseImportBinding(file, database);
}

function declaredQueryDatabaseImport(callable: AnalyzableApplicationCallback, file: ts.SourceFile): QueryDatabaseImport | undefined {
  const context = callable.parameters[1]?.name;
  if (!context || !ts.isIdentifier(context) || functionDeclaresVar(callable, context.text)) return undefined;
  const contextName = context.text;
  const imports = new Map<string, QueryDatabaseImport>();
  function visit(node: ts.Node): void {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === contextName
      && (node.expression.name.text === 'database' && node.arguments.length === 1
        || node.expression.name.text === 'snapshot' && node.arguments.length === 2)
      && isUnshadowedReference(node.expression.expression, callable)) {
      const database = node.arguments[0];
      if (database && ts.isIdentifier(database) && isUnshadowedReference(database, file)) {
        const binding = queryDatabaseImportBinding(file, database);
        if (binding) imports.set(binding.identifier.text, binding);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(callable.body);
  // The snapshot binding belongs to the outer call. Its callback and nested
  // client reads stay where the author placed them.
  // Multiple defining imports stay on the ordinary dependency path.
  return imports.size === 1 ? imports.values().next().value : undefined;
}

function queryDatabaseImportProperty(binding: QueryDatabaseImport, optional: boolean): ts.PropertyAssignment {
  const read = ts.factory.createReturnStatement(binding.identifier);
  const value = optional ? ts.factory.createTryStatement(ts.factory.createBlock([read], true),
    ts.factory.createCatchClause(undefined, ts.factory.createBlock([ts.factory.createReturnStatement()], true)), undefined) : read;
  return ts.factory.createPropertyAssignment('queryDatabaseImport', ts.factory.createObjectLiteralExpression([
    ts.factory.createPropertyAssignment('local', ts.factory.createStringLiteral(binding.identifier.text)),
    ts.factory.createPropertyAssignment('imported', ts.factory.createStringLiteral(binding.imported)),
    ts.factory.createPropertyAssignment('specifier', ts.factory.createStringLiteral(binding.specifier)),
    ts.factory.createGetAccessorDeclaration(undefined, 'value', [], undefined, ts.factory.createBlock([value])),
  ]));
}

function decorateApplicationCallbackObject(
  object: ts.ObjectLiteralExpression,
  properties: readonly string[],
  file: ts.SourceFile,
  sourceFile: string,
  registrar: string,
): ts.ObjectLiteralExpression {
  const direct = new Set(properties.filter((property) => !property.includes('.')));
  const nested = new Map<string, string[]>();
  for (const property of properties.filter((candidate) => candidate.includes('.'))) {
    const [parent = '', child = ''] = property.split('.');
    nested.set(parent, [...(nested.get(parent) ?? []), child]);
  }
  const databaseIdentifier = applicationCallbackQueryDatabase(object, registrar);
  const mapped = object.properties.map((property): ts.ObjectLiteralElementLike => {
    const name = objectPropertyName(property.name);
    if (!name) return property;
    if (direct.has(name)) return decorateApplicationCallbackProperty(property, file, sourceFile, registrar, name, name === 'run' ? databaseIdentifier : undefined);
    const children = nested.get(name);
    if (!children || !ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(property.initializer))
      return property;
    return ts.factory.updatePropertyAssignment(
      property,
      property.name,
      decorateApplicationCallbackObject(property.initializer, children, file, sourceFile, registrar),
    );
  });
  return ts.factory.updateObjectLiteralExpression(object, mapped);
}

function decorateApplicationCallbackProperty(
  property: ts.ObjectLiteralElementLike,
  file: ts.SourceFile,
  sourceFile: string,
  registrar: string,
  name: string,
  queryDatabase?: ts.Identifier,
): ts.ObjectLiteralElementLike {
  // `{ construct }` is semantically the same callback declaration as
  // `{ construct: construct }`. Preserve that shorthand before esbuild can
  // rename the binding. A shorthand with an assignment initializer has its own
  // JavaScript evaluation semantics, so leave it to the normal fail-closed
  // runtime path rather than rewriting it as a callback capture.
  if (
    ts.isShorthandPropertyAssignment(property)
    && !property.objectAssignmentInitializer
  ) {
    return ts.factory.createPropertyAssignment(
      property.name,
      decorateApplicationCallbackExpression(
        property.name,
        file,
        sourceFile,
        registrar,
        name,
      ),
    );
  }
  if (ts.isPropertyAssignment(property)) {
    if (!isApplicationCallbackExpression(property.initializer)) return property;
    return ts.factory.updatePropertyAssignment(
      property,
      property.name,
      decorateApplicationCallbackExpression(property.initializer, file, sourceFile, registrar, name, undefined,
        ts.isArrowFunction(property.initializer) || ts.isFunctionExpression(property.initializer) ? queryDatabase : undefined),
    );
  }
  if (ts.isMethodDeclaration(property) && property.body) {
    const modifiers = property.modifiers?.filter(ts.isModifier);
    const expression = ts.factory.createFunctionExpression(
      modifiers,
      property.asteriskToken,
      undefined,
      property.typeParameters,
      property.parameters,
      property.type,
      property.body,
    );
    // The emitted function is synthetic; its provenance belongs to this exact authored method.
    ts.setTextRange(expression, property);
    const methodSource = property
      .getText(file)
      .replace(
        /^(async\s+)?[$A-Z_a-z][$\w]*\s*\(/,
        (_match, asyncPrefix: string | undefined) => `${asyncPrefix ?? ''}function (`,
      );
    return ts.factory.createPropertyAssignment(
      property.name,
      decorateApplicationCallbackExpression(expression, file, sourceFile, registrar, name, methodSource, queryDatabase),
    );
  }
  return property;
}

/** Compile metadata strings as well as executable AST, identically in discovery/runtime. */
function javascriptApplicationCallbackMetadataSource(source: string): string {
  const cached = javascriptCallbackMetadataCache.get(source);
  if (cached !== undefined) return cached;
  const remember = (value: string): string => {
    if (javascriptCallbackMetadataCache.size >= maximumJavascriptCallbackMetadataEntries) {
      const oldest = javascriptCallbackMetadataCache.keys().next().value;
      if (oldest !== undefined) javascriptCallbackMetadataCache.delete(oldest);
    }
    javascriptCallbackMetadataCache.set(source, value);
    return value;
  };
  try { Function(`return (${source});`); return remember(source); }
  catch { /* Types or module-only JavaScript syntax need module parsing. */ }
  const name = '__archimancyCompiledCallbackMetadata';
  try {
    transformSync(`const ${name} = (${source});`, { loader: 'js', target: 'node22', format: 'esm', minify: false });
    return remember(source);
  } catch { /* Authored type annotations survive inside metadata string literals. */ }
  const output = transformSync(`const ${name} = (${source});`, {
    loader: 'ts', target: 'node22', format: 'esm', minify: false,
  }).code.trim();
  const prefix = `const ${name} = `;
  if (!output.startsWith(prefix) || !output.endsWith(';')) {
    throw new Error('APPLICATION_CALLBACK_METADATA_JAVASCRIPT_TRANSFORM_INVALID');
  }
  const expression = output.slice(prefix.length, -1).trim();
  try {
    Function(`return (${expression});`);
    return remember(expression);
  } catch { /* Module-only JS syntax needs module parser verification below. */ }
  try { transformSync(`const ${name} = (${expression});`, { loader: 'js', target: 'node22', format: 'esm', minify: false }); }
  catch { throw new Error('APPLICATION_CALLBACK_METADATA_JAVASCRIPT_TRANSFORM_INVALID'); }
  return remember(expression);
}

function decorateApplicationCallbackExpression(
  expression: ts.Expression,
  file: ts.SourceFile,
  sourceFile: string,
  registrar: string,
  property: string,
  explicitSource?: string,
  queryDatabase?: ts.Identifier,
): ts.Expression {
  const provenance =
    importedApplicationCallbackProvenance(expression, file, sourceFile)
    ?? localApplicationCallbackProvenance(expression, file, sourceFile);
  const metadataFile = provenance?.file ?? sourceFile;
  const position = provenance?.position ?? file.getLineAndCharacterOfPosition(expression.getStart(file));
  const candidate = ts.factory.createIdentifier('__archimancyApplicationCallback');
  const localResolution = ts.isIdentifier(expression)
    ? lexicalApplicationCallbackResolution(expression, file)
    : undefined;
  const requiresCallsiteDependencyMetadata =
    ts.isArrowFunction(expression)
    || ts.isFunctionExpression(expression)
    || Boolean(
      localResolution
      && (
        !file.statements.includes(localResolution.declaration)
        // Function declarations are hoisted. A registration may therefore
        // execute before the declaration's module-level metadata statement.
        // Attach a lazy dependency view at the callsite as well so authored
        // ordering cannot change which capability leaves discovery observes.
        || ts.isFunctionDeclaration(localResolution.declaration)
      ),
    );
  const dependencyAnalysis = requiresCallsiteDependencyMetadata
    ? directApplicationCallAnalysis(expression, file, sourceFile, registrar)
    : undefined;
  const originalSource =
    explicitSource ??
    provenance?.source ??
    (registrar === 'defineApplicationProviderRuntime' && property === 'validate'
      ? importedProviderGuardReference(expression, file) : undefined) ??
    (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)
      ? applicationNodeText(expression, file)
      : undefined);
  const authoredName = applicationCallbackExpressionName(expression);
  const lexicalParameters = new Set<string>();
  if (registrar === 'app.http.post' || registrar === 'app.http.postPublic' || registrar === 'app.http.webhook' || registrar === 'feed') {
    // Capture values in the authored lexical scope, not by guessing a factory's
    // callsite arguments. Only names actually needed by serialization are read.
    // A feed declared by a factory closes over the factory's parameters the same way.
    let owner = (localResolution?.callback ?? expression).parent;
    while (owner) {
      if (ts.isFunctionLike(owner)) {
        for (const parameter of owner.parameters) collectBindingNames(parameter.name, lexicalParameters);
      }
      owner = owner.parent;
    }
  }
  // The selected database can come from a query source or a property-valued
  // contract. Capture imported candidates lazily. The authoring registrar still
  // requires exact identity with the selected database and a free lexical use.
  const databases = new Map<string, ts.Identifier>();
  if (queryDatabase && !ts.isIdentifier(expression)) databases.set(queryDatabase.text, queryDatabase);
  if ((registrar === 'query' || registrar === 'view') && property === 'run') {
    for (const binding of importedQueryDatabaseCandidates(expression, file)) {
      if (!databases.has(binding.text)) databases.set(binding.text, binding);
    }
  }
  const databaseImport = queryDatabase && ts.isIdentifier(expression)
    ? namedQueryDatabaseImport(file, queryDatabase, expression, localResolution?.declaration) : undefined;
  const metadata = ts.factory.createObjectLiteralExpression([
    ...(databases.size ? [ts.factory.createPropertyAssignment('queryDatabases', ts.factory.createObjectLiteralExpression(
      [...databases].map(([name, binding]) => {
        const read = ts.factory.createReturnStatement(binding);
        // An optional import may still be uninitialized in a cyclic module.
        // An unread candidate stays an ordinary authored dependency.
        const statement = binding === queryDatabase ? read : ts.factory.createTryStatement(
          ts.factory.createBlock([read], true),
          ts.factory.createCatchClause(undefined, ts.factory.createBlock([ts.factory.createReturnStatement()], true)),
          undefined,
        );
        return ts.factory.createGetAccessorDeclaration(undefined, ts.factory.createStringLiteral(name), [], undefined,
          ts.factory.createBlock([statement]));
      }),
    ))] : []),
    ...(databaseImport ? [queryDatabaseImportProperty(databaseImport, false)] : []),
    compilerGeneratedSourceMetadataProperty('file', metadataFile),
    ts.factory.createPropertyAssignment('line', ts.factory.createNumericLiteral(position.line + 1)),
    ts.factory.createPropertyAssignment('column', ts.factory.createNumericLiteral(position.character + 1)),
    ts.factory.createPropertyAssignment('registrar', ts.factory.createStringLiteral(registrar)),
    ts.factory.createPropertyAssignment('property', ts.factory.createStringLiteral(property)),
    ...(authoredName
      ? [ts.factory.createPropertyAssignment('name', ts.factory.createStringLiteral(authoredName))]
      : []),
    ...(originalSource
      ? [ts.factory.createPropertyAssignment('source', ts.factory.createStringLiteral(javascriptApplicationCallbackMetadataSource(originalSource)))]
      : []),
    ...(lexicalParameters.size > 0
      ? [ts.factory.createPropertyAssignment('lexicalParameters', ts.factory.createObjectLiteralExpression(
          [...lexicalParameters].sort().map(name => ts.factory.createGetAccessorDeclaration(
            undefined, ts.factory.createStringLiteral(name), [], undefined,
            ts.factory.createBlock([ts.factory.createReturnStatement(ts.factory.createIdentifier(name))]),
          )),
        ))]
      : []),
  ]);
  const sourceDecorated = ts.factory.createCallExpression(
    ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('Object'), 'defineProperty'),
    undefined,
    [
      candidate,
      ts.factory.createCallExpression(
        ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('Symbol'), 'for'),
        undefined,
        [ts.factory.createStringLiteral('archimancy.applicationCallbackSource')],
      ),
      ts.factory.createObjectLiteralExpression([
        ts.factory.createPropertyAssignment('configurable', ts.factory.createTrue()),
        ts.factory.createPropertyAssignment('value', metadata),
      ]),
    ],
  );
  const decoratedDependencies = dependencyAnalysis
    ? [
        ...dependencyAnalysis.calls,
        ...(dependencyAnalysis.argumentCaptures ?? []),
      ]
    : [];
  const argumentCaptureIdentities = new Set((dependencyAnalysis?.argumentCaptures ?? []).map(candidate => applicationNodeText(candidate, file)));
  const decorated = dependencyAnalysis && decoratedDependencies.length > 0
    ? ts.factory.createCallExpression(
        ts.factory.createPropertyAccessExpression(
          ts.factory.createIdentifier('Object'),
          'defineProperty',
        ),
        undefined,
        [
          sourceDecorated,
          ts.factory.createCallExpression(
            ts.factory.createPropertyAccessExpression(
              ts.factory.createIdentifier('Symbol'),
              'for',
            ),
            undefined,
            [
              ts.factory.createStringLiteral(
                'archimancy.applicationCallbackDependencies',
              ),
            ],
          ),
          ts.factory.createObjectLiteralExpression([
            ts.factory.createPropertyAssignment(
              'configurable',
              ts.factory.createTrue(),
            ),
            ts.factory.createPropertyAssignment(
              'get',
              ts.factory.createArrowFunction(
                undefined,
                undefined,
                [],
                undefined,
                ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                ts.factory.createArrayLiteralExpression(
                  decoratedDependencies.map((dependency) =>
                    ts.factory.createObjectLiteralExpression([
                      ...(argumentCaptureIdentities.has(applicationNodeText(dependency, file))
                        ? [ts.factory.createPropertyAssignment('argument', ts.factory.createTrue())] : []),
                      ...(dependencyAnalysis.importedNestedArgumentCaptures?.includes(applicationNodeText(dependency, file))
                        ? [ts.factory.createPropertyAssignment('importedNested', ts.factory.createTrue())] : []),
                      ts.factory.createPropertyAssignment(
                        'identifier',
                        ts.factory.createStringLiteral(applicationNodeText(dependency, file)),
                      ),
                      ts.factory.createPropertyAssignment('value', dependency),
                      ts.factory.createPropertyAssignment(
                        'awaited',
                        dependencyAnalysis.awaited.some(
                          (candidate) =>
                            applicationNodeText(candidate, file) === applicationNodeText(dependency, file),
                        )
                          ? ts.factory.createTrue()
                          : ts.factory.createFalse(),
                      ),
                      ts.factory.createPropertyAssignment(
                        'returned',
                        dependencyAnalysis.returned.some(
                          (candidate) =>
                            applicationNodeText(candidate, file) === applicationNodeText(dependency, file),
                        )
                          ? ts.factory.createTrue()
                          : ts.factory.createFalse(),
                      ),
                      ...applicationObjectOperationsMetadata(
                        applicationNodeText(dependency, file),
                        dependencyAnalysis.objectOperations,
                      ),
                    ]),
                  ),
                ),
              ),
            ),
          ]),
        ],
      )
    : sourceDecorated;
  const alreadyDecorated = ts.factory.createCallExpression(
    ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('Object'), 'hasOwn'),
    undefined,
    [
      candidate,
      ts.factory.createCallExpression(
        ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('Symbol'), 'for'),
        undefined,
        [ts.factory.createStringLiteral('archimancy.applicationCallbackSource')],
      ),
    ],
  );
  const decorator = ts.factory.createArrowFunction(
    undefined,
    undefined,
    [ts.factory.createParameterDeclaration(undefined, undefined, candidate)],
    undefined,
    ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    ts.factory.createConditionalExpression(
      alreadyDecorated,
      ts.factory.createToken(ts.SyntaxKind.QuestionToken),
      candidate,
      ts.factory.createToken(ts.SyntaxKind.ColonToken),
      decorated,
    ),
  );
  return ts.factory.createCallExpression(ts.factory.createParenthesizedExpression(decorator), undefined, [expression]);
}

/** Preserve an imported guard as a reference, retaining its real lexical closure after minification. */
function importedProviderGuardReference(expression: ts.Expression, file: ts.SourceFile): string | undefined {
  const seen = new Set<string>();
  const resolveReference = (value: ts.Expression): ts.Expression | undefined => {
    while (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value)
      || ts.isAsExpression(value) || ts.isTypeAssertionExpression(value)) value = value.expression;
    if (!ts.isIdentifier(value)) return value;
    const name = value.text;
    if (seen.has(name)) return undefined;
    seen.add(name);
    let owner: ts.Node | undefined = value.parent;
    while (owner) {
      if (ts.isCatchClause(owner) && owner.variableDeclaration && bindingNameContains(owner.variableDeclaration.name, name)) return undefined;
      if ((ts.isForStatement(owner) || ts.isForInStatement(owner) || ts.isForOfStatement(owner))
        && owner.initializer && ts.isVariableDeclarationList(owner.initializer)
        && owner.initializer.declarations.some(declaration => bindingNameContains(declaration.name, name))) return undefined;
      if (ts.isFunctionLike(owner) && owner.parameters.some(parameter => bindingNameContains(parameter.name, name))) return undefined;
      if (ts.isBlock(owner) || ts.isSourceFile(owner) || ts.isModuleBlock(owner)) {
        for (const statement of owner.statements) {
          if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)
            || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) && statement.name?.text === name) return undefined;
          if (!ts.isVariableStatement(statement)) continue;
          const declaration = statement.declarationList.declarations.find(candidate => bindingNameContains(candidate.name, name));
          if (!declaration) continue;
          if (!(statement.declarationList.flags & ts.NodeFlags.Const) || !ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
          return resolveReference(declaration.initializer);
        }
      }
      owner = owner.parent;
    }
    return value;
  };
  const reference = resolveReference(expression);
  if (!reference || !ts.isPropertyAccessExpression(reference) || reference.name.text !== 'accepts') return undefined;
  let root: ts.Expression = reference.expression;
  while (ts.isPropertyAccessExpression(root)) root = root.expression;
  if (!ts.isIdentifier(root) || resolveReference(root) !== root) return undefined;
  const rootName = root.text;
  const imported = file.statements.some(statement => ts.isImportDeclaration(statement)
    && statement.importClause && !statement.importClause.isTypeOnly
    && (statement.importClause.name?.text === rootName
      || (statement.importClause.namedBindings && (ts.isNamespaceImport(statement.importClause.namedBindings)
        ? statement.importClause.namedBindings.name.text === rootName
        : statement.importClause.namedBindings.elements.some(element => !element.isTypeOnly && element.name.text === rootName)))));
  return imported ? applicationNodeText(reference, file) : undefined;
}

function applicationCallbackExpressionName(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isFunctionExpression(expression) && expression.name) return expression.name.text;
  return undefined;
}

interface ApplicationCallbackProvenance {
  readonly file: string;
  readonly position: ts.LineAndCharacter;
  readonly source?: string;
}

function localApplicationCallbackProvenance(
  expression: ts.Expression,
  file: ts.SourceFile,
  sourceFile: string,
): ApplicationCallbackProvenance | undefined {
  if (!ts.isIdentifier(expression)) return undefined;
  const resolution = lexicalApplicationCallbackResolution(expression, file);
  if (!resolution) return undefined;
  const declaration = resolution.declaration;
  const source = callbackDeclarationExpression(declaration, expression.text, file);
  return {
    file: sourceFile,
    position: file.getLineAndCharacterOfPosition(declaration.getStart(file)),
    ...(source ? { source } : {}),
  };
}

/**
 * Imported callbacks retain the defining module, not merely the registrar
 * callsite. The dependency serializer needs that provenance to close over
 * same-module helper declarations without guessing among identically named
 * helpers elsewhere in a modular application.
 */
function importedApplicationCallbackProvenance(
  expression: ts.Expression,
  file: ts.SourceFile,
  sourceFile: string,
): ApplicationCallbackProvenance | undefined {
  if (!ts.isIdentifier(expression)) return undefined;
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.importClause)
      continue;
    const imported = importedCallbackName(statement.importClause, expression.text);
    if (!imported) continue;
    const target = resolveCallbackModule(sourceFile, statement.moduleSpecifier.text);
    if (!target) return undefined;
    return callbackDeclarationProvenance(target, imported, new Set());
  }
  return undefined;
}

function importedCallbackName(clause: ts.ImportClause, localName: string): string | undefined {
  if (!clause.isTypeOnly && clause.name?.text === localName) return 'default';
  if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return undefined;
  const element = clause.namedBindings.elements.find(
    (candidate) => !candidate.isTypeOnly && candidate.name.text === localName,
  );
  return element ? (element.propertyName?.text ?? element.name.text) : undefined;
}

function callbackDeclarationProvenance(
  modulePath: string,
  exportedName: string,
  visited: Set<string>,
): ApplicationCallbackProvenance | undefined {
  const absolute = resolve(modulePath);
  if (visited.has(absolute)) return undefined;
  visited.add(absolute);
  let source: string;
  try {
    source = readFileSync(absolute, 'utf8');
  } catch {
    return undefined;
  }
  callbackProvenanceReadObserver?.(absolute, source);
  const file = ts.createSourceFile(absolute, source, ts.ScriptTarget.Latest, true, callbackScriptKind(absolute));
  for (const statement of file.statements) {
    if (
      exportedName === 'default'
      && ts.isExportAssignment(statement)
      && !statement.isExportEquals
    ) {
      return {
        file: absolute,
        position: file.getLineAndCharacterOfPosition(statement.getStart(file)),
        source: statement.expression.getText(file),
      };
    }
    if (
      exportedName === 'default' &&
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
    ) {
      const expression = callbackDeclarationExpression(statement, exportedName, file);
      return {
        file: absolute,
        position: file.getLineAndCharacterOfPosition(statement.getStart(file)),
        ...(expression ? { source: expression } : {}),
      };
    }
    if (
      runtimeCallbackDeclarationNames(statement).includes(exportedName) &&
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      const expression = callbackDeclarationExpression(statement, exportedName, file);
      return {
        file: absolute,
        position: file.getLineAndCharacterOfPosition(statement.getStart(file)),
        ...(expression ? { source: expression } : {}),
      };
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      const element = statement.exportClause.elements.find((candidate) => candidate.name.text === exportedName);
      if (!element) continue;
      const original = element.propertyName?.text ?? element.name.text;
      if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const target = resolveCallbackModule(absolute, statement.moduleSpecifier.text);
        return target ? callbackDeclarationProvenance(target, original, visited) : undefined;
      }
      const declaration = file.statements.find((candidate) =>
        runtimeCallbackDeclarationNames(candidate).includes(original),
      );
      if (!declaration) return undefined;
      const source = callbackDeclarationExpression(declaration, original, file);
      return {
        file: absolute,
        position: file.getLineAndCharacterOfPosition(declaration.getStart(file)),
        ...(source ? { source } : {}),
      };
    }
  }
  return undefined;
}

function callbackDeclarationExpression(
  statement: ts.Statement,
  name: string,
  file: ts.SourceFile,
): string | undefined {
  if (ts.isFunctionDeclaration(statement)) {
    if (name !== 'default' && statement.name?.text !== name) return undefined;
    return statement.getText(file).replace(/^\s*export\s+(?:default\s+)?/, '');
  }
  if (!ts.isVariableStatement(statement)) return undefined;
  const declaration = statement.declarationList.declarations.find(
    (candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name,
  );
  return declaration?.initializer?.getText(file);
}

function resolveCallbackModule(importer: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return undefined;
  const base = resolve(dirname(importer), specifier);
  const extension = extname(base);
  const candidates = [
    base,
    ...(extension === '.js' || extension === '.mjs' || extension === '.cjs'
      ? [`${base.slice(0, -extension.length)}.ts`, `${base.slice(0, -extension.length)}.tsx`]
      : []),
    ...(!extension
      ? [
          `${base}.ts`,
          `${base}.tsx`,
          `${base}.js`,
          join(base, 'index.ts'),
          join(base, 'index.tsx'),
          join(base, 'index.js'),
        ]
      : []),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function runtimeCallbackDeclarationNames(statement: ts.Statement): readonly string[] {
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name)
    return [statement.name.text];
  if (!ts.isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.flatMap((declaration) =>
    ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
  );
}

function callbackScriptKind(path: string): ts.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (path.endsWith('.js') || path.endsWith('.mjs') || path.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function objectPropertyName(name: ts.PropertyName | undefined): string | undefined {
  if (!name) return undefined;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined;
}

// The analysis lives in this module so the handler-instrumentation cache fingerprint covers it.
/** Participant methods that only read: a `context.models.<Name>` reached only through these is read, not written. */
const participantReadMethods = new Set(['get', 'query', 'findPage', 'count', 'aggregate']);
const participantCreateMethods = new Set(['create', 'insert']);

/**
 * Classifies the models a transactional handler writes through its context's participant clients
 * (`context.models.<Name>`) into:
 * - `mutated`: models written via `patch`/`update`/`edit`/`delete` or unanalyzable uses (handed on, computed member,
 *   or bare `models`), which must be read for edit so read-then-edit never upgrades a shared fence.
 * - `createOnly`: models written exclusively via `create`/`insert` (never mutated), whose point reads (`get`) must
 *   not take an exclusive lock on existing immutable rows.
 *
 * @internal Compiler instrumentation; exported for its unit test.
 */
export function callbackContextModelWriteModes(
  callback: ts.SignatureDeclaration & { readonly body?: ts.Node },
): { readonly mutated: readonly string[]; readonly createOnly: readonly string[] } {
  const contexts = new Set<string>();
  const modelsAliases = new Set<string>();
  for (const parameter of callback.parameters) {
    if (ts.isIdentifier(parameter.name)) contexts.add(parameter.name.text);
    else collectModelsAliases(parameter.name, modelsAliases);
  }
  const body = callback.body;
  if (!body || (contexts.size === 0 && modelsAliases.size === 0)) return { mutated: [], createOnly: [] };
  // `const { models } = context` (or `const models = context.models`) in the body.
  const findAliases = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const initializer = contextModelsUnwrap(node.initializer);
      if (ts.isIdentifier(initializer) && contexts.has(initializer.text) && ts.isObjectBindingPattern(node.name)) {
        collectModelsAliases(node.name, modelsAliases);
      } else if (ts.isIdentifier(node.name) && isContextModels(initializer, contexts)) {
        modelsAliases.add(node.name.text);
      }
    }
    ts.forEachChild(node, findAliases);
  };
  findAliases(body);
  const mutated = new Set<string>();
  const created = new Set<string>();
  const visit = (node: ts.Node): void => {
    const models = modelsReference(node, contexts, modelsAliases);
    if (models) {
      const parent = node.parent;
      const name = parent && ts.isPropertyAccessExpression(parent) && parent.expression === node
        ? parent.name.text
        : parent && ts.isElementAccessExpression(parent) && parent.expression === node
            && ts.isStringLiteralLike(parent.argumentExpression)
          ? parent.argumentExpression.text
          : undefined;
      if (!name) {
        // The whole participant map, or a computed member: the analysis cannot say which model is written.
        mutated.add('*');
      } else {
        const participant = parent as ts.Expression;
        const access = participant.parent;
        const method = access && ts.isPropertyAccessExpression(access) && access.expression === participant ? access.name.text : undefined;
        const called = access?.parent && ts.isCallExpression(access.parent) && access.parent.expression === access;
        if (method && called && participantReadMethods.has(method)) {
          // Read-only access.
        } else if (method && called && participantCreateMethods.has(method)) {
          created.add(name);
        } else {
          mutated.add(name);
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  const createOnly = mutated.has('*')
    ? []
    : [...created].filter((name) => !mutated.has(name)).sort();
  return { mutated: [...mutated].sort(), createOnly };
}

/**
 * The models a transactional handler may mutate through its context's participant clients (`context.models.<Name>`).
 *
 * @internal Compiler instrumentation; exported for its unit test.
 */
export function callbackContextModelWrites(callback: ts.SignatureDeclaration & { readonly body?: ts.Node }): readonly string[] {
  return callbackContextModelWriteModes(callback).mutated;
}

function contextModelsUnwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current)
    || ts.isSatisfiesExpression(current) || ts.isTypeAssertionExpression(current)) current = current.expression;
  return current;
}

function collectModelsAliases(pattern: ts.BindingName, aliases: Set<string>): void {
  if (!ts.isObjectBindingPattern(pattern)) return;
  for (const element of pattern.elements) {
    const property = element.propertyName ?? element.name;
    if (ts.isIdentifier(property) && property.text === 'models' && ts.isIdentifier(element.name)) aliases.add(element.name.text);
  }
}

function isContextModels(expression: ts.Expression, contexts: ReadonlySet<string>): boolean {
  const target = contextModelsUnwrap(expression);
  return ts.isPropertyAccessExpression(target) && target.name.text === 'models'
    && ts.isIdentifier(contextModelsUnwrap(target.expression)) && contexts.has((contextModelsUnwrap(target.expression) as ts.Identifier).text);
}

/** The node itself when it is a reference to a context's participant map: `context.models` or a `models` alias. */
function modelsReference(node: ts.Node, contexts: ReadonlySet<string>, aliases: ReadonlySet<string>): ts.Expression | undefined {
  if (ts.isPropertyAccessExpression(node) && isContextModels(node, contexts)) {
    // `const models = context.models` declares an alias, whose uses are followed instead.
    let declaration: ts.Node = node.parent;
    while (ts.isParenthesizedExpression(declaration) || ts.isAsExpression(declaration) || ts.isNonNullExpression(declaration)
      || ts.isSatisfiesExpression(declaration) || ts.isTypeAssertionExpression(declaration)) declaration = declaration.parent;
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && aliases.has(declaration.name.text)) return undefined;
    return node;
  }
  if (ts.isIdentifier(node) && aliases.has(node.text)) {
    const parent = node.parent;
    // A declaration or a property name is not a use of the alias.
    if (parent && (ts.isBindingElement(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.name === node) return undefined;
    if (parent && ts.isPropertyAccessExpression(parent) && parent.name === node) return undefined;
    if (parent && ts.isBindingElement(parent) && parent.propertyName === node) return undefined;
    if (parent && ts.isPropertyAssignment(parent) && parent.name === node) return undefined;
    return node;
  }
  return undefined;
}

/**
 * The callback's `const name = <initializer>` declarations, by name, so an argument that names a local record
 * (`const ports = { audits: [Audit] }; run(ports)`) reaches the module values its literal holds. A name declared more
 * than once, or without an initializer, maps to undefined: which declaration an argument means is not known here.
 */
function applicationLocalConstInitializers(body: ts.Node): ReadonlyMap<string, ts.Expression | undefined> {
  const initializers = new Map<string, ts.Expression | undefined>();
  const unknown = (name: string): void => { initializers.set(name, undefined); };
  // Const-ness is read from the declaration list being visited: a transformed callback body has no parent links.
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclarationList(node)) {
      const constant = (node.flags & ts.NodeFlags.Const) !== 0;
      for (const declaration of node.declarations) {
        if (ts.isIdentifier(declaration.name) && constant && !initializers.has(declaration.name.text)) {
          initializers.set(declaration.name.text, declaration.initializer);
        } else {
          const names = new Set<string>();
          collectBindingNames(declaration.name, names);
          for (const name of names) unknown(name);
        }
      }
    } else if (ts.isParameter(node)) {
      const names = new Set<string>();
      collectBindingNames(node.name, names);
      for (const name of names) unknown(name);
    } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) unknown(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return initializers;
}

/**
 * The module-value expressions one call argument reaches: the argument itself when it is a path (`Models`,
 * `records.offers`), and every path inside the object and array literals, spreads, branches (`a ? b : c`, `a ?? b`),
 * indexed values (`records[kind]` reaches `records`) and constructor arguments that build it, following a local
 * `const` to its initializer. Calls and functions inside an argument are analyzed as calls of their own.
 */
function applicationArgumentCaptureExpressions(
  argument: ts.Expression,
  unwrap: (expression: ts.Expression) => ts.Expression,
  localConstInitializers: ReadonlyMap<string, ts.Expression | undefined>,
): readonly { readonly expression: ts.Expression; readonly nested: boolean }[] {
  const collected: { readonly expression: ts.Expression; readonly nested: boolean }[] = [];
  const visit = (expression: ts.Expression, depth: number, followed: ReadonlySet<string>): void => {
    if (depth > 8) return;
    const unwrapped = unwrap(expression);
    if (ts.isIdentifier(unwrapped) || ts.isPropertyAccessExpression(unwrapped)) {
      const root = expressionRootIdentifier(unwrapped);
      const initializer = root ? localConstInitializers.get(root.text) : undefined;
      if (root && initializer && !followed.has(root.text)) {
        visit(initializer, depth + 1, new Set([...followed, root.text]));
        return;
      }
      collected.push({ expression: unwrapped, nested: depth > 0 });
      return;
    }
    if (ts.isObjectLiteralExpression(unwrapped)) {
      for (const property of unwrapped.properties) {
        if (ts.isPropertyAssignment(property)) visit(property.initializer, depth + 1, followed);
        else if (ts.isShorthandPropertyAssignment(property)) visit(property.name, depth + 1, followed);
        else if (ts.isSpreadAssignment(property)) visit(property.expression, depth + 1, followed);
      }
      return;
    }
    if (ts.isArrayLiteralExpression(unwrapped)) {
      for (const element of unwrapped.elements) {
        if (ts.isSpreadElement(element)) visit(element.expression, depth + 1, followed);
        else if (!ts.isOmittedExpression(element)) visit(element, depth + 1, followed);
      }
      return;
    }
    if (ts.isConditionalExpression(unwrapped)) {
      visit(unwrapped.whenTrue, depth + 1, followed);
      visit(unwrapped.whenFalse, depth + 1, followed);
      return;
    }
    if (ts.isBinaryExpression(unwrapped)) {
      const operator = unwrapped.operatorToken.kind;
      if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken
        || operator === ts.SyntaxKind.AmpersandAmpersandToken) {
        visit(unwrapped.left, depth + 1, followed);
        visit(unwrapped.right, depth + 1, followed);
      } else if (operator === ts.SyntaxKind.CommaToken) visit(unwrapped.right, depth + 1, followed);
      return;
    }
    if (ts.isElementAccessExpression(unwrapped) || ts.isAwaitExpression(unwrapped)) {
      visit(unwrapped.expression, depth + 1, followed);
      return;
    }
    if (ts.isNewExpression(unwrapped)) {
      for (const constructorArgument of unwrapped.arguments ?? []) visit(constructorArgument, depth + 1, followed);
    }
  };
  visit(argument, 0, new Set());
  return collected;
}

/** Whether a captured argument's root is an import of its module. */
function importedApplicationArgument(expression: ts.Expression, file: ts.SourceFile): boolean {
  const root = expressionRootIdentifier(expression);
  return root !== undefined && applicationCallbackIsImported(root.text, file);
}
