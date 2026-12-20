import * as PlatformError from 'effect/PlatformError';
import { expect, it } from 'vitest';
import { applicationFailureObservation } from '../src/operation-failure.js';
import { applicationReaggregateFailure, inheritApplicationFirstFailureDiagnostic, registerApplicationFailureDiagnostic, registerApplicationRecoveryCancellation, registerApplicationRecoveryFailureDiagnostic, updateApplicationFailureStartupObservation } from '../src/application-failure-diagnostics.js';

it('keeps the child exception frontier separate from late parent-observed stdout phases', () => {
  const failure = Object.freeze(new Error('NEUTRAL_PRIVATE_FAILURE'));
  registerApplicationFailureDiagnostic(failure, { class: 'Error', phase: 'readiness' });
  const framedStderr = { status: 'observed', kind: 'Error', phase: 'private-validation-pending' };
  updateApplicationFailureStartupObservation(failure, { phase: 'private-validation-completed', framedStderr });
  const first = applicationFailureObservation(failure);
  expect(first).toMatchObject({ startupPhase: 'private-validation-completed',
    startupException: { status: 'observed', kind: 'Error', phase: 'private-validation-pending' } });
  updateApplicationFailureStartupObservation(failure, { phase: 'private-constructor-completed', framedStderr });
  expect(applicationFailureObservation(failure)).toMatchObject({ startupPhase: 'private-constructor-completed',
    startupException: { status: 'observed', kind: 'Error', phase: 'private-validation-pending' } });
  expect(first?.startupPhase).toBe('private-validation-completed');
  expect(applicationFailureObservation({ ...first })).toBeUndefined();
  updateApplicationFailureStartupObservation(failure, { framedStderr: { ...framedStderr, phase: '/private/unknown' } });
  expect(applicationFailureObservation(failure)?.startupException).toEqual({ status: 'observed', kind: 'Error' });
});

it('returns unavailable for unknown, copied, proxy and decoded identities without touching properties', () => {
  let reads=0;
  const error=new Error('PRIVATE');
  registerApplicationFailureDiagnostic(error,{class:'Error',code:'APPLICATION_PROCESS_READINESS_TIMEOUT',phase:'readiness',resourceId:'/private/runtime'});
  for(const key of ['message','stack','cause','errors','primaryFailure'])Object.defineProperty(error,key,{get(){reads++;throw Error('NO_PROPERTY_READ');}});
  const proxy=new Proxy(error,{get(){reads++;throw Error('NO_PROXY_READ');},getPrototypeOf(){reads++;throw Error('NO_PROXY_PROTOTYPE');}});
  const observation=applicationFailureObservation(error);
  expect(observation).toEqual({class:'Error',code:'APPLICATION_PROCESS_READINESS_TIMEOUT',phase:'readiness',startupException:{status:'unavailable'}});
  for(const value of [undefined,null,1,'private',new Error('PRIVATE'),{},proxy,{...observation},JSON.parse(JSON.stringify(observation))])expect(applicationFailureObservation(value)).toBeUndefined();
  const revoked = Proxy.revocable({}, {}); revoked.revoke();
  expect(applicationFailureObservation(revoked.proxy)).toBeUndefined();
  expect(reads).toBe(0);expect(Object.isFrozen(observation)).toBe(true);
});

it('retains only closed code phase check and startup label through source-owned reaggregation', () => {
  const failure=new Error('PRIVATE_MESSAGE');
  registerApplicationFailureDiagnostic(failure,{class:'Error',code:'APPLICATION_PROCESS_READINESS_TIMEOUT',phase:'readiness',reason:'PRIVATE_REASON',resourceId:'/private/resource',pid:123,lastHttpStatus:500});
  updateApplicationFailureStartupObservation(failure,{phase:'private-constructor-pending',framedStderr:{kind:'PostgresError',sqlState:'23505',line:3,column:4},path:'/private',token:'PRIVATE_TOKEN'});
  registerApplicationRecoveryFailureDiagnostic(failure,{phase:'http-readiness',check:'process-readiness',elapsedMs:123,resourceId:'/private/resource'});
  const joined=applicationReaggregateFailure([failure],[new Error('PRIVATE_CLOSE')],'PRIVATE_AGGREGATE');
  expect(applicationFailureObservation(joined)).toEqual({class:'Error',code:'APPLICATION_PROCESS_READINESS_TIMEOUT',phase:'readiness',check:'process-readiness',startupPhase:'private-constructor-pending',startupException:{status:'unavailable'}});
  expect(JSON.stringify(applicationFailureObservation(joined))).not.toMatch(/PRIVATE|resource|pid|sqlState|23505|message|stack|token|line|column/);
  expect(joined).toBeInstanceOf(AggregateError);
});

