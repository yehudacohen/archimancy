import type { ArchimancyError, SchemaValidationObservation } from '@archimancy/core';

function data(value: unknown, name: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  try {
    const field = Object.getOwnPropertyDescriptor(value, name);
    return field && Object.hasOwn(field, 'value') ? field.value : undefined;
  } catch { return undefined; }
}
function count(value: unknown, name: string): number | undefined {
  const field = data(value, name);
  return typeof field === 'number' && Number.isSafeInteger(field) && field >= 0 ? field : undefined;
}

/** Copy only the closed scalar observation, never arbitrary SDK context/payload.
 * Descriptor reads avoid ordinary accessors; this is not a Proxy sandbox. */
function observation(value: unknown): SchemaValidationObservation | undefined {
  const phase = data(value, 'phase'), reason = data(value, 'reason');
  if (phase === 'validation' && (reason === 'evaluations' || reason === 'evaluation-depth' || reason === 'keyword-work')
    && data(value, 'measurementComplete') === true) {
    const evaluations = count(value, 'evaluations'), maximumEvaluations = count(value, 'maximumEvaluations');
    const maximumEvaluationDepth = count(value, 'maximumEvaluationDepth'), valueNodes = count(value, 'valueNodes');
    const valueBytes = count(value, 'valueBytes'), schemaNodes = count(value, 'schemaNodes');
    if (evaluations === undefined || maximumEvaluations === undefined || maximumEvaluationDepth === undefined
      || valueNodes === undefined || valueBytes === undefined || schemaNodes === undefined) return undefined;
    const keywordWork = count(value, 'keywordWork'), maximumKeywordWork = count(value, 'maximumKeywordWork');
    if (reason === 'keyword-work' && (keywordWork === undefined || maximumKeywordWork === undefined)) return undefined;
    const keyword = keywordWork !== undefined && maximumKeywordWork !== undefined ? { keywordWork, maximumKeywordWork } : {};
    return Object.freeze({ phase, reason, ...keyword, evaluations, maximumEvaluations, maximumEvaluationDepth,
      valueNodes, valueBytes, schemaNodes, measurementComplete: true });
  }
  if ((phase === 'schema-sizing' || phase === 'value-sizing')
    && (reason === 'measurement-work' || reason === 'data-depth' || reason === 'collection-length' || reason === 'invalid-json')
    && data(value, 'measurementComplete') === false) {
    const nodesObserved = count(value, 'nodesObserved'), bytesObserved = count(value, 'bytesObserved');
    const measurementWork = count(value, 'measurementWork'), maximumMeasurementWork = count(value, 'maximumMeasurementWork');
    const maximumDataDepth = count(value, 'maximumDataDepth');
    if (nodesObserved === undefined || bytesObserved === undefined || measurementWork === undefined
      || maximumMeasurementWork === undefined || maximumDataDepth === undefined) return undefined;
    return Object.freeze({ phase, reason, nodesObserved, bytesObserved, measurementWork,
      maximumMeasurementWork, maximumDataDepth, measurementComplete: false });
  }
  return undefined;
}

class ApplicationSchemaValidationFailure extends Error {
  readonly code: 'SCHEMA_INVALID' | 'SCHEMA_UNSUPPORTED' | 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED';
  readonly context: Readonly<{ readonly schemaValidation?: SchemaValidationObservation }>;
  constructor(message: string, failure: Pick<ArchimancyError, 'code' | 'context'>) {
    super(message);
    const suppliedCode = data(failure, 'code');
    this.code = suppliedCode === 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED' || suppliedCode === 'SCHEMA_UNSUPPORTED'
      ? suppliedCode : 'SCHEMA_INVALID';
    const measured = observation(data(data(failure, 'context'), 'schemaValidation'));
    this.context = Object.freeze(measured ? { schemaValidation: measured } : {});
    Object.defineProperties(this, { code: { writable: false, configurable: false }, context: { writable: false, configurable: false } });
  }
}

/** @internal Application schema-boundary diagnostic only. Does not validate input, change
 * retry/authorization/commit rules, or guarantee transport through provider SDKs. */
export function createApplicationSchemaValidationFailure(message: string, failure: Pick<ArchimancyError, 'code' | 'context'>): ApplicationSchemaValidationFailure {
  return new ApplicationSchemaValidationFailure(message, failure);
}

/** @internal The closed code and scalar observation of a framework-issued schema failure; undefined for any other value. */
export function applicationSchemaValidationFailureFacts(value: unknown): {
  readonly code: ApplicationSchemaValidationFailure['code'];
  readonly observation?: SchemaValidationObservation;
} | undefined {
  if (!(value instanceof ApplicationSchemaValidationFailure)) return undefined;
  const observation = value.context.schemaValidation;
  return Object.freeze(observation ? { code: value.code, observation } : { code: value.code });
}
