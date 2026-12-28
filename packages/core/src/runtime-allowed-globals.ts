function createImmutableStringSet(values: readonly string[]): ReadonlySet<string> {
  const backing = new Set<string>(values);
  const facade: ReadonlySet<string> = {
    get size(): number {
      return backing.size;
    },
    has(value: string): boolean {
      return backing.has(value);
    },
    forEach(
      callbackfn: (value: string, value2: string, set: ReadonlySet<string>) => void,
      thisArg?: unknown,
    ): void {
      for (const value of backing) {
        callbackfn.call(thisArg, value, value, facade);
      }
    },
    entries(): SetIterator<[string, string]> {
      return backing.entries();
    },
    keys(): SetIterator<string> {
      return backing.keys();
    },
    values(): SetIterator<string> {
      return backing.values();
    },
    [Symbol.iterator](): SetIterator<string> {
      return backing.values();
    },
  };
  return Object.freeze(facade);
}

/**
 * Standard JavaScript and Node.js runtime globals available directly in
 * generated worker callbacks without lexical capture.
 */
export const APPLICATION_RUNTIME_STANDARD_GLOBALS: readonly string[] = Object.freeze([
  'ArrayBuffer',
  'Atomics',
  'BigInt',
  'BigInt64Array',
  'BigUint64Array',
  'Blob',
  'DOMException',
  'DataView',
  'Float32Array',
  'Float64Array',
  'FormData',
  'Infinity',
  'Int16Array',
  'Int32Array',
  'Int8Array',
  'Intl',
  'Iterator',
  'NaN',
  'Proxy',
  'ReadableStream',
  'Request',
  'SharedArrayBuffer',
  'TransformStream',
  'Uint16Array',
  'Uint32Array',
  'Uint8ClampedArray',
  'WeakRef',
  'WritableStream',
  'atob',
  'btoa',
  'clearImmediate',
  'clearInterval',
  'decodeURI',
  'encodeURI',
  'isFinite',
  'isNaN',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'setInterval',
]);

/**
 * Core language/runtime globals allowed directly in serialized callbacks
 * alongside `APPLICATION_RUNTIME_STANDARD_GLOBALS`. Kept separate from
 * route dependency intrinsic bindings so lexical shadows such as `TypeError`
 * or `structuredClone` keep precedence during module preparation.
 */
export const APPLICATION_RUNTIME_INTRINSIC_GLOBALS: readonly string[] = Object.freeze([
  'AbortController',
  'AbortSignal',
  'Array',
  'Boolean',
  'Buffer',
  'Date',
  'Error',
  'Headers',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'Promise',
  'Reflect',
  'RegExp',
  'Response',
  'Set',
  'String',
  'Symbol',
  'TextDecoder',
  'TextEncoder',
  'URL',
  'URLSearchParams',
  'Uint8Array',
  'WeakMap',
  'WeakSet',
  'clearTimeout',
  'console',
  'crypto',
  'decodeURIComponent',
  'encodeURIComponent',
  'fetch',
  'globalThis',
  'parseFloat',
  'parseInt',
  'process',
  'setTimeout',
  'undefined',
]);

const APPLICATION_COMMAND_HANDLER_EXTRA_GLOBALS: readonly string[] = Object.freeze([
  'AggregateError',
  'CustomEvent',
  'EvalError',
  'Event',
  'EventTarget',
  'Function',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'structuredClone',
]);

/**
 * Single shared immutable allowlist of runtime globals accepted by both
 * compile-time (`diagnoseApplicationCommandHandlerClosures`) and runtime
 * (`validateApplicationCommandHandlerClosure`) model command-handler closure checks.
 */
export const APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS: ReadonlySet<string> =
  createImmutableStringSet(
    [
      ...APPLICATION_RUNTIME_STANDARD_GLOBALS,
      ...APPLICATION_RUNTIME_INTRINSIC_GLOBALS,
      ...APPLICATION_COMMAND_HANDLER_EXTRA_GLOBALS,
    ].sort(),
  );
