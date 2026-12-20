// typecast-file-boundary: JSON Schema field records are structurally checked before projecting DuckDB column types.

export function duckDbSqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function duckDbSchemaType(
  value: unknown,
  path: string,
  errorPrefix = 'DuckDB lakehouse',
): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${errorPrefix} schema field ${path} is invalid.`);
  }
  const schema = value as Readonly<Record<string, unknown>>;
  const alternatives = Array.isArray(schema.anyOf)
    ? schema.anyOf.filter(
        (candidate) =>
          candidate
          && typeof candidate === 'object'
          && !Array.isArray(candidate)
          && Reflect.get(candidate, 'type') !== 'null',
      )
    : undefined;
  if (alternatives) {
    if (alternatives.length !== 1) return 'JSON';
    return duckDbSchemaType(alternatives[0], path, errorPrefix);
  }
  const type = schema.type;
  if (Array.isArray(type)) {
    const concrete = type.filter((candidate) => candidate !== 'null');
    if (concrete.length !== 1) return 'JSON';
    return duckDbSchemaType({ ...schema, type: concrete[0] }, path, errorPrefix);
  }
  if (type === 'string') return 'VARCHAR';
  if (type === 'integer') return 'BIGINT';
  if (type === 'number') return 'DOUBLE';
  if (type === 'boolean') return 'BOOLEAN';
  if (type === 'array') {
    return schema.items
      ? `${duckDbSchemaType(schema.items, `${path}[]`, errorPrefix)}[]`
      : 'JSON';
  }
  if (type === 'object') {
    if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
      return 'JSON';
    }
    const fields = Object.entries(schema.properties as Readonly<Record<string, unknown>>);
    if (fields.length === 0) return 'JSON';
    return `STRUCT(${fields.map(([name, child]) => `${duckDbSqlIdentifier(name)} ${duckDbSchemaType(child, `${path}.${name}`, errorPrefix)}`).join(', ')})`;
  }
  return 'JSON';
}