it('preserves the scalar thrown identity and works even when property summaries cannot be attached', () => {
  const failure=Object.freeze(new SyntaxError('PRIVATE_SYNTAX'));
  registerApplicationFailureDiagnostic(failure,{class:'Error',code:'APPLICATION_PROCESS_STARTUP_FAILED',phase:'startup'});
  expect(applicationReaggregateFailure([failure],[],'PRIVATE')).toBe(failure);
  expect(applicationFailureObservation(failure)).toEqual({class:'SyntaxError',code:'APPLICATION_PROCESS_STARTUP_FAILED',phase:'startup'});
  expect(Object.getOwnPropertyDescriptor(failure,'primaryFailure')).toBeUndefined();
});

it('omits unknown internal metadata and never infers a code from an arbitrary native Error', () => {
  const failure=new Error('APPLICATION_PROCESS_STARTUP_FAILED: PRIVATE');
  Reflect.apply(registerApplicationFailureDiagnostic,undefined,[failure,{class:'Error',code:'PRIVATE_CODE',phase:'PRIVATE_PHASE',recovery:{check:'PRIVATE_CHECK'},startup:{phase:'PRIVATE_STARTUP'}}]);
  expect(applicationFailureObservation(failure)).toEqual({class:'Error'});
  const other=new Error('APPLICATION_PROCESS_STARTUP_FAILED');
  expect(applicationFailureObservation(other)).toBeUndefined();
  expect(applicationFailureObservation(applicationReaggregateFailure([other],[],'PRIVATE'))).toEqual({class:'Error'});
});

it('keeps historical snapshots immutable while a new registered startup snapshot replaces only the exact issued identity', () => {
  const failure=new Error('PRIVATE');
  registerApplicationFailureDiagnostic(failure,{class:'Error',phase:'readiness'});
  const first=applicationFailureObservation(failure);
  updateApplicationFailureStartupObservation(failure,{phase:'listener-bound'});
  const second=applicationFailureObservation(failure);
  expect(first).toEqual({class:'Error',phase:'readiness',startupException:{status:'unavailable'}});
  expect(second).toEqual({class:'Error',phase:'readiness',startupPhase:'listener-bound',startupException:{status:'unavailable'}});
  expect(first).not.toBe(second);
  expect(applicationFailureObservation(JSON.parse(JSON.stringify(second)))).toBeUndefined();
});

it('preserves the first operation frontier across a close failure and owned reaggregation', () => {
  const operation = new SyntaxError('PRIVATE_OPERATION');
  registerApplicationFailureDiagnostic(operation, {
    class: 'Error', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup',
  });
  const close = new Error('PRIVATE_CLOSE');
  inheritApplicationFirstFailureDiagnostic(close, operation);
  expect(applicationFailureObservation(close)).toEqual({
    class: 'Error', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup',
  });
  const retirement = new Error('PRIVATE_RETIREMENT');
  registerApplicationFailureDiagnostic(retirement, {
    class: 'Error', code: 'APPLICATION_PROCESS_RETIREMENT_FAILED', phase: 'retirement',
  });
  const joined = applicationReaggregateFailure([operation], [retirement], 'PRIVATE_WRAPPER');
  expect(applicationFailureObservation(joined)).toEqual({
    class: 'SyntaxError', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup',
  });
  expect(Object.getOwnPropertyDescriptor(joined, 'errors')?.value).toEqual([operation, retirement]);
  expect(applicationFailureObservation(retirement)).toEqual({
    class: 'Error', code: 'APPLICATION_PROCESS_RETIREMENT_FAILED', phase: 'retirement',
  });
});

