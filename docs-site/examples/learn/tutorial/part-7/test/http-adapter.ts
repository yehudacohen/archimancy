// Connects journeys to the running application over its public HTTP routes. On the Local runtime every request
// is signed in as the developer that src/environments.ts chooses, so the adapter creates no accounts.
import {
  defineJourneyAdapter,
  JourneyExecutionError,
  journeyIdentityPublicHttpTransportRequirement,
  journeyIdentityPublicHttpTransportVersion,
  type JourneyIdentityFixtureRequest,
  type JourneyRunEnvironment,
  type JourneyRunOptions,
} from '@archimancy/testing';

export function httpJourneyAdapter(baseUrl: string, developer: { readonly subject: string; readonly roles: readonly string[] }) {
  return defineJourneyAdapter({
    mode: 'local',
    boundary: 'public-admission',
    supports: (requirement) => requirement === 'identity-fixtures' || requirement === journeyIdentityPublicHttpTransportRequirement,
    // One isolation lease per run; its scope must contain the run ID.
    begin: async (_definition, options) => ({
      isolation: {
        id: `http:${options.runId}`,
        scope: `my-app/${options.runId}`,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        orphanPolicy: 'retain-with-remediation',
      },
      providerReceipts: [],
      physicalResourceReceipts: [],
      evidence: [],
    }),
    // Local has one person. Refuse a journey that asks for roles that person does not hold.
    createIdentity: async (request: JourneyIdentityFixtureRequest, _run: JourneyRunEnvironment, options: JourneyRunOptions) => {
      const missing = (request.roles ?? []).map((role) => (typeof role === 'string' ? role : role.id))
        .filter((role) => !developer.roles.includes(role));
      if (missing.length > 0) {
        throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', `The Local developer does not hold ${missing.join(', ')}.`);
      }
      const id = `identity:deterministic:${developer.subject}`;
      return {
        id: `${options.runId}:${developer.subject}`,
        runId: options.runId,
        principalId: id,
        identity: { id, kind: 'human', issuer: 'archimancy://my-app/identity/deterministic', subject: developer.subject },
      };
    },
    identityPublicHttp: {
      clientForIdentity: async () => ({
        apiVersion: journeyIdentityPublicHttpTransportVersion,
        async request(request) {
          const response = await fetch(new URL(request.path, baseUrl), {
            method: request.method ?? 'GET',
            headers: { ...(request.body ? { 'content-type': 'application/json' } : {}), ...request.headers },
            ...(request.body ? { body: JSON.stringify(request.body) } : {}),
          });
          const text = await response.text();
          return { status: response.status, ...(text ? { body: JSON.parse(text) } : {}) };
        },
      }),
      revokeIdentity: async () => {},
    },
    runAs: async (_identity, closure) => closure(),
    describeOwnedResource: () => ({ id: 'http-session', kind: 'session', scope: 'my-app', summary: 'HTTP requests to the Local application' }),
    verifyCleanupAuthority: async () => true,
  });
}
