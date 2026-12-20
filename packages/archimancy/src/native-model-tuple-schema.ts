import { getTableColumns } from 'drizzle-orm';
import { getTableConfig, type AnyPgTable } from 'drizzle-orm/pg-core';
import type { NativeIdentityContract, NativeIdentityField, NativeIdentityValueType } from './native-model-identity.js';

/** Lossless physical key codecs; int8 qualifies only as a JS bigint (`mode: 'bigint'`), never a lossy number. */
function tupleValueType(sqlType: string, dataType: string): NativeIdentityValueType | undefined {
  if (sqlType === 'text' || sqlType === 'uuid') return sqlType;
  if (sqlType === 'smallint') return 'int2';
  if (sqlType === 'integer') return 'int4';
  if (sqlType === 'bigint' && dataType === 'bigint') return 'int8';
  return undefined;
}

/** Complete physical PK metadata; selection order cannot change wire/lock identity. */
export function nativeTupleIdentityForTable(table: AnyPgTable, selected: readonly string[]): NonNullable<NativeIdentityContract['tuple']> {
  const columns = getTableColumns(table), config = getTableConfig(table);
  const inline = config.columns.filter(column => column.primary);
  if (selected.length < 2 || new Set(selected).size !== selected.length
    || config.primaryKeys.length > 1 || (config.primaryKeys.length && inline.length)
    || (!config.primaryKeys.length && inline.length !== 1)) {
    throw new Error('archimancy-native-tuple-primary-key-invalid');
  }
  const physical = config.primaryKeys[0]?.columns ?? inline;
  // Drizzle PK constraints contain extra-config wrappers, not the base column
  // objects. Resolve each physical name uniquely within this exact table.
  const properties = physical.map(column => {
    const matches = Object.entries(columns).filter(([, candidate]) => candidate.name === column.name);
    return matches.length === 1 ? matches[0]?.[0] : undefined;
  });
  if (physical.length < 2 || properties.some(property => property === undefined)
    || new Set(physical).size !== physical.length || properties.length !== selected.length
    // typecast: the preceding check refused any undefined property.
    || properties.some(property => !selected.includes(property!))) {
    throw new Error('archimancy-native-tuple-primary-key-invalid');
  }
  if (new Set(physical.map(column => column.name)).size !== physical.length
    || new Set(properties).size !== properties.length) throw new Error('archimancy-native-tuple-primary-key-invalid');
  const fields = physical.map((physicalColumn, index): NativeIdentityField => {
    const property = properties[index];
    const column = property ? columns[property] : undefined;
    if (!column || column.name !== physicalColumn.name) throw new Error('archimancy-native-tuple-primary-key-invalid');
    const valueType = tupleValueType(column.getSQLType(), column.dataType);
    if (!column.notNull || !valueType || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(column.name)) {
      throw new Error(`archimancy-native-tuple-column-unqualified: ${config.name}.${column.name} must be a NOT NULL text, uuid, smallint, integer or bigint({ mode: 'bigint' }) column.`);
    }
    // typecast: the physical-name check above resolved this property.
    return Object.freeze({ property: properties[index]!, column: column.name, valueType });
  });
  return Object.freeze({ apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1', fields: Object.freeze(fields) });
}