it('projects every deliberately supported code without private diagnostic fields', () => {
  const codes: readonly NonNullable<import('../src/operation-failure.js').ApplicationFailureObservation['code']>[] = [
    'APPLICATION_PROCESS_READINESS_TIMEOUT', 'APPLICATION_PROCESS_EXITED_BEFORE_READY',
    'APPLICATION_PROCESS_CURRENTNESS_FAILED', 'APPLICATION_PROCESS_PROBE_FAILED',
    'APPLICATION_PROCESS_RETIREMENT_FAILED', 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE',
    'APPLICATION_PROCESS_SHUTDOWN_TIMEOUT', 'JETSTREAM_CONSUMER_REQUEST_FAILED',
    'JETSTREAM_STREAM_REQUEST_FAILED', 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED',
    'LOCAL_FIXED_BACKING_ATTACH_INCOMPLETE', 'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE',
    'LOCAL_FIXED_BACKING_MOUNT_NOT_READY', 'POSTGRES_RETAINED_MIGRATION_PSQL_FAILED',
    'APPLICATION_PROCESS_CONFIGURATION_FAILED', 'APPLICATION_PROCESS_STARTUP_FAILED',
    'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT',
  ];
  for (const code of codes) {
    const error = new Error('PRIVATE');
    registerApplicationFailureDiagnostic(error, { class: 'Error', code, reason: 'PRIVATE_REASON', resourceId: '/private', pid: 123 });
    expect(applicationFailureObservation(error)).toEqual({ class: 'Error', code });
  }
});

it('does not invoke Proxy traps in optional capture metadata', () => {
  let traps = 0;
  const hostile = new Proxy({}, {
    getOwnPropertyDescriptor() { traps += 1; throw new Error('PRIVATE_METADATA_TRAP'); },
    getPrototypeOf() { traps += 1; throw new Error('PRIVATE_METADATA_PROTOTYPE'); },
  });
  const error = new Error('PRIVATE');
  Reflect.apply(registerApplicationFailureDiagnostic, undefined, [error, {
    class: 'Error', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup',
    recovery: hostile, startup: hostile,
  }]);
  expect(applicationFailureObservation(error)).toEqual({
    class: 'Error', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup',
  });
  expect(traps).toBe(0);
});

