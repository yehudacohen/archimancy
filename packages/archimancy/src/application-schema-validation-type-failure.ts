import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';

/** @internal Preserve a TypeError boundary while reusing the single closed
 * diagnostic copier. No arbitrary cause/context or payload is retained. */
export function createApplicationSchemaValidationTypeFailure(
  message: string,
  failure: Parameters<typeof createApplicationSchemaValidationFailure>[1],
) {
  const diagnostic = createApplicationSchemaValidationFailure(message, failure);
  const error = Object.assign(new TypeError(message), { code: diagnostic.code, context: diagnostic.context });
  Object.defineProperties(error, {
    code: { writable: false, configurable: false },
    context: { writable: false, configurable: false },
  });
  return error;
}
