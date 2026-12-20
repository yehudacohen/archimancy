import { expect, it } from 'vitest';
import {
  recordLocalCapturedValidation,
  takeLocalCapturedApplicationHostModules,
  withLocalCapturedValidationScope,
} from '../src/application-host/local-captured-validation-scope.js';

const source = '/neutral/host.mjs';
const entry = (workload: string) => ({ workload, source, digest: 'sha256:' + 'a'.repeat(64) });
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

it('hands off metadata once within its owning compilation and retains nothing outside it', async () => {
  await withLocalCapturedValidationScope(async () => {
    recordLocalCapturedValidation(source, [entry('first')]);
    expect(takeLocalCapturedApplicationHostModules(source)).toEqual([entry('first')]);
    expect(() => takeLocalCapturedApplicationHostModules(source)).toThrow('VALIDATION_RECEIPT_MISSING');
    recordLocalCapturedValidation(source, [entry('unconsumed')]);
  });
  expect(() => takeLocalCapturedApplicationHostModules(source)).toThrow('VALIDATION_RECEIPT_MISSING');
  recordLocalCapturedValidation(source, [entry('unowned')]);
  await withLocalCapturedValidationScope(async () => {
    expect(() => takeLocalCapturedApplicationHostModules(source)).toThrow('VALIDATION_RECEIPT_MISSING');
  });
});

it('isolates simultaneous same-path compilations and nested scopes', async () => {
  const firstRecorded = gate(), secondRecorded = gate();
  await Promise.all([
    withLocalCapturedValidationScope(async () => {
      recordLocalCapturedValidation(source, [entry('first')]); firstRecorded.release();
      await secondRecorded.promise;
      await withLocalCapturedValidationScope(async () => {
        expect(() => takeLocalCapturedApplicationHostModules(source)).toThrow('VALIDATION_RECEIPT_MISSING');
        recordLocalCapturedValidation(source, [entry('nested')]);
        expect(takeLocalCapturedApplicationHostModules(source)).toEqual([entry('nested')]);
      });
      expect(takeLocalCapturedApplicationHostModules(source)).toEqual([entry('first')]);
    }),
    withLocalCapturedValidationScope(async () => {
      await firstRecorded.promise; recordLocalCapturedValidation(source, [entry('second')]); secondRecorded.release();
      expect(takeLocalCapturedApplicationHostModules(source)).toEqual([entry('second')]);
    }),
  ]);
});

it.each([false, true])('closes descendant async contexts after failure=%s without changing the primary error', async fail => {
  const resume = gate(), primary = new Error('neutral primary failure');
  let descendant: Promise<void> = Promise.resolve();
  const compile = withLocalCapturedValidationScope(async () => {
    recordLocalCapturedValidation(source, [entry('unconsumed')]);
    descendant = (async () => {
      await resume.promise;
      expect(() => takeLocalCapturedApplicationHostModules(source)).toThrow('VALIDATION_RECEIPT_MISSING');
      recordLocalCapturedValidation(source, [entry('too-late')]);
      expect(() => takeLocalCapturedApplicationHostModules(source)).toThrow('VALIDATION_RECEIPT_MISSING');
    })();
    if (fail) throw primary;
  });
  if (fail) await expect(compile).rejects.toBe(primary); else await compile;
  resume.release(); await descendant;
});