it.each([
  {kind:'PostgresError',sqlState:'23505'},
  {kind:'Error',runtimeCode:'ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD'},
  {kind:'Error',runtimeCode:'ARCHIMANCY_PROVIDER_RUNTIME_SELECTION'},
  {kind:'Error',runtimeCode:'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED'},
  {kind:'Error',runtimeCode:'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED'},
  {kind:'Error',runtimeCode:'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE'},
])('projects an already registered observed $kind frame through the existing nominal reader and aggregation', frame => {
  const failure=Object.freeze(new Error('PRIVATE_MESSAGE'));
  registerApplicationFailureDiagnostic(failure,{class:'Error',code:'APPLICATION_PROCESS_EXITED_BEFORE_READY',phase:'readiness',pid:123,resourceId:'/private/resource'});
  const before=applicationFailureObservation(failure);
  updateApplicationFailureStartupObservation(failure,{phase:'private-constructor-completed',framedStderr:{...frame,status:'observed',line:3,column:4,message:'PRIVATE_MESSAGE',path:'/private/runtime',provider:'PRIVATE_PROVIDER'}});
  const after=applicationFailureObservation(failure);
  expect(before?.startupException).toEqual({status:'unavailable'});
  expect(after?.startupException).toEqual({status:'observed',...frame});
  expect(Object.isFrozen(after?.startupException)).toBe(true);
  const joined=applicationReaggregateFailure([failure],[new Error('PRIVATE_RETIREMENT')],'PRIVATE_WRAPPER');
  expect(applicationFailureObservation(joined)?.startupException).toEqual(after?.startupException);
  expect(applicationFailureObservation(JSON.parse(JSON.stringify(after)))).toBeUndefined();
  expect(JSON.stringify(after)).not.toMatch(/PRIVATE_MESSAGE|PRIVATE_PROVIDER"|PRIVATE_RETIREMENT|PRIVATE_WRAPPER|resource|pid|line|column|message|stack|provider|path/);
});

it.each(['not-observed','unavailable','unknown-kind'])('keeps %s child-frame availability explicit without inferring details', status => {
  const failure=new Error('PRIVATE');
  registerApplicationFailureDiagnostic(failure,{class:'Error',phase:'readiness'});
  updateApplicationFailureStartupObservation(failure,{framedStderr:{status:status==='unknown-kind'?'observed':status,kind:status==='unknown-kind'?'PRIVATE_KIND':'PostgresError',sqlState:'23505',runtimeCode:'ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD'}});
  expect(applicationFailureObservation(failure)?.startupException).toEqual({status:status==='not-observed'?'not-observed':'unavailable'});
});

it('omits unknown child metadata and does not call optional getters or Proxy traps', () => {
  let reads=0;
  const failure=new Error('PRIVATE');
  registerApplicationFailureDiagnostic(failure,{class:'Error',phase:'readiness'});
  const hostile=new Proxy({}, {getOwnPropertyDescriptor(){reads++;throw Error('PRIVATE_TRAP');},getPrototypeOf(){reads++;throw Error('PRIVATE_PROTOTYPE');}});
  updateApplicationFailureStartupObservation(failure,{framedStderr:hostile});
  const before=applicationFailureObservation(failure);
  updateApplicationFailureStartupObservation(failure,hostile);
  expect(applicationFailureObservation(failure)).toBe(before);
  updateApplicationFailureStartupObservation(failure,{framedStderr:{status:'observed',get kind(){reads++;throw Error('PRIVATE_GETTER');}}});
  expect(applicationFailureObservation(failure)?.startupException).toEqual({status:'unavailable'});
  updateApplicationFailureStartupObservation(failure,{framedStderr:{status:'observed',kind:'Error',runtimeCode:'PRIVATE_RUNTIME_CODE',sqlState:'00000',line:3,column:4}});
  expect(applicationFailureObservation(failure)?.startupException).toEqual({status:'observed',kind:'Error'});
  expect(reads).toBe(0);
});

it.each(['private-validation-pending','private-validation-completed'])('retains the fixed %s phase on the same issued failure', phase => {
  const failure = Object.freeze(new Error('NEUTRAL_PRIVATE'));
  registerApplicationFailureDiagnostic(failure,{class:'Error',phase:'readiness'});
  updateApplicationFailureStartupObservation(failure,{phase,framedStderr:{status:'observed',kind:'Error'}});
  expect(applicationFailureObservation(failure)?.startupPhase).toBe(phase);
  expect(applicationReaggregateFailure([failure],[],'NEUTRAL_WRAPPER')).toBe(failure);
});

it('captures only matched closed source-issued managed-port observations and preserves original failure identity', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { applicationFreshManagedPortFailure } = await import('../src/operation-failure.js');
  for (const [provider, role] of [['hatchet', 'database'], ['hatchet', 'api'], ['hatchet', 'grpc'], ['jetstream', 'client'], ['s3', 's3']] as const) {
    const cause = Reflect.apply(applicationFreshManagedPortFailure, undefined, [{ check: 'docker-publish-filter', provider, role, port: 25441 }]);
    const observation = applicationFailureObservation(cause);
    expect(observation?.freshPort).toEqual({ check: 'docker-publish-filter', provider, role, port: 25441 });
    expect(applicationReaggregateFailure([cause], [], 'PRIVATE')).toBe(cause);
    expect(applicationFailureObservation(JSON.parse(JSON.stringify(observation)))).toBeUndefined();
  }
  for (const value of [{ check: 'docker-publish-filter', provider: 'hatchet', role: 'PRIVATE', port: 25441 },
    { check: 'docker-publish-filter', provider: 'hatchet', role: 'api', port: '25441' },
    { check: 'docker-publish-filter', provider: 'hatchet', role: 'api', port: 0 },
    { check: 'docker-publish-filter', provider: 's3', role: 'api', port: 25441 }]) {
    expect(() => Reflect.apply(applicationFreshManagedPortFailure, undefined, [value])).toThrow('LOCAL_NATIVE_FRESH_PORT_DIAGNOSTIC_INVALID');
  }
});

