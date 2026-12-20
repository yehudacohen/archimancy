declare function register(handler: () => unknown): unknown;
export const authoredHandler = register(async () => 'ok');
export const anonymousHandler = register(function () { return 'anonymous'; });
export const nestedHandler = register(async () => (() => 'nested')());
export const sameLineFirst = register(() => 'first'); register(() => 'second');
export const multilineHandler = register(
  () => 'multi',
);
export const ambiguousHandler = register(() => register(() => 'inner'));
