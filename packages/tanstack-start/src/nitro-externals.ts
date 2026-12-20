/**
 * Native provider bindings must remain runtime dependencies. Nitro's nested
 * server build does not inherit the outer Vite SSR external list, so native
 * runtime facades (and their platform addon packages) stay external here for
 * host capture to anchor locally or install in the container native stage.
 */
export const nitroServerExternalPatterns: readonly RegExp[] = Object.freeze([
  /^@sentry\//u,
  /^@duckdb\//u,
  /^rivetkit(?:\/|$)/u,
  /^@rivetkit\//u,
]);