// A recovery attempt cancelled by close or its deadline aborts every in-flight
// step with one reason. The first process configuration step to observe it
// used to stamp it as a lost claim; the attempt's own cancellation wins now.
it('reports a cancelled recovery as cancelled, not as a claim-currentness configuration failure', () => {
  const stampAsProcessStep = (reason: unknown) => {
    registerApplicationFailureDiagnostic(reason, { class: 'Error', code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED', phase: 'configuration', reason: 'claim-currentness', resourceId: 'neutral.host' });
    registerApplicationRecoveryFailureDiagnostic(reason, { phase: 'recovery-apply', check: 'stack-recovery-apply', elapsedMs: 3 });
  };
  const uncancelled = new Error('NEUTRAL_LEASE_LOST');
  stampAsProcessStep(uncancelled);
  expect(applicationFailureObservation(uncancelled)).toMatchObject({ code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED', check: 'claim-currentness' });
  const cancelled = new Error('NEUTRAL_RECOVERY_CANCELLED_ON_CLOSE');
  registerApplicationRecoveryCancellation(cancelled);
  stampAsProcessStep(cancelled);
  expect(applicationFailureObservation(cancelled)).toEqual({ class: 'Error', code: 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED', phase: 'recovery', check: 'recovery-cancelled' });
});

it('keeps the source-registered failure of a wide cancelled start as the aggregate primary, wherever it sits', () => {
  const cancelled = Array.from({ length: 40 }, () => new Error('NEUTRAL_CANCELLED'));
  const failure = new Error('PRIVATE');
  registerApplicationFailureDiagnostic(failure, { class: 'Error', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup', resourceId: 'neutral' });
  const joined = applicationReaggregateFailure([...cancelled.slice(0, 20), failure, ...cancelled.slice(20)], [], 'PRIVATE_AGGREGATE');
  expect(applicationFailureObservation(joined)).toEqual({ class: 'Error', code: 'APPLICATION_PROCESS_STARTUP_FAILED', phase: 'startup' });
  expect(joined).toMatchObject({ primaryFailure: { code: 'APPLICATION_PROCESS_STARTUP_FAILED' } });
  // With no registered failure the first failure is still reported by class only.
  expect(applicationFailureObservation(applicationReaggregateFailure(cancelled, [], 'PRIVATE'))).toEqual({ class: 'Error' });
});

it('retains the closed platform tokens of an unregistered PlatformError in an aggregate, never its message, path or description', () => {
  const platform = PlatformError.systemError({ _tag: 'Busy', module: 'ChildProcess', method: 'spawn', syscall: 'spawn', pathOrDescriptor: '/private/neutral/path',
    description: 'PRIVATE_DESCRIPTION', cause: Object.assign(new Error('PRIVATE_NATIVE'), { code: 'EAGAIN' }) });
  const joined = applicationReaggregateFailure([platform], [new Error('LOCAL_APPLICATION_STOP_ALCHEMY_CUSTODY_MISSING')], 'PRIVATE_AGGREGATE');
  const observed = applicationFailureObservation(joined);
  expect(observed).toEqual({ class: 'Error', platform: { kind: 'SystemError', reason: 'Busy', module: 'ChildProcess', method: 'spawn', syscall: 'spawn', errno: 'EAGAIN' } });
  expect(JSON.stringify(observed)).not.toMatch(/PRIVATE|neutral|path/);
  // A plain error beside it does not hide it, and an aggregate without one is unchanged.
  expect(applicationFailureObservation(applicationReaggregateFailure([new Error('a'), platform], [], 'PRIVATE'))).toMatchObject({ platform: { reason: 'Busy' } });
});
