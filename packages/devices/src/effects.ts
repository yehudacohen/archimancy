import { createHash, randomUUID } from 'node:crypto';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import {
  appendEffectReceipt,
  type CapabilityEffectMethod,
  defineCapabilityMethod,
  type EffectContractIdentity,
  type EffectEvidence,
  type EffectInvocationIdentity,
  type EffectReceipt,
  EffectReceiptSchemaVersion,
  type JsonObject,
  type RuntimeSchema,
} from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { type } from 'arktype';

/**
 * Device acts are managed effects (design 2.1, 5.1.1). Each method has an
 * effect contract and every call keeps the framework's append-only receipt
 * chain (`appendEffectReceipt`) under its logical id:
 *
 * - the same logical id never acts twice; a call after success answers with
 *   the recorded result;
 * - a failure that provably sent nothing (no connection, paper out before any
 *   byte) is observed `absent`, and the next call with that id retries;
 * - a failure after bytes left, or a crash mid-act, is `unknown`: it is never
 *   retried silently. A drawer kick is therefore at most once, and a receipt
 *   whose print is unknown is reprinted under a new id;
 * - calls on one physical device run one at a time (UnifiedPOS claim
 *   semantics), keyed by the transport's identity.
 */
export const deviceEffectApplication = 'archimancy-devices';

export interface DeviceAttemptJournal {
  /** Bytes the device side accepted during an attempt; 0 proves nothing was sent. */
  readonly written: number;
}

export type DeviceEffectMethod<TInput extends object, TResult extends JsonObject> = CapabilityEffectMethod<TInput, TResult, DeviceAttemptJournal>;

function deviceEffect<TInput extends object, TResult extends JsonObject>(capability: string, method: string, schemas: { readonly input: RuntimeSchema<TInput>; readonly result: RuntimeSchema<TResult> }): DeviceEffectMethod<TInput, TResult> {
  return defineCapabilityMethod<TInput, TResult, DeviceAttemptJournal>({
    effect: {
      apiVersion: 'archimancy.effectContract/v1alpha1',
      identity: { application: deviceEffectApplication, capability, method, revision: 'v1' },
      input: schemas.input,
      result: schemas.result,
      // A physical act: no device fence, no provider idempotency. The framework receipt chain is the record.
      guarantees: ['unfencedExternal', 'receipted'],
      authority: { operationId: `archimancy://devices/operations/${capability}.${method}`, reauthorizeOnRetry: false },
      idempotency: { mode: 'none' },
      fencing: { mode: 'none' },
      receipt: { authority: 'framework', observation: 'byLogicalIdentity' },
      cancellation: { mode: 'unsupported' },
      retry: { mode: 'afterProvenAbsent', maximumAttempts: 5 },
    },
    // The runner performs the act itself; invoke only states the contract's result shape.
    async invoke() {
      throw new Error('Device effects run through the device effect runner.');
    },
    // Absence is proven only by the attempt's own journal: no byte reached the device.
    async observe(_identity, _receipt, journal) {
      const evidence: EffectEvidence = { source: 'device-transport', observedAt: new Date().toISOString(), details: { written: journal.written } };
      return journal.written === 0 ? { status: 'absent', evidence } : { status: 'unknown', evidence };
    },
  });
}

const deviceInput = normalizeSchema(type({ device: 'string' }), 'DeviceEffectInput');

export const deviceEffects = Object.freeze({
  print: deviceEffect('ReceiptPrinter', 'print', { input: deviceInput, result: normalizeSchema(type({ bytes: 'number' }), 'ReceiptPrinterPrintResult') }),
  openDrawer: deviceEffect('CashDrawer', 'open', { input: deviceInput, result: normalizeSchema(type({ pulses: 'number' }), 'CashDrawerOpenResult') }),
});

/** Append-only receipt chains, one per (effect, scope, logical id). */
export interface DeviceEffectReceiptStore {
  read(key: DeviceEffectKey): Promise<readonly EffectReceipt[]>;
  /** Appends at position `history.length`; refuses if another append got there first. */
  append(key: DeviceEffectKey, position: number, receipt: EffectReceipt): Promise<void>;
}

export interface DeviceEffectKey {
  readonly effect: EffectContractIdentity;
  readonly scope: string;
  readonly logicalId: string;
}

const keyOf = (key: DeviceEffectKey) => `${key.effect.capability}.${key.effect.method}@${key.effect.revision}\0${key.scope}\0${key.logicalId}`;

