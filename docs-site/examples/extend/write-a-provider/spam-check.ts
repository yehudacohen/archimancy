// A capability, SpamCheck, and two providers for it: a keyword list for development and tests, and an HTTP
// scoring service for production. The program depends on the capability; each profile picks a provider.
import {
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  secret,
} from '@archimancy/archimancy';

export interface InboundMessage {
  readonly subject: string;
  readonly body: string;
}

export interface SpamVerdict {
  readonly spam: boolean;
  /** From 0 (certainly not spam) to 1 (certainly spam). */
  readonly score: number;
}

// 1. The contract every implementation meets.
export interface SpamCheck {
  score(message: InboundMessage): Promise<SpamVerdict>;
}

export const isSpamCheck = (value: unknown): value is SpamCheck =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'score') === 'function';

// 2. The capability token: a stable name, a version, and the guarantees a provider promises.
export const SpamCheck = defineApplicationProvider<SpamCheck>({
  interface: 'SpamCheck',
  version: 'v1',
  description: 'Score an inbound message for spam.',
  requirements: ['a message is scored from its subject and body only'],
  guarantees: ['the same message scores the same within one provider configuration'],
  accepts: isSpamCheck,
});

// 3a. The keyword implementation as a plain function, so a unit test can cover it without a workload.
export function createKeywordSpamCheck(options: { readonly blockedWords: readonly string[]; readonly threshold: number }): SpamCheck {
  return {
    async score({ subject, body }) {
      const text = `${subject} ${body}`.toLowerCase();
      const hits = options.blockedWords.filter(word => text.includes(word.toLowerCase())).length;
      const score = Math.min(1, hits / options.threshold);
      return { spam: score >= 1, score };
    },
  };
}

// 3b. Its provider constructor: what a profile binds. The keyword list is configuration, not a secret.
export function keywordSpamCheck(options: { readonly blockedWords: readonly string[]; readonly threshold: number }) {
  const parameters = { blockedWords: [...options.blockedWords], threshold: options.threshold };
  return defineApplicationCapabilityImplementation(SpamCheck, {
    provider: { package: 'support-inbox', export: 'keywordSpamCheck', version: '1.0.0' },
    configuration: parameters,
    runtimeAdapter: 'support-inbox/spam-check/keywords',
    readiness: 'support-inbox.spam-check.keywords.ready.v1',
    migration: 'support-inbox.spam-check.keywords.migration.v1',
    lifecycle: 'application',
    maturity: 'experimental',
    value: defineApplicationProviderRuntime(SpamCheck, {
      implementation: 'keywords',
      parameters,
      validate: isSpamCheck,
      construct: ({ parameters: selected }) => createKeywordSpamCheck(selected),
    }),
  });
}

// 4. The HTTP implementation: a scoring service you do not run, reached with an API key from a Secret.
export function httpSpamCheck(options: { readonly endpoint: string; readonly secretName: string; readonly key: string }) {
  const parameters = { endpoint: options.endpoint };
  return defineApplicationCapabilityImplementation(SpamCheck, {
    provider: { package: 'support-inbox', export: 'httpSpamCheck', version: '1.0.0' },
    configuration: parameters,
    runtimeAdapter: 'support-inbox/spam-check/http',
    readiness: 'support-inbox.spam-check.http.ready.v1',
    migration: 'support-inbox.spam-check.http.migration.v1',
    lifecycle: 'external',
    maturity: 'external',
    value: defineApplicationProviderRuntime(SpamCheck, {
      implementation: 'http',
      parameters,
      credentials: {
        apiKey: {
          secret: { apiVersion: 'v1', kind: 'Secret', name: options.secretName },
          key: options.key,
          // Local reads the value from this variable; Kubernetes stores it as the Secret key.
          source: secret.env('SPAM_CHECK_API_KEY'),
        },
      },
      validate: isSpamCheck,
      construct: ({ credentials, parameters: selected }) => ({
        async score(message) {
          const response = await fetch(selected.endpoint, {
            method: 'POST',
            headers: { authorization: `Bearer ${credentials.apiKey}`, 'content-type': 'application/json' },
            body: JSON.stringify(message),
            signal: AbortSignal.timeout(5_000),
          });
          if (!response.ok) throw new Error(`Spam check answered ${response.status}.`);
          const { score } = (await response.json()) as { readonly score: number };
          return { spam: score >= 0.9, score };
        },
      }),
    }),
  });
}
