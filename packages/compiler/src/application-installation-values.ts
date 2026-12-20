/**
 * Preserve a TypeKro reference embedded in the serialized ApplicationGraph as
 * a KRO expression string. Graph values pass through JSON before workload
 * lowering, so accept both live branded references and their plain descriptor
 * representation.
 */
export function applicationGraphStringValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const prefix = '__KUBERNETES_REF___schema___';
    const fieldPath = value.startsWith(prefix) && value.endsWith('__')
      ? value.slice(prefix.length, -2)
      : undefined;
    return applicationGraphReferenceFieldPath(fieldPath) ? `\${schema.${fieldPath}}` : value;
  }
  if (!isObjectLike(value)) return undefined;
  if (Reflect.get(value, Symbol.for('TypeKro.KubernetesRef')) === true) {
    const resourceId = Reflect.get(value, 'resourceId');
    const fieldPath = Reflect.get(value, 'fieldPath');
    if (resourceId === '__schema__' && nonEmptyString(fieldPath)) return `\${schema.${fieldPath}}`;
    if (nonEmptyString(resourceId) && nonEmptyString(fieldPath)) return `\${${resourceId}.${fieldPath}}`;
  }
  // Serialized graph values can cross package boundaries where the TypeKro
  // brand symbol is unavailable. Preserve the same reference shape by its
  // stable fields so installation materialization can resolve it.
  if (isSerializedKubernetesReference(value)) {
    const resourceId = value.resourceId;
    const fieldPath = value.fieldPath;
    if (resourceId === '__schema__') return `\${schema.${fieldPath}}`;
    return `\${${resourceId}.${fieldPath}}`;
  }
  const expression = Reflect.get(value, 'expression');
  if ((
    Reflect.get(value, Symbol.for('TypeKro.CelExpression')) === true
    || Object.keys(value).every((key) => key === 'expression' || key === '__isTemplate')
  ) && nonEmptyString(expression)) {
    return `\${${expression}}`;
  }
  return undefined;
}

/** Validate an explicitly supplied WorkflowEngine token reference after graph serialization. */
export function validateApplicationWorkflowTokenSecretReference(value: unknown, label: string): void {
  if (value === undefined) return;
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    // typecast: graph references are structurally validated before their fields are consumed.
    const reference = value as Readonly<Record<string, unknown>>;
    const allowedKeys = new Set(['apiVersion', 'kind', 'name', 'namespace']);
    if (Object.keys(reference).some((key) => !allowedKeys.has(key))) throw new Error();
    const apiVersion = applicationGraphStringValue(reference.apiVersion);
    const kind = applicationGraphStringValue(reference.kind);
    const name = applicationGraphStringValue(reference.name);
    const namespace = reference.namespace === undefined
      ? undefined
      : applicationGraphStringValue(reference.namespace);
    const expression = (field: string | undefined): boolean => Boolean(
      field && field.startsWith('${') && field.endsWith('}') && field.slice(2, -1).trim(),
    );
    if (!apiVersion || (!expression(apiVersion) && apiVersion !== 'v1')
      || !kind || (!expression(kind) && kind !== 'Secret')
      || !name || (!expression(name) && !name.trim())
      || (reference.namespace !== undefined && (!namespace || (!expression(namespace) && !namespace.trim())))) {
      throw new Error();
    }
  } catch {
    throw new Error(`${label} must reference a named Kubernetes Secret.`);
  }
}

/** Compose literals and serialized ApplicationGraph expressions as one KRO string. */
export function applicationGraphInterpolate(
  ...parts: readonly unknown[]
): string {
  const values = parts.map(applicationGraphStringValue);
  const expressions = values.map(applicationGraphExpression);
  if (expressions.every((expression) => expression === undefined)) {
    return values.map((value) => value ?? '').join('');
  }
  const expression = values
    .map((value, index) => {
      const dynamic = expressions[index];
      return dynamic ? `string(${dynamic})` : JSON.stringify(value ?? '');
    })
    .join(' + ');
  return `\${${expression}}`;
}