export function createMemoryDeviceEffectReceiptStore(): DeviceEffectReceiptStore & { readonly chains: ReadonlyMap<string, readonly EffectReceipt[]> } {
  const chains = new Map<string, EffectReceipt[]>();
  return {
    chains,
    async read(key) { return [...(chains.get(keyOf(key)) ?? [])]; },
    async append(key, position, receipt) {
      const chain = chains.get(keyOf(key)) ?? [];
      if (chain.length !== position) throw new Error('A device effect receipt was appended concurrently.');
      chains.set(keyOf(key), [...chain, receipt]);
    },
  };
}

export const deviceEffectReceiptTable = 'archimancy_device_effect_receipts';

export const deviceEffectReceiptPostgresSchemaStatements: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${deviceEffectReceiptTable} (
    effect text NOT NULL,
    scope text NOT NULL,
    logical_id text NOT NULL,
    position integer NOT NULL,
    status text NOT NULL,
    receipt jsonb NOT NULL,
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (effect, scope, logical_id, position)
  )`,
]);

/** Receipts in the satellite's own store, so they commit, snapshot and replay with its rows (3.3). */
export function createPostgresDeviceEffectReceiptStore(options: { readonly sql: ApplicationPostgresSql }): DeviceEffectReceiptStore {
  const effectOf = (key: DeviceEffectKey) => `${key.effect.application}/${key.effect.capability}.${key.effect.method}@${key.effect.revision}`;
  return {
    async read(key) {
      const rows = await options.sql.unsafe(
        `SELECT receipt FROM ${deviceEffectReceiptTable} WHERE effect = $1 AND scope = $2 AND logical_id = $3 ORDER BY position`,
        [effectOf(key), key.scope, key.logicalId],
      );
      return rows.map(row => receiptOf(row.receipt));
    },
    async append(key, position, receipt) {
      await options.sql.unsafe(
        `INSERT INTO ${deviceEffectReceiptTable} (effect, scope, logical_id, position, status, receipt, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [effectOf(key), key.scope, key.logicalId, position, receipt.status, JSON.stringify(receipt), receipt.recordedAt],
      );
    },
  };
}

function receiptOf(value: unknown): EffectReceipt {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (typeof parsed !== 'object' || parsed === null || Reflect.get(parsed, 'apiVersion') !== EffectReceiptSchemaVersion) throw new Error('Not a device effect receipt.');
  // The row was written from a validated receipt; appendEffectReceipt re-validates the chain on every append.
  if (!isEffectReceipt(parsed)) throw new Error('Not a device effect receipt.');
  return parsed;
}

function isEffectReceipt(value: object): value is EffectReceipt {
  return typeof Reflect.get(value, 'status') === 'string';
}

export type DeviceEffectErrorCode = 'DEVICE_EFFECT_OUTCOME_UNKNOWN' | 'DEVICE_EFFECT_NOT_SENT' | 'DEVICE_EFFECT_FAILED' | 'DEVICE_EFFECT_ID_REUSED';

export class DeviceEffectError extends Error {
  constructor(readonly code: DeviceEffectErrorCode, message: string, readonly retryable: boolean) {
    super(`${code}: ${message}`);
    this.name = 'DeviceEffectError';
  }
}

/**
 * Runs device acts under their effect contracts, one at a time per physical
 * device. `scope` is the install; `principal` the local principal when one
 * caused the act.
 */
