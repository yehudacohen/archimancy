export type AgentControlGuardCode =
  | 'AGENT_CONTROL_STATIC_API_KEY_FORBIDDEN'
  | 'AGENT_CONTROL_MODEL_USE_FORBIDDEN'
  | 'AGENT_CONTROL_BUDGET_EXCEEDED'
  | 'AGENT_CONTROL_QUALIFICATION_REQUIRED'
  | 'AGENT_CONTROL_APPROVAL_REQUIRED'
  | 'AGENT_CONTROL_WORKBENCH_PROVIDER_REQUIRED'
  | 'AGENT_CONTROL_INVALID_CONFIG';

export class AgentControlGuardError extends Error {
  readonly code: AgentControlGuardCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: AgentControlGuardCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(`${code}: ${message}`);
    this.name = 'AgentControlGuardError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export type PiiRedactionCategory = 'card' | 'token' | 'jwt' | 'ssn' | 'custom';

export interface PiiRedactionFinding {
  readonly category: PiiRedactionCategory;
  readonly path: string;
  readonly count: number;
}

export interface PiiRedactionResult {
  readonly text: string;
  readonly redacted: boolean;
  readonly findings: readonly PiiRedactionFinding[];
}

export interface PiiRedactor {
  readonly id: string;
  redactText(input: string, path?: string): PiiRedactionResult;
  redactValue<T>(value: T, path?: string): {
    readonly value: T;
    readonly redacted: boolean;
    readonly findings: readonly PiiRedactionFinding[];
  };
}

export interface DefaultPiiRedactorOptions {
  readonly id?: string;
  readonly extraPatterns?: ReadonlyArray<{
    readonly category?: PiiRedactionCategory;
    readonly pattern: RegExp;
    readonly replacement: string;
  }>;
}

const STATIC_SECRET_KEY_NAME = /^(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key|bearer[_-]?token|client[_-]?secret)$/iu;
const STATIC_TOKEN_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-|ant-api\d+-|live-|test-)?[A-Za-z0-9_-]{16,}\b/gu,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{20,}\b/gu,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gu,
];
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu;
const SSN_PATTERN = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/gu;
const CARD_CANDIDATE_PATTERN = /\b(?:\d[ -]?){13,19}\b/gu;

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/u.test(digits)) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function isSecretReferenceObject(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const kind = Reflect.get(value, 'kind');
  const secretRef = Reflect.get(value, 'secretRef');
  const secretName = Reflect.get(value, 'secretName');
  return (
    kind === 'archimancy-secret-ref'
    || kind === 'secret-ref'
    || (typeof secretRef === 'string' && secretRef.trim().length > 0)
    || (typeof secretName === 'string' && secretName.trim().length > 0)
  );
}

function isAllowedSecretRefString(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.startsWith('secret://')
    || trimmed.startsWith('$secret:')
    || trimmed.startsWith('env-ref:')
  );
}

function containsStaticTokenLiteral(text: string): boolean {
  for (const pattern of STATIC_TOKEN_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return true;
  }
  return false;
}

/**
 * Refuses static API keys, bearer tokens, or raw credential literals anywhere
 * inside agent configuration, headers, environment maps, or workbench bindings.
 */
export function forbidStaticApiKeys(value: unknown, path = 'config'): void {
  const visited = new Set<object>();
  const inspect = (current: unknown, currentPath: string): void => {
    if (current === null || current === undefined) return;
    if (typeof current === 'string') {
      if (!isAllowedSecretRefString(current) && containsStaticTokenLiteral(current)) {
        throw new AgentControlGuardError(
          'AGENT_CONTROL_STATIC_API_KEY_FORBIDDEN',
          `Static API key or credential literal detected at "${currentPath}". Bind credentials via secret references or managed runtime identity instead.`,
          { path: currentPath },
        );
      }
      return;
    }
    if (typeof current !== 'object') return;
    if (visited.has(current)) return;
    visited.add(current);
    if (isSecretReferenceObject(current)) return;
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        inspect(current[index], `${currentPath}[${index}]`);
      }
      return;
    }
    for (const [key, entry] of Object.entries(current)) {
      const nextPath = `${currentPath}.${key}`;
      if (STATIC_SECRET_KEY_NAME.test(key)) {
        if (typeof entry === 'string' && entry.trim().length > 0 && !isAllowedSecretRefString(entry)) {
          throw new AgentControlGuardError(
            'AGENT_CONTROL_STATIC_API_KEY_FORBIDDEN',
            `Raw credential field "${nextPath}" cannot hold a static string literal. Use a secret reference (e.g. secret://...) or runtime identity.`,
            { path: nextPath, key },
          );
        }
      }
      inspect(entry, nextPath);
    }
  };
  inspect(value, path);
}