/**
 * Encode graph-aware endpoint values as one JSON string expression suitable
 * for Kubernetes environment variables. This prevents `${...}` references
 * from becoming nested marker text after JSON serialization.
 */
export function applicationGraphJsonStringArray(
  values: readonly unknown[],
): string {
  const strings = values.map(applicationGraphStringValue);
  const expressions = strings.map(applicationGraphExpression);
  if (expressions.every((expression) => expression === undefined)) {
    return JSON.stringify(strings.map((value) => value ?? ''));
  }
  const parts: string[] = [JSON.stringify('["')];
  strings.forEach((value, index) => {
    if (index > 0) parts.push(JSON.stringify('","'));
    const dynamic = expressions[index];
    parts.push(dynamic ? `string(${dynamic})` : JSON.stringify(value ?? ''));
  });
  parts.push(JSON.stringify('"]'));
  return `\${${parts.join(' + ')}}`;
}

function applicationGraphExpression(value: string | undefined): string | undefined {
  return value?.startsWith('${') && value.endsWith('}')
    ? value.slice(2, -1)
    : undefined;
}

export function applicationGraphServiceHost(name: string, namespace: unknown): string {
  return `${name}.${applicationGraphStringValue(namespace) ?? 'default'}.svc.cluster.local`;
}

export function applicationGraphNumberValue(value: unknown): number | string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const expression = applicationGraphStringValue(value);
  return expression?.startsWith('${') ? expression : undefined;
}

/** Preserve a concrete or installation-derived boolean as a KRO includeWhen value. */
export function applicationGraphBooleanCondition(value: unknown): string | undefined {
  if (typeof value === 'boolean') return String(value);
  const expression = applicationGraphStringValue(value);
  return expression?.startsWith('${') ? expression : undefined;
}

/** Combine typed installation booleans into one KRO includeWhen expression. */
export function applicationGraphAllConditions(...values: readonly unknown[]): string | undefined {
  const conditions = values
    .map(applicationGraphBooleanCondition)
    .filter((value): value is string => value !== undefined && value !== 'true');
  if (conditions.includes('false')) return 'false';
  if (conditions.length === 0) return undefined;
  if (conditions.length === 1) return conditions[0];
  return `\${${conditions.map((condition) => {
    const trimmed = condition.trim();
    return `(${trimmed.startsWith('${') && trimmed.endsWith('}') ? trimmed.slice(2, -1) : trimmed})`;
  }).join(' && ')}}`;
}

/** Normalize a compiler boolean into KRO's standalone-expression grammar. */
export function applicationKroIncludeWhen(condition: string | undefined): string | undefined {
  if (condition === undefined || condition === 'true') return undefined;
  if (condition === 'false') return '${false}';
  if (condition.startsWith('${') && condition.endsWith('}')) return condition;
  throw new Error(`KRO includeWhen condition must be a standalone expression, received ${JSON.stringify(condition)}.`);
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === 'object' || typeof value === 'function') && value !== null;
}

function isSerializedKubernetesReference(
  value: object,
): value is { readonly resourceId: string; readonly fieldPath: string } {
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== 'fieldPath' || keys[1] !== 'resourceId') return false;
  const resourceId = Reflect.get(value, 'resourceId');
  const fieldPath = Reflect.get(value, 'fieldPath');
  return typeof resourceId === 'string' && /^[A-Za-z0-9_.-]+$/.test(resourceId)
    && applicationGraphReferenceFieldPath(fieldPath);
}

/** Canonical dotted reference path whose segments are Kubernetes JSON field names supported by graph expressions. */
export function applicationGraphReferenceFieldPath(value: unknown): value is string {
  return typeof value === 'string'
    && value.split('.').every((segment) => /^[A-Za-z0-9_-]+$/.test(segment));
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
