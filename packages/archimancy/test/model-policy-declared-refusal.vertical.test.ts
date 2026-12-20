import { ApplicationRequestError } from '@archimancy/core';
import { expect, it } from 'vitest';
import { runApplicationModelBeforeCommit } from '../src/application-model-policy.js';

it('keeps a policy\'s declared client error in its durable rejection, and only the message otherwise', async () => {
  const declared = await runApplicationModelBeforeCommit(() => {
    throw new ApplicationRequestError(422, 'sample.refused', 'sample.refused: internal detail', { notice: 'The sample was refused.' });
  }).catch(error => error);
  expect(declared.rejection).toEqual({ name: 'policyRejected', payload: {
    message: 'sample.refused: internal detail', status: 422, code: 'sample.refused', notice: 'The sample was refused.',
  } });
  const plain = await runApplicationModelBeforeCommit(() => { throw new Error('internal detail'); }).catch(error => error);
  expect(plain.rejection).toEqual({ name: 'policyRejected', payload: { message: 'internal detail' } });
});