export interface ModelUsePolicySubject {
  readonly id?: string;
  readonly modelUseForbidden?: boolean;
  readonly aiOptOut?: boolean;
  readonly dataClassification?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/**
 * Fail-closed guard refusing model execution when any input record, attachment,
 * or nested context carries `modelUseForbidden: true`, `aiOptOut: true`, or
 * `dataClassification: 'model-use-forbidden'`.
 */
export function assertModelUseAllowed(
  subjects: unknown,
  path = 'input',
): void {
  const visited = new Set<object>();
  const scan = (current: unknown, currentPath: string): void => {
    if (!current || typeof current !== 'object') return;
    if (visited.has(current)) return;
    visited.add(current);
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        scan(current[index], `${currentPath}[${index}]`);
      }
      return;
    }
    const modelUseForbidden = Reflect.get(current, 'modelUseForbidden');
    const aiOptOut = Reflect.get(current, 'aiOptOut');
    const dataClassification = Reflect.get(current, 'dataClassification');
    const subjectId = Reflect.get(current, 'id');
    if (
      modelUseForbidden === true
      || aiOptOut === true
      || dataClassification === 'model-use-forbidden'
    ) {
      throw new AgentControlGuardError(
        'AGENT_CONTROL_MODEL_USE_FORBIDDEN',
        `Execution blocked at "${currentPath}" because model use is forbidden on this data subject.`,
        {
          path: currentPath,
          ...(typeof subjectId === 'string' ? { subjectId } : {}),
        },
      );
    }
    for (const [key, value] of Object.entries(current)) {
      scan(value, `${currentPath}.${key}`);
    }
  };
  scan(subjects, path);
}

/**
 * Deterministic PII and secret scrubber covering Luhn-verified payment cards,
 * JWTs, API/bearer tokens, and US SSNs, with optional caller patterns.
 */
export function createDefaultPiiRedactor(options: DefaultPiiRedactorOptions = {}): PiiRedactor {
  const id = options.id ?? 'default-deterministic-pii-redactor';
  const extraPatterns = options.extraPatterns ?? [];

  const redactText = (input: string, path = 'text'): PiiRedactionResult => {
    const counts = new Map<PiiRedactionCategory, number>();
    const bump = (category: PiiRedactionCategory) => {
      counts.set(category, (counts.get(category) ?? 0) + 1);
    };

    let text = input;

    // 1. JWTs before generic token patterns so full 3-segment JWTs redact cleanly.
    text = text.replace(JWT_PATTERN, () => {
      bump('jwt');
      return '[REDACTED:JWT]';
    });

    // 2. API keys & bearer tokens.
    for (const pattern of STATIC_TOKEN_VALUE_PATTERNS) {
      pattern.lastIndex = 0;
      text = text.replace(pattern, () => {
        bump('token');
        return '[REDACTED:TOKEN]';
      });
    }

    // 3. US Social Security Numbers.
    text = text.replace(SSN_PATTERN, () => {
      bump('ssn');
      return '[REDACTED:SSN]';
    });

    // 4. Payment card numbers (Luhn-verified 13-19 digits).
    text = text.replace(CARD_CANDIDATE_PATTERN, (match) => {
      const digits = match.replace(/[^\d]/gu, '');
      if (!passesLuhn(digits)) return match;
      bump('card');
      return '[REDACTED:CARD]';
    });

    // 5. Caller-supplied extra patterns.
    for (const extra of extraPatterns) {
      const flags = extra.pattern.flags.includes('g') ? extra.pattern.flags : `${extra.pattern.flags}g`;
      const cloned = new RegExp(extra.pattern.source, flags);
      const category = extra.category ?? 'custom';
      text = text.replace(cloned, () => {
        bump(category);
        return extra.replacement;
      });
    }

    const findings: PiiRedactionFinding[] = [...counts.entries()].map(([category, count]) => ({
      category,
      path,
      count,
    }));
    return Object.freeze({
      text,
      redacted: findings.length > 0,
      findings: Object.freeze(findings),
    });
  };

  const redactValue = <T>(value: T, path = 'value'): {
    readonly value: T;
    readonly redacted: boolean;
    readonly findings: readonly PiiRedactionFinding[];
  } => {
    const findings: PiiRedactionFinding[] = [];
    const visit = (current: unknown, currentPath: string): unknown => {
      if (typeof current === 'string') {
        const res = redactText(current, currentPath);
        if (res.findings.length > 0) findings.push(...res.findings);
        return res.text;
      }
      if (!current || typeof current !== 'object') return current;
      if (Array.isArray(current)) {
        return current.map((item, idx) => visit(item, `${currentPath}[${idx}]`));
      }
      const next: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(current)) {
        next[key] = visit(entry, `${currentPath}.${key}`);
      }
      return next;
    };
    // typecast: structural traversal preserves the runtime shape of T while redacting string leaves
    const redactedValue = visit(value, path) as T;
    return Object.freeze({
      value: redactedValue,
      redacted: findings.length > 0,
      findings: Object.freeze(findings),
    });
  };

  return Object.freeze({ id, redactText, redactValue });
}
