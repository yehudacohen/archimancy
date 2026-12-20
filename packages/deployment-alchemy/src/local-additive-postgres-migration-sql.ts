/** Narrow online DDL used by journal-backed Local migrations. Other SQL takes
 * the explicit migration path. Tokens outside this grammar are never executed
 * against a serving application. */
export function classifyLocalAdditivePostgresMigrationSql(sql: string): 'additive' | 'destructive-sql' | 'sql-not-proven-additive' {
  const statements = sql.split('--> statement-breakpoint').filter(part => part.trim().length > 0);
  if (statements.length === 0 || statements.length > 256) return 'sql-not-proven-additive';
  const parsed = statements.map(statementTokens);
  if (parsed.some(tokens => tokens?.some((token, index) =>
    token === 'TRUNCATE' || token === 'DROP' && ['TABLE', 'COLUMN', 'TYPE', 'INDEX', 'CONSTRAINT'].includes(tokens[index + 1] ?? '')))) {
    return 'destructive-sql';
  }
  return parsed.every(tokens => tokens && isAdditiveStatement(tokens)) ? 'additive' : 'sql-not-proven-additive';
}

function statementTokens(source: string): string[] | undefined {
  // Keep quoted identifiers and strings opaque. Restrict tokenization to
  // PostgreSQL syntax admitted by this gate. Dollar quotes, psql commands,
  // backslash escapes, block comments and folded SQL stay outside the grammar.
  const tokens: string[] = [];
  const scanner = /\s+|--[^\r\n]*|"(?:[^"\\\0]|"")+"|'(?:[^'\\\0]|'')*'|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|->>|[().,;\[\]-]/gyu;
  while (scanner.lastIndex < source.length) {
    const match = scanner.exec(source);
    if (!match) return;
    const token = match[0];
    if (!/^\s|^--/u.test(token)) tokens.push(token[0] === '"' || token[0] === "'" ? token : token.toUpperCase());
  }
  if (tokens.at(-1) === ';') tokens.pop();
  return tokens;
}

function isAdditiveStatement(tokens: readonly string[]): boolean {
  if (tokens.includes(';')) return false;
  if (tokens[0] === 'CREATE' && tokens[1] === 'TABLE') {
    const first = tokens.slice(2, 5).join(' ') === 'IF NOT EXISTS' ? 5 : 2;
    const end = tableEnd(tokens, first);
    if (end === undefined || tokens[end] !== '(' || !balancedColumnList(tokens.slice(end))) return false;
    return tokens.slice(end + 1, -1).every((token, index, columns) => {
      // Time zone qualifiers are builtin types. Other WITH clauses still need
      // separate admission, including storage options and query expressions.
      if (token === 'WITH') return ['TIME', 'TIMESTAMP'].includes(columns[index - 1] ?? '')
        && columns[index + 1] === 'TIME' && columns[index + 2] === 'ZONE';
      return ![
        'ALTER', 'AS', 'CREATE', 'DELETE', 'DO', 'DROP', 'GRANT', 'INHERITS', 'INSERT', 'LIKE',
        'MERGE', 'PARTITION', 'REFERENCES', 'REVOKE', 'SELECT', 'TRUNCATE', 'UPDATE',
      ].includes(token);
    });
  }
  if (tokens[0] === 'CREATE' && tokens[1] === 'INDEX') {
    const first = tokens.slice(2, 5).join(' ') === 'IF NOT EXISTS' ? 5 : 2;
    if (!identifier(tokens[first]) || tokens[first + 1] !== 'ON') return false;
    const end = tableEnd(tokens, first + 2);
    if (end === undefined) return false;
    const columns = tokens[end] === 'USING' && tokens[end + 1] === 'BTREE' ? end + 2 : end;
    return tokens[columns] === '(' && tokens.at(-1) === ')' && additiveIndexTerms(tokens.slice(columns + 1, -1));
  }
  if (tokens[0] === 'ALTER' && tokens[1] === 'TABLE') {
    const end = tableEnd(tokens, 2);
    if (end === undefined || tokens[end] !== 'ADD' || tokens[end + 1] !== 'COLUMN') return false;
    const column = tokens.slice(end + 2, end + 5).join(' ') === 'IF NOT EXISTS' ? end + 5 : end + 2;
    if (!identifier(tokens[column])) return false;
    // A nullable column of a builtin type preserves reads and writes from the
    // serving revision. Defaults, casts and constraints require review.
    return /^(?:BIGINT|BOOLEAN|BYTEA|DATE|DOUBLE PRECISION|INTEGER|JSON|JSONB|REAL|SMALLINT|TEXT|TIMESTAMP(?: WITH(?:OUT)? TIME ZONE)?|UUID)(?: \[ \])?$/u
      .test(tokens.slice(column + 1).join(' '));
  }
  return false;
}

function additiveIndexTerms(tokens: readonly string[]): boolean {
  let index = 0;
  for (;;) {
    if (identifier(tokens[index])) index += 1;
    else if (tokens[index] === '(' && identifier(tokens[index + 1]) && tokens[index + 2] === '->>'
      && tokens[index + 3]?.startsWith("'") && tokens[index + 4] === ')') index += 5;
    else return false;
    if (index === tokens.length) return true;
    if (tokens[index] !== ',') return false;
    index += 1;
  }
}

function tableEnd(tokens: readonly string[], first: number): number | undefined {
  const qualified = tokens[first + 1] === '.';
  const table = tokens[qualified ? first + 2 : first];
  if (!identifier(table) || !table || /^"?(?:__drizzle_|archimancy_|pg_)/iu.test(table)
    || qualified && !['PUBLIC', '"public"'].includes(tokens[first] ?? '')) return;
  return first + (qualified ? 3 : 1);
}

function identifier(token: string | undefined): boolean {
  return token !== undefined && /^(?:[A-Z_][A-Z_0-9]*|"[^"]+")$/u.test(token);
}

function balancedColumnList(tokens: readonly string[]): boolean {
  if (tokens.length < 4 || tokens.at(-1) !== ')') return false;
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token === '(') depth += 1;
    if (token === ')') depth -= 1;
    if (depth < 0 || depth === 0 && index !== tokens.length - 1) return false;
  }
  return depth === 0;
}
