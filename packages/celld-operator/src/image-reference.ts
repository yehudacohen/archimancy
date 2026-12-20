/** Shared immutable OCI image reference for fleet admission and operator installation. */
export const namedImmutableImagePattern = '[a-z0-9][a-z0-9._-]*(?::[0-9]{1,5})?(?:/[a-z0-9][a-z0-9._-]*)*(?::[A-Za-z0-9._-]+)?@sha256:[a-f0-9]{64}';
export const namedImmutableImage = new RegExp(`^${namedImmutableImagePattern}$`);
/**
 * Exact immutable reference as observed or admitted: a bare `sha256:` image ID
 * or a named immutable reference. Owned installation keeps the named grammar.
 */
export const exactImmutableImagePattern = `(?:sha256:[a-f0-9]{64}|${namedImmutableImagePattern})`;
export const exactImmutableImage = new RegExp(`^${exactImmutableImagePattern}$`);
