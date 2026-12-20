/**
 * Classifies PostgreSQL failures into permanent refusals and everything else.
 *
 * A constraint or privilege violation is a deterministic answer from the
 * database: redelivering the same command against the same schema and grants
 * repeats it. Processors record it as a typed terminal result at once instead
 * of spending their bounded delivery attempts. Serialization failures,
 * deadlocks, connection loss and unknown faults are not refusals and keep the
 * existing retry behavior.
 *
 * The refusal carries only schema metadata (constraint, table, column). It
 * never copies the server's `detail`, which can contain row values.
 */
export type ApplicationDatabaseRefusalReason =
  | 'unique_violation'
  | 'foreign_key_violation'
  | 'check_violation'
  | 'not_null_violation'
  | 'exclusion_violation'
  | 'permission_denied';

export interface ApplicationDatabaseRefusal {
  readonly reason: ApplicationDatabaseRefusalReason;
  readonly sqlState: string;
  readonly constraint?: string;
  readonly table?: string;
  readonly column?: string;
}

const refusalReasons: Readonly<Record<string, ApplicationDatabaseRefusalReason>> = {
  '23505': 'unique_violation',
  '23503': 'foreign_key_violation',
  '23514': 'check_violation',
  '23502': 'not_null_violation',
  '23P01': 'exclusion_violation',
  '42501': 'permission_denied',
};

/**
 * Refusals whose outcome depends on other rows, so a concurrent writer can
 * cause one that a fresh attempt would not repeat. The command transaction
 * retries these once against current state before treating them as permanent.
 */
const stateDependentReasons: ReadonlySet<ApplicationDatabaseRefusalReason> = new Set([
  'unique_violation',
  'foreign_key_violation',
  'exclusion_violation',
]);

const identifierPattern = /^[A-Za-z_][A-Za-z0-9_$.]{0,190}$/;

/** Returns the typed refusal carried by `error` or its cause chain, if any. */
export function applicationDatabaseRefusal(error: unknown): ApplicationDatabaseRefusal | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth += 1) {
    const carried = Reflect.get(current, 'refusal');
    if (Reflect.get(current, 'code') === 'ARCHIMANCY_DATABASE_REFUSED' && isApplicationDatabaseRefusal(carried)) return carried;
    const code = Reflect.get(current, 'code');
    const reason = typeof code === 'string' ? refusalReasons[code] : undefined;
    if (reason && typeof code === 'string') return refusalFrom(current, reason, code);
    current = Reflect.get(current, 'cause');
  }
  return undefined;
}

export function isStateDependentApplicationDatabaseRefusal(refusal: ApplicationDatabaseRefusal): boolean {
  return stateDependentReasons.has(refusal.reason);
}

export function isApplicationDatabaseRefusal(value: unknown): value is ApplicationDatabaseRefusal {
  if (!value || typeof value !== 'object') return false;
  const reason = Reflect.get(value, 'reason');
  const sqlState = Reflect.get(value, 'sqlState');
  if (typeof sqlState !== 'string' || refusalReasons[sqlState] !== reason) return false;
  return ['constraint', 'table', 'column'].every((field) => {
    const entry = Reflect.get(value, field);
    return entry === undefined || (typeof entry === 'string' && identifierPattern.test(entry));
  });
}

export function applicationDatabaseRefusalMessage(subject: string, refusal: ApplicationDatabaseRefusal): string {
  const target = [
    refusal.constraint ? `constraint ${refusal.constraint}` : undefined,
    refusal.table ? `table ${refusal.table}` : undefined,
    refusal.column ? `column ${refusal.column}` : undefined,
  ].filter((part): part is string => part !== undefined).join(', ');
  return `${subject} was refused by the database: ${refusal.reason}${target ? ` on ${target}` : ''}.`;
}

/** The typed error a runtime throws once a refusal is known to be permanent. */
export class ApplicationDatabaseRefusedError extends Error {
  readonly code = 'ARCHIMANCY_DATABASE_REFUSED';
  constructor(readonly refusal: ApplicationDatabaseRefusal, subject: string, options?: { readonly cause?: unknown }) {
    super(applicationDatabaseRefusalMessage(subject, refusal), options);
    this.name = 'ApplicationDatabaseRefusedError';
  }
}

function refusalFrom(error: object, reason: ApplicationDatabaseRefusalReason, sqlState: string): ApplicationDatabaseRefusal {
  // postgres.js names these constraint_name/table_name/column_name; node-postgres
  // names them constraint/table/column. Accept only identifier-shaped values.
  const field = (...names: readonly string[]) => {
    for (const name of names) {
      const value = Reflect.get(error, name);
      if (typeof value === 'string' && identifierPattern.test(value)) return value;
    }
    return undefined;
  };
  const constraint = field('constraint_name', 'constraint');
  const table = field('table_name', 'table') ?? (reason === 'permission_denied' ? tableFromPrivilegeMessage(error) : undefined);
  const column = field('column_name', 'column');
  return {
    reason,
    sqlState,
    ...(constraint ? { constraint } : {}),
    ...(table ? { table } : {}),
    ...(column ? { column } : {}),
  };
}

function tableFromPrivilegeMessage(error: object): string | undefined {
  const message = Reflect.get(error, 'message');
  if (typeof message !== 'string') return undefined;
  const match = /permission denied for (?:table|relation|sequence|view|materialized view) "?([A-Za-z_][A-Za-z0-9_$.]*)"?/.exec(message)
    ?? /row-level security policy for table "([A-Za-z_][A-Za-z0-9_$.]*)"/.exec(message);
  const table = match?.[1];
  return table && identifierPattern.test(table) ? table : undefined;
}
