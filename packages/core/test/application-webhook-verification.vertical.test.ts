import {
  type ApplicationWebhookRefusalReason,
  ApplicationWebhookRefusalError,
  applicationWebhookRefusal,
  applicationWebhookVerificationQuery,
  applicationWebhookVerificationResponse,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';

describe('webhook ownership verification', () => {
  it('sends each answer shape with status 200, no-store and nosniff', () => {
    expect(applicationWebhookVerificationResponse({ json: { challengeResponse: 'abc' } })).toEqual({
      status: 200,
      headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-type': 'application/json' },
      body: '{"challengeResponse":"abc"}',
    });
    expect(applicationWebhookVerificationResponse({ text: 'echo' })).toMatchObject({
      headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'echo',
    });
    expect(applicationWebhookVerificationResponse({ acknowledged: true })).toEqual({
      status: 200, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: '',
    });
  });

  it('refuses an answer outside the declared shapes or over the size limit', () => {
    for (const answer of [undefined, null, 'text', { text: 1 }, { json: [] }, { acknowledged: false },
      { text: 'a', json: {} }, { text: 'x'.repeat(4097) }]) {
      expect(() => applicationWebhookVerificationResponse(answer)).toThrow('invalid answer');
    }
  });

  it('maps every coded refusal to its framework status and public error', () => {
    const reasons: readonly ApplicationWebhookRefusalReason[] = ['authentication-failed', 'event-unsupported', 'payload-invalid',
      'verification-invalid', 'not-configured', 'upstream-unavailable'];
    expect(reasons.map(reason => applicationWebhookRefusal(new ApplicationWebhookRefusalError(reason, 'never sent'))))
      .toEqual([
        { status: 401, error: 'webhook_authentication_failed' },
        { status: 202, error: 'webhook_event_unsupported' },
        { status: 400, error: 'webhook_payload_invalid' },
        { status: 400, error: 'webhook_verification_invalid' },
        { status: 503, error: 'webhook_not_configured' },
        { status: 503, error: 'webhook_upstream_unavailable' },
      ]);
    // Existing provider adapters throw plain coded errors; the same table applies.
    expect(applicationWebhookRefusal(Object.assign(new Error('x'), { code: 'ARCHIMANCY_WEBHOOK_AUTHENTICATION_FAILED' })))
      .toEqual({ status: 401, error: 'webhook_authentication_failed' });
    expect(applicationWebhookRefusal(new Error('plain'))).toBeUndefined();
    expect(applicationWebhookRefusal(undefined)).toBeUndefined();
  });

  it('reads the first value of each bounded query parameter', () => {
    expect(applicationWebhookVerificationQuery(new URLSearchParams('challenge_code=a%2Bb&challenge_code=second&x=1')))
      .toEqual({ challenge_code: 'a+b', x: '1' });
    const many = new URLSearchParams(Array.from({ length: 33 }, (_, index) => [`p${index}`, 'v']));
    expect(() => applicationWebhookVerificationQuery(many)).toThrow(ApplicationWebhookRefusalError);
  });
});