export function createDeviceEffectRunner(options: { readonly scope: string; readonly receipts: DeviceEffectReceiptStore; readonly now?: () => Date }) {
  const now = options.now ?? (() => new Date());
  const lanes = new Map<string, Promise<unknown>>();

  const serialized = <T>(device: string, work: () => Promise<T>): Promise<T> => {
    const previous = lanes.get(device) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.then(() => undefined, () => undefined);
    lanes.set(device, settled);
    void settled.then(() => {
      if (lanes.get(device) === settled) lanes.delete(device);
    });
    return next;
  };

  return Object.freeze({
    /**
     * Acts once per logical id. `act` performs the physical effect and sets
     * `journal.written` before the act's first byte leaves, so a failure
     * before that point (no connection, a refusing status) is provably absent.
     */
    run<TResult extends JsonObject>(input: {
      readonly method: DeviceEffectMethod<{ readonly device: string }, TResult>;
      /** The physical device's identity, for serialization. */
      readonly lane: string;
      readonly device: string;
      readonly logicalId: string;
      /** What the act sends (the encoded bytes, or a canonical string); a succeeded id is replayed only for the same device and fingerprint. */
      readonly fingerprint: string | Uint8Array;
      readonly causalExecutionId?: string;
      readonly principalId?: string;
      readonly act: (journal: { written: number }) => Promise<TResult>;
    }): Promise<{ readonly result: TResult; readonly replayed: boolean }> {
      return serialized(input.lane, async () => {
        const contract = input.method.effect;
        const key: DeviceEffectKey = { effect: contract.identity, scope: options.scope, logicalId: input.logicalId };
        let history = await options.receipts.read(key);
        const append = async (receipt: EffectReceipt) => {
          const next = appendEffectReceipt(history, receipt, { contract });
          await options.receipts.append(key, history.length, receipt);
          history = next;
        };
        const base = (identity: EffectInvocationIdentity) => ({ apiVersion: EffectReceiptSchemaVersion, receiptId: randomUUID(), identity, recordedAt: now().toISOString() });
        const last = history.at(-1);
        const first = history[0];

        const inputDigest = createHash('sha256').update(input.device).update('\0').update(input.fingerprint).digest('hex');
        if (last?.status === 'succeeded') {
          const recorded = last.evidence?.details?.inputDigest;
          if (recorded !== undefined && recorded !== inputDigest) {
            throw new DeviceEffectError('DEVICE_EFFECT_ID_REUSED', `${contract.identity.capability}.${contract.identity.method} ${input.logicalId} already succeeded with different input; use a new id.`, false);
          }
          const replayed = contract.result.validate(last.result);
          if (!replayed.ok) throw new Error(`The recorded result of ${input.logicalId} no longer matches its effect contract: ${replayed.error.message}`);
          return { result: replayed.value, replayed: true };
        }
        if (last && last.status === 'admitted') {
          // Admitted with no outcome: the process ended mid-act. Whether the device acted is unknown.
          await append({ ...base(last.identity), status: 'unknown', predecessorReceiptId: last.receiptId,
            lastEvidence: { source: 'device-effect-runner', observedAt: now().toISOString(), details: { reason: 'no outcome recorded before the runtime stopped' } } });
        }
        const current = history.at(-1);
        if (current && current.status !== 'absent') {
          throw new DeviceEffectError('DEVICE_EFFECT_OUTCOME_UNKNOWN', `${contract.identity.capability}.${contract.identity.method} ${input.logicalId} ended ${current.status}; act again under a new id.`, false);
        }

        const identity: EffectInvocationIdentity = first
          ? { ...first.identity, attemptId: randomUUID() }
          : {
              effect: contract.identity, scope: options.scope, logicalId: input.logicalId, attemptId: randomUUID(),
              causalExecutionId: input.causalExecutionId ?? input.logicalId,
              ...(input.principalId ? { causalPrincipalId: input.principalId } : {}),
            };
        await append({ ...base(identity), status: 'admitted', admittedAt: now().toISOString(), ...(current ? { predecessorReceiptId: current.receiptId } : {}) });
        const journal = { written: 0 };
        let result: TResult;
        try {
          result = await input.act(journal);
        } catch (error) {
          // The act sets `written` before its first byte leaves; 0 proves the device received nothing.
          const written = journal.written;
          const reason = error instanceof Error ? error.message : String(error);
          const admitted = history.at(-1);
          if (!admitted) throw error;
          await append({ ...base(identity), status: 'unknown', predecessorReceiptId: admitted.receiptId,
            lastEvidence: { source: 'device-transport', observedAt: now().toISOString(), details: { written, reason } } });
          const observation = await input.method.observe?.(identity, undefined, { written });
          const unknown = history.at(-1);
          if (observation?.status === 'absent' && unknown) {
            await append({ ...base(identity), status: 'absent', predecessorReceiptId: unknown.receiptId, observedAt: observation.evidence.observedAt, evidence: observation.evidence, safeToRetry: true });
            throw new DeviceEffectError('DEVICE_EFFECT_NOT_SENT', `Nothing reached ${input.device}: ${reason}`, true);
          }
          throw new DeviceEffectError('DEVICE_EFFECT_OUTCOME_UNKNOWN', `${input.device} may have acted: ${reason}`, false);
        }
        const admitted = history.at(-1);
        if (admitted) await append({ ...base(identity), status: 'succeeded', predecessorReceiptId: admitted.receiptId, result,
          evidence: { source: 'device-effect-runner', observedAt: now().toISOString(), details: { inputDigest } } });
        return { result, replayed: false };
      });
    },
    /** The receipt chain for one logical id (operators and tests). */
    receipts(method: DeviceEffectMethod<{ readonly device: string }, JsonObject>, logicalId: string) {
      return options.receipts.read({ effect: method.effect.identity, scope: options.scope, logicalId });
    },
  });
}

export type DeviceEffectRunner = ReturnType<typeof createDeviceEffectRunner>;
