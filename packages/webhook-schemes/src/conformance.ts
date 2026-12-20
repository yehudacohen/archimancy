// Conformance suite for WebhookScheme implementations.
import assert from 'node:assert/strict';
import { type ApplicationWebhookRefusalReason, type ApplicationWebhookVerificationAnswer, applicationWebhookRefusal } from '@archimancy/core';
import type { WebhookSchemeRequest, WebhookSchemeRuntimeV1 } from './contract.js';

export interface WebhookSchemeConformanceHarness {
  readonly describe: (name: string, body: () => void) => void;
  readonly it: (name: string, body: () => Promise<void>) => void;
}

export interface WebhookSchemeConformanceCase {
  readonly name: string;
  /** A fresh scheme constructed with test secrets. */
  readonly create: () => WebhookSchemeRuntimeV1 | Promise<WebhookSchemeRuntimeV1>;
  /** A correctly signed delivery and its provider delivery id. */
  readonly delivery: { readonly request: Pick<WebhookSchemeRequest, 'headers' | 'body'>; readonly id: string };
  /** The same delivery with its signed content changed. */
  readonly tampered: Pick<WebhookSchemeRequest, 'headers' | 'body'>;
  /** The same delivery without its signature; defaults to the body with no headers. */
  readonly unsigned?: Pick<WebhookSchemeRequest, 'headers' | 'body'>;
  /** Secret values that must never appear in a refusal. */
  readonly secrets: readonly string[];
  /** An ownership-verification request the scheme answers, and its answer. */
  readonly verification?: { readonly request: WebhookSchemeRequest; readonly answer: ApplicationWebhookVerificationAnswer };
}

/** Every WebhookScheme implementation passes this suite with its own fixtures. */
export function webhookSchemeConformance(harness: WebhookSchemeConformanceHarness, scheme: WebhookSchemeConformanceCase): void {
  const { describe, it } = harness;
  const refuses = async (work: Promise<unknown>, reason: ApplicationWebhookRefusalReason) => {
    await assert.rejects(work, (error: unknown) => {
      assert.ok(error && typeof error === 'object', 'expected a coded refusal');
      assert.equal(Reflect.get(error, 'reason'), reason);
      assert.ok(applicationWebhookRefusal(error), 'the framework maps the refusal to a public status');
      const text = `${String(Reflect.get(error, 'message'))} ${JSON.stringify(error)}`;
      for (const secret of scheme.secrets) assert.ok(!text.includes(secret), 'a refusal must not contain a secret');
      return true;
    });
  };
  describe(`webhook scheme conformance: ${scheme.name}`, () => {
    it('authenticates a signed delivery and returns its delivery id', async () => {
      const delivery = await (await scheme.create()).authenticate(scheme.delivery.request);
      assert.equal(delivery.id, scheme.delivery.id);
      assert.ok(delivery.payload !== undefined);
    });
    it('refuses changed content and a missing signature, naming no secret', async () => {
      const runtime = await scheme.create();
      await refuses(runtime.authenticate(scheme.tampered), 'authentication-failed');
      await refuses(runtime.authenticate(scheme.unsigned ?? { headers: {}, body: scheme.delivery.request.body }), 'authentication-failed');
    });
    it('treats an ordinary delivery as no verification request', async () => {
      const runtime = await scheme.create();
      assert.equal(await runtime.verify({ method: 'POST', query: {}, ...scheme.delivery.request }), undefined);
    });
    if (scheme.verification) {
      const verification = scheme.verification;
      it('answers its ownership verification', async () => {
        assert.deepEqual(await (await scheme.create()).verify(verification.request), verification.answer);
      });
    }
  });
}
