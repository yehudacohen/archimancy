// typecast-file-boundary: Journey tests use intentionally partial application fixtures to exercise public admission and cleanup boundaries.

import { ApplicationCommandClient, type ApplicationCommandHandle, type ApplicationCommandIdentity } from '@archimancy/client';
import { describe, expect, it } from 'vitest';
import { chirpJourneys } from '../../../examples/chirp-start/src/journeys.js';
import { guestBookJourneys } from '../../../examples/guestbook-start/src/journeys.js';
import {
  defineJourneyAdapter,
  type JourneyExecutionAdapter,
  JourneyExecutionError,
  type JourneyIdentityFixture,
  type JourneyOwnedResourceDescription,
  type JourneyRunOptions,
  type JourneyContext,
  type JourneyAssertion,
  type JourneyBrowserContext,
  type JourneyIdentityPublicHttpClient,
  journeyIdentityPublicHttpTransportRequirement,
  journeyIdentityPublicHttpTransportVersion,
  joinJourney,
  journey,
  runJourney,
} from '../src/journey.js';

const digest = `sha256:${'a'.repeat(64)}`;

it.each(['before-step', 'before-callback'] as const)('refuses new step callback entry after cancellation %s', async (when) => {
  const controller = new AbortController();
  let callbacks = 0;
  const runId = `run-step-cancel-${when}`;
  const definition = journey(`step.cancel.${when}.v1`, async (context) => {
    if (when === 'before-step') controller.abort(new Error('Synthetic cancellation'));
    const pending = context.step('new callback', () => { callbacks += 1; });
    if (when === 'before-callback') controller.abort(new Error('Synthetic cancellation'));
    await pending;
  });
  const result = await runJourney(definition, adapter(runId), { ...runOptions(runId), signal: controller.signal });
  expect(result.status).toBe('failed');
  expect(callbacks).toBe(0);
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_ASSERTION_TIMEOUT' }));
});

it('enters a new step callback and returns its value while the run remains active', async () => {
  let callbacks = 0;
  const runId = 'run-step-active';
  const definition = journey('step.active.v1', async (context) => {
    expect(await context.step('new callback', () => { callbacks += 1; return 'completed'; })).toBe('completed');
  });
  const result = await runJourney(definition, adapter(runId), runOptions(runId));
  expect(result.status).toBe('passed');
  expect(callbacks).toBe(1);
  expect(result.steps).toContainEqual(expect.objectContaining({ name: 'new callback', status: 'passed' }));
});

function runOptions(runId = 'run-001'): JourneyRunOptions {
  return {
    application: 'journey-test',
    mode: 'local',
    runId,
    fixtureSeed: `fixture-${runId}`,
    sourceRevision: 'test-revision',
    sourceDigest: digest,
  };
}

interface ResourceFixture {
  readonly id: string;
  readonly scope: string;
}

function adapter(
  runId: string,
  overrides: Partial<JourneyExecutionAdapter> = {},
): JourneyExecutionAdapter {
  return defineJourneyAdapter({
    mode: overrides.mode ?? 'local',
    boundary: 'public-admission',
    supports: () => true,
    begin: async () => ({
      isolation: {
        id: `lease-${runId}`,
        scope: `journey-test/${runId}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        orphanPolicy: 'retain-with-remediation',
      },
      providerReceipts: [{ kind: 'provider', reference: `provider/${runId}` }],
      physicalResourceReceipts: [{ kind: 'resource', reference: `resource/${runId}` }],
      evidence: [{ kind: 'trace', reference: `trace/${runId}` }],
    }),
    createIdentity: async (_request, _run, options) => identity(options.runId),
    runAs: async (_identity, closure) => closure(),
    waitForEvent: async <TEvent>(_selection: unknown, predicate: (event: TEvent) => boolean) => {
      const event = { type: 'post.published', postId: 'post-1' } as TEvent;
      if (!predicate(event)) throw new Error('event did not match');
      return event;
    },
    checkAuthority: async () => ({ allowed: true, explanation: 'role allows operation', receipt: 'receipt-1' }),
    readApplicationPlan: async () => ({ providers: ['postgres'] }),
    describeOwnedResource: (resource) => describeResource(resource),
    verifyCleanupAuthority: async () => true,
    ...overrides,
  });
}

// An adapter that does not implement identity fixtures at all.
function withoutIdentityFixtures({ createIdentity: _createIdentity, ...rest }: JourneyExecutionAdapter): JourneyExecutionAdapter {
  return defineJourneyAdapter(rest);
}

function identity(runId: string): JourneyIdentityFixture {
  return {
    id: `identity-${runId}`,
    runId,
    principalId: `principal-${runId}`,
    identity: {
      id: `principal-${runId}`,
      kind: 'human',
      issuer: 'journey-test',
      subject: `subject-${runId}`,
    },
  };
}

function describeResource(resource: unknown): JourneyOwnedResourceDescription {
  if (!resource || typeof resource !== 'object') throw new TypeError('resource fixture must be an object');
  const id = Reflect.get(resource, 'id');
  const scope = Reflect.get(resource, 'scope');
  if (typeof id !== 'string' || typeof scope !== 'string') throw new TypeError('invalid resource fixture');
  return { id, scope, kind: 'test-resource', summary: `test resource ${id}` };
}

describe('source-owned application journeys', () => {
  it('keeps meaningful GuestBook and Chirp product journeys in application source', async () => {
    for (const [index, definition] of [...guestBookJourneys, ...chirpJourneys].entries()) {
      const visible = new Set<string>();
      const result = await runJourney(definition, adapter(`source-${index}`, {
        mode: 'browser',
        browser: {
          goto: async path => { visible.add(`path:${path}`); },
          click: async target => { visible.add(JSON.stringify(target)); },
          fill: async (_target, value) => { visible.add(value); },
          visible: async () => true,
          text: async target => target.by === 'text' ? target.value : '',
          accessibility: async () => [],
        },
      }), { ...runOptions(`source-${index}`), application: definition.id.split('.')[0] ?? 'application', mode: 'browser' });
      expect(result.status).toBe('passed');
      expect(result.assertions.length).toBeGreaterThanOrEqual(2);
      expect(definition.options.dependencies).not.toHaveLength(0);
      expect([...visible].some(value => value.startsWith('path:'))).toBe(true);
    }
  });

  it('runs the callback-native golden path through the public local admission adapter', async () => {
    const definition = journey('post.publish.v1', async (context) => {
      const author = await context.identity({ roles: ['author'] });
      const post = await context.as(author, async () => ({ id: 'post-1', state: 'published' as const }));
      await context.expect(post).toEqual({ id: 'post-1', state: 'published' });
      await context.expect(post).toMatch({ state: 'published' });
      await context.expectEvent<{ type: string; postId: string }>(
        { event: 'post.published' },
        (event) => event.type === 'post.published' && event.postId === post.id,
      );
      await context.expectAuthority(author, { operationId: 'Post.approve', target: { postId: post.id } }).toAllow();
      await context.expectPlan(
        (plan) => Boolean(plan && typeof plan === 'object' && Reflect.get(plan, 'providers')),
        'selects a concrete provider',
      );
    }, {
      requirements: ['identity-fixtures', 'application-events', 'authority-explanations', 'application-plan'],
    });

    const result = await runJourney(definition, adapter('run-001'), runOptions());

    expect(result).toMatchObject({
      apiVersion: 'archimancy.journeyResult/v1alpha1',
      journeyId: 'post.publish.v1',
      runId: 'run-001',
      status: 'passed',
    });
    expect(result.steps).toHaveLength(1);
    expect(result.assertions).toHaveLength(5);
    expect(result.providerReceipts).toEqual([{ kind: 'provider', reference: 'provider/run-001' }]);
  });

  it('runs source-owned browser steps through one bounded adapter and records semantic assertions', async () => {
    const visited: string[] = [];
    const fields = new Map<string, string>();
    const definition = journey('documents.create.v1', async (context) => {
      const browser = context.browser();
      await browser.goto('/app/documents');
      await browser.click({ by: 'role', role: 'button', name: 'New document' });
      await browser.fill({ by: 'label', value: 'Title' }, 'Journey document');
      await browser.expectVisible({ by: 'role', role: 'button', name: 'Create document' });
      await browser.expectText({ by: 'text', value: 'Documents' }, /Documents/u);
      await browser.expectAccessible({ maximumImpact: 'moderate' });
    }, { modes: ['browser'], requirements: ['browser'] });
    const result = await runJourney(definition, adapter('run-browser', {
      mode: 'browser',
      browser: {
        goto: async path => { visited.push(path); },
        click: async target => { visited.push(`click:${JSON.stringify(target)}`); },
        fill: async (target, value) => { fields.set(JSON.stringify(target), value); },
        visible: async () => true,
        text: async () => 'Documents',
        accessibility: async () => [],
      },
    }), { ...runOptions('run-browser'), mode: 'browser' });

    expect(result.status).toBe('passed');
    expect(result.assertions).toHaveLength(3);
    expect(visited[0]).toBe('/app/documents');
    expect([...fields.values()]).toEqual(['Journey document']);
  });

  it('blocks when a browser adapter cannot perform native selection', async () => {
    let handlerEntries = 0;
    const definition = journey('browser.native-select.v1', async (context) => {
      handlerEntries += 1;
      await context.browser().select({ by: 'label', value: 'Priority' }, { by: 'value', value: 'high' });
    }, { modes: ['browser'], requirements: ['browser', 'browser-native-select'] });
    const result = await runJourney(definition, adapter('run-select-unsupported', {
      mode: 'browser',
      browser: {
        goto: async () => {},
        click: async () => {},
        fill: async () => {},
        visible: async () => true,
        text: async () => '',
      },
    }), { ...runOptions('run-select-unsupported'), mode: 'browser' });

    expect(result.status).toBe('blocked');
    expect(handlerEntries).toBe(0);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_PROVIDER_INCOMPATIBLE' }));
  });

  it('rejects every declared application fixture before entering the handler', async () => {
    let handlerEntries = 0;
    const definition = journey('fixture.admission.v1', async () => {
      handlerEntries += 1;
    }, {
      fixtures: [
        { id: 'catalog.seed.v1', kind: 'application-data', version: 'v1', parameters: { records: 2 } },
        { id: 'search.index.v1', kind: 'application-capability', version: 'v1' },
      ],
    });
    const result = await runJourney(definition, adapter('run-fixture-rejected', {
      admitFixtures: async (requirements) => requirements.map((requirement) => ({
        status: 'rejected' as const,
        requirementId: requirement.id,
        owner: 'deterministic-local-fixtures',
        reason: requirement.id === 'catalog.seed.v1' ? 'fixture kind is unsupported' : 'fixture is unavailable',
      })),
    }), runOptions('run-fixture-rejected'));

    expect(handlerEntries).toBe(0);
    expect(result.status).toBe('blocked');
    expect(result.fixtures).toEqual([
      expect.objectContaining({ status: 'rejected', requirementId: 'catalog.seed.v1' }),
      expect.objectContaining({ status: 'rejected', requirementId: 'search.index.v1' }),
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'JOURNEY_FIXTURE_UNAVAILABLE', source: 'catalog.seed.v1' }),
      expect.objectContaining({ code: 'JOURNEY_FIXTURE_UNAVAILABLE', source: 'search.index.v1' }),
    ]));
  });

  it('rejects duplicate declared fixture IDs before a run can begin', () => {
    let handlerEntries = 0;

    expect(() => journey('fixture.duplicate-declaration.v1', async () => {
      handlerEntries += 1;
    }, {
      fixtures: [
        { id: 'catalog.seed.v1', kind: 'application-data', version: 'v1' },
        { id: 'catalog.seed.v1', kind: 'application-data', version: 'v1' },
      ],
    })).toThrow('Journey fixture requirements cannot contain duplicate IDs.');

    expect(handlerEntries).toBe(0);
  });

  it('returns immutable fixture identity, owner, and active-lease evidence', async () => {
    let handlerFixture: unknown;
    const definition = journey('fixture.evidence.v1', async (context) => {
      handlerFixture = context.fixture('records.baseline.v1', 'deterministic-local-fixtures');
    }, {
      fixtures: [{ id: 'records.baseline.v1', kind: 'application-data', version: 'v1', owner: 'deterministic-local-fixtures' }],
    });
    const result = await runJourney(definition, adapter('run-fixture-admitted', {
      admitFixtures: async (requirements, run) => requirements.map((requirement) => ({
        status: 'admitted' as const,
        requirementId: requirement.id,
        fixtureIdentity: 'records:baseline:sha256:1234',
        owner: 'deterministic-local-fixtures',
        lease: { id: 'fixture-lease-1', scope: run.isolation.scope, expiresAt: run.isolation.expiresAt },
        evidence: [{ kind: 'fixture-receipt', reference: 'fixture/records-baseline' }],
      })),
    }), runOptions('run-fixture-admitted'));

    expect(result.status).toBe('passed');
    expect(result.fixtures).toEqual([expect.objectContaining({
      status: 'admitted',
      requirementId: 'records.baseline.v1',
      fixtureIdentity: 'records:baseline:sha256:1234',
      owner: 'deterministic-local-fixtures',
    })]);
    expect(Object.isFrozen(result.fixtures)).toBe(true);
    expect(Object.isFrozen(result.fixtures[0])).toBe(true);
    expect(result.fixtures[0]?.status === 'admitted' && Object.isFrozen(result.fixtures[0].lease)).toBe(true);
    expect(handlerFixture).toBe(result.fixtures[0]);
    expect(Object.isFrozen(handlerFixture)).toBe(true);
  });

  it.each([
    ['undeclared ID', 'records.other.v1', 'deterministic-local-fixtures'],
    ['wrong owner', 'records.baseline.v1', 'unrelated-fixtures'],
  ])('fails closed on fixture access with %s before browser actions', async (_case, requirementId, owner) => {
    let actions = 0;
    const definition = journey('fixture.handler-access.v1', async (context) => {
      context.fixture(requirementId, owner);
      await context.browser().action({ by: 'role', role: 'button', name: 'Mutate' });
    }, {
      modes: ['browser'],
      requirements: ['browser', 'browser-application-actions'],
      fixtures: [{ id: 'records.baseline.v1', kind: 'application-data', version: 'v1', owner: 'deterministic-local-fixtures' }],
    });
    const result = await runJourney(definition, adapter(`run-fixture-${requirementId}-${owner}`, {
      mode: 'browser',
      admitFixtures: async (_requirements, run) => [{
        status: 'admitted', requirementId: 'records.baseline.v1', fixtureIdentity: 'records:baseline:sha256:1234',
        owner: 'deterministic-local-fixtures', lease: { id: 'fixture-lease', scope: run.isolation.scope, expiresAt: run.isolation.expiresAt },
      }],
      browser: {
        goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
        action: async () => { actions += 1; throw new Error('action must not run'); },
        rehydrateAction: async () => { throw new Error('rehydration must not run'); },
      },
    }), { ...runOptions(`run-fixture-${requirementId}-${owner}`), mode: 'browser' });

    expect(result.status).toBe('failed');
    expect(actions).toBe(0);
    expect(result.actions).toHaveLength(0);
    expect(result.steps).toEqual([expect.objectContaining({ name: 'journey', status: 'failed' })]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_FIXTURE_UNAVAILABLE' }));
  });

  it('blocks a wrong declared fixture owner before handler or action entry', async () => {
    let handlerEntries = 0;
    let actions = 0;
    const definition = journey('fixture.owner-preflight.v1', async () => { handlerEntries += 1; }, {
      fixtures: [{ id: 'records.baseline.v1', kind: 'application-data', version: 'v1', owner: 'expected-owner' }],
    });
    const result = await runJourney(definition, adapter('run-fixture-owner-preflight', {
      admitFixtures: async (_requirements, run) => [{
        status: 'admitted', requirementId: 'records.baseline.v1', fixtureIdentity: 'records:baseline:sha256:1234',
        owner: 'wrong-owner', lease: { id: 'fixture-lease', scope: run.isolation.scope, expiresAt: run.isolation.expiresAt },
      }],
      browser: {
        goto: async () => {}, click: async () => { actions += 1; }, fill: async () => {}, visible: async () => true, text: async () => '',
      },
    }), runOptions('run-fixture-owner-preflight'));

    expect(result.status).toBe('blocked');
    expect(handlerEntries).toBe(0);
    expect(actions).toBe(0);
    expect(result.steps).toHaveLength(0);
  });

  it('blocks a foreign run-scoped fixture lease before handler or action entry', async () => {
    let handlerEntries = 0;
    let actions = 0;
    const definition = journey('fixture.run-scope-preflight.v1', async () => { handlerEntries += 1; }, {
      fixtures: [{ id: 'records.baseline.v1', kind: 'application-data', version: 'v1', owner: 'expected-owner' }],
    });
    const result = await runJourney(definition, adapter('run-fixture-scope-preflight', {
      admitFixtures: async (_requirements, run) => [{
        status: 'admitted', requirementId: 'records.baseline.v1', fixtureIdentity: 'records:baseline:sha256:1234',
        owner: 'expected-owner', lease: { id: 'fixture-lease', scope: 'journey-test/another-run', expiresAt: run.isolation.expiresAt },
      }],
      browser: {
        goto: async () => {}, click: async () => { actions += 1; }, fill: async () => {}, visible: async () => true, text: async () => '',
      },
    }), runOptions('run-fixture-scope-preflight'));

    expect(result.status).toBe('blocked');
    expect(handlerEntries).toBe(0);
    expect(actions).toBe(0);
    expect(result.steps).toHaveLength(0);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_FIXTURE_UNAVAILABLE' }));
  });

  it.each([
    ['method-bearing provider object', {
      kind: 'fixture-receipt',
      reference: 'fixture/unsafe-method',
      provider: { inspect: () => 'must never cross the handler boundary' },
    }],
    ['credential-shaped reference', {
      kind: 'fixture-receipt',
      reference: 'Bearer fixture-credential-must-not-escape',
    }],
  ])('fails safely before handler entry for %s in fixture evidence', async (_case, unsafeEvidence) => {
    let handlerEntries = 0;
    const definition = journey('fixture.unsafe-evidence.v1', async () => { handlerEntries += 1; }, {
      fixtures: [{ id: 'records.unsafe.v1', kind: 'application-data', version: 'v1', owner: 'expected-owner' }],
    });
    const result = await runJourney(definition, adapter('run-fixture-unsafe-evidence', {
      admitFixtures: async (_requirements, run) => [{
        status: 'admitted',
        requirementId: 'records.unsafe.v1',
        fixtureIdentity: 'records:unsafe:sha256:1234',
        owner: 'expected-owner',
        lease: { id: 'fixture-lease', scope: run.isolation.scope, expiresAt: run.isolation.expiresAt },
        evidence: [unsafeEvidence as unknown as { readonly kind: string; readonly reference: string }],
      }],
    }), runOptions('run-fixture-unsafe-evidence'));

    expect(result.apiVersion).toBe('archimancy.journeyResult/v1alpha1');
    expect(result.status).toBe('failed');
    expect(handlerEntries).toBe(0);
    expect(result.steps).toHaveLength(0);
    expect(result.fixtures).toEqual([]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_EVIDENCE_REDACTION_FAILED' }));
    expect(JSON.stringify(result)).not.toContain('fixture-credential-must-not-escape');
    expect(JSON.stringify(result)).not.toContain('inspect');
  });

  it.each(['action', 'rehydrateAction'] as const)('blocks a declared browser action capability when %s is unavailable', async (missing) => {
    let handlerEntries = 0;
    const definition = journey('browser.action-unavailable.v1', async () => { handlerEntries += 1; }, {
      modes: ['browser'], requirements: ['browser', 'browser-application-actions'],
    });
    const availableMethods = {
      action: async () => ({
        apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1' as const,
        command: 'Tenant.changePlan.v1',
        commandId: 'unavailable-command',
        idempotencyKey: 'unavailable-key',
      }),
      rehydrateAction: async () => { throw new Error('handler must not enter'); },
    };
    const result = await runJourney(definition, adapter('run-action-unavailable', {
      mode: 'browser',
      browser: {
        goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
        ...(missing === 'action' ? { rehydrateAction: availableMethods.rehydrateAction } : { action: availableMethods.action }),
      },
    }), { ...runOptions('run-action-unavailable'), mode: 'browser' });

    expect(result.status).toBe('blocked');
    expect(handlerEntries).toBe(0);
    expect(result.steps).toHaveLength(0);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_PROVIDER_INCOMPATIBLE' }));
  });

  it('fails an undeclared browser application action before either adapter action method', async () => {
    let actions = 0;
    let rehydrations = 0;
    const definition = journey('browser.action-undeclared.v1', async (context) => {
      await context.browser().action({ by: 'role', role: 'button', name: 'Mutate' });
    }, { modes: ['browser'], requirements: ['browser'] });
    const result = await runJourney(definition, adapter('run-action-undeclared', {
      mode: 'browser',
      browser: {
        goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
        action: async () => { actions += 1; throw new Error('undeclared action must not run'); },
        rehydrateAction: async () => { rehydrations += 1; throw new Error('undeclared rehydration must not run'); },
      },
    }), { ...runOptions('run-action-undeclared'), mode: 'browser' });

    expect(result.status).toBe('failed');
    expect(actions).toBe(0);
    expect(rehydrations).toBe(0);
    expect(result.steps).toEqual([expect.objectContaining({ name: 'journey', status: 'failed' })]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_PROVIDER_INCOMPATIBLE' }));
  });

  it('blocks an unsupported declared browser application action before handler entry', async () => {
    let handlerEntries = 0;
    let actions = 0;
    let rehydrations = 0;
    const definition = journey('browser.action-unsupported.v1', async () => { handlerEntries += 1; }, {
      modes: ['browser'], requirements: ['browser', 'browser-application-actions'],
    });
    const result = await runJourney(definition, adapter('run-action-unsupported', {
      mode: 'browser',
      supports: requirement => requirement !== 'browser-application-actions',
      browser: {
        goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
        action: async () => { actions += 1; throw new Error('unsupported action must not run'); },
        rehydrateAction: async () => { rehydrations += 1; throw new Error('unsupported rehydration must not run'); },
      },
    }), { ...runOptions('run-action-unsupported'), mode: 'browser' });

    expect(result.status).toBe('blocked');
    expect(handlerEntries).toBe(0);
    expect(actions).toBe(0);
    expect(rehydrations).toBe(0);
    expect(result.steps).toHaveLength(0);
  });

  it('rechecks adapter action support at the call boundary before either action method', async () => {
    let actionSupportChecks = 0;
    let actions = 0;
    let rehydrations = 0;
    const definition = journey('browser.action-support-withdrawn.v1', async (context) => {
      await context.browser().action({ by: 'role', role: 'button', name: 'Mutate' });
    }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
    const result = await runJourney(definition, adapter('run-action-support-withdrawn', {
      mode: 'browser',
      supports: requirement => requirement === 'browser-application-actions' ? actionSupportChecks++ === 0 : true,
      browser: {
        goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
        action: async () => { actions += 1; throw new Error('withdrawn action must not run'); },
        rehydrateAction: async () => { rehydrations += 1; throw new Error('withdrawn rehydration must not run'); },
      },
    }), { ...runOptions('run-action-support-withdrawn'), mode: 'browser' });

    expect(result.status).toBe('failed');
    expect(actionSupportChecks).toBe(2);
    expect(actions).toBe(0);
    expect(rehydrations).toBe(0);
    expect(result.steps).toEqual([expect.objectContaining({ status: 'failed' })]);
  });

  it('rejects a structurally fabricated action handle before refresh or successful evidence', async () => {
    let fakeRefreshes = 0;
    const identity: ApplicationCommandIdentity = {
      apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1',
      command: 'Tenant.changePlan.v1',
      commandId: 'fabricated-command',
      idempotencyKey: 'fabricated-key',
    };
    const fabricated = {
      commandId: identity.commandId,
      idempotencyKey: identity.idempotencyKey,
      getSnapshot: () => ({
        protocol: 'archimancy.command/v1alpha1' as const,
        command: identity.command,
        commandId: identity.commandId,
        correlationId: identity.commandId,
        phase: 'succeeded' as const,
        transport: 'acknowledged' as const,
        durableResult: 'succeeded' as const,
        workflow: 'notStarted' as const,
        reconciliation: 'ready' as const,
        revision: 1,
      }),
      subscribe: () => () => {},
      refresh: async () => { fakeRefreshes += 1; },
      dispose: () => {},
    } as unknown as ApplicationCommandHandle;
    const definition = journey('browser.action-forged-handle.v1', async (context) => {
      const handle = await context.browser().action({ by: 'role', role: 'button', name: 'Mutate' });
      await context.reconcileAction(handle);
    }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
    const result = await runJourney(definition, adapter('run-action-forged-handle', {
      mode: 'browser',
      browser: {
        goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
        action: async () => identity,
        rehydrateAction: async <TOutput>() => fabricated as ApplicationCommandHandle<TOutput>,
      },
    }), { ...runOptions('run-action-forged-handle'), mode: 'browser' });

    expect(result.status).toBe('failed');
    expect(fakeRefreshes).toBe(0);
    expect(result.actions).toHaveLength(0);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'JOURNEY_DEPENDENCY_UNRESOLVED',
      message: expect.stringContaining('client-owned'),
    }));
  });

  it('rejects a structurally fabricated handle passed directly to action reconciliation', async () => {
    let fakeRefreshes = 0;
    const fabricated = {
      commandId: 'direct-fabricated-command',
      idempotencyKey: 'direct-fabricated-key',
      getSnapshot: () => ({
        protocol: 'archimancy.command/v1alpha1' as const,
        command: 'Tenant.changePlan.v1',
        commandId: 'direct-fabricated-command',
        correlationId: 'direct-fabricated-command',
        phase: 'succeeded' as const,
        transport: 'acknowledged' as const,
        durableResult: 'succeeded' as const,
        workflow: 'notStarted' as const,
        reconciliation: 'ready' as const,
        revision: 1,
      }),
      subscribe: () => () => {},
      refresh: async () => { fakeRefreshes += 1; },
      dispose: () => {},
    } as unknown as ApplicationCommandHandle;
    const definition = journey('action.direct-forged-handle.v1', async (context) => {
      await context.reconcileAction(fabricated);
    });
    const result = await runJourney(definition, adapter('run-direct-forged-handle'), runOptions('run-direct-forged-handle'));

    expect(result.status).toBe('failed');
    expect(fakeRefreshes).toBe(0);
    expect(result.actions).toHaveLength(0);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'JOURNEY_DEPENDENCY_UNRESOLVED',
      message: expect.stringContaining('client-owned'),
    }));
  });

  it('blocks malformed fixture admission before entering the handler', async () => {
    let handlerEntries = 0;
    const definition = journey('fixture.malformed-admission.v1', async () => {
      handlerEntries += 1;
    }, {
      fixtures: [{ id: 'records.malformed.v1', kind: 'application-data', version: 'v1' }],
    });
    const result = await runJourney(definition, adapter('run-fixture-malformed', {
      admitFixtures: async () => [{
        status: 'admitted',
        requirementId: 'records.malformed.v1',
        fixtureIdentity: '',
        owner: 'deterministic-local-fixtures',
        lease: {
          id: 'fixture-lease-malformed',
          scope: 'journey-test/run-fixture-malformed',
          expiresAt: new Date(Date.now() + 30_000).toISOString(),
        },
      }],
    }), runOptions('run-fixture-malformed'));

    expect(handlerEntries).toBe(0);
    expect(result.status).toBe('blocked');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'JOURNEY_FIXTURE_UNAVAILABLE',
      source: 'records.malformed.v1',
    }));
  });

  it('reconciles one lost-ack action through its original command handle with zero replay', async () => {
    let submissions = 0;
    let reconciliations = 0;
    const client = new ApplicationCommandClient({
      async submit() {
        submissions += 1;
        throw new Error('acknowledgement lost after durable commit');
      },
      async progress() {
        throw new Error('progress cursor should not exist after lost acknowledgement');
      },
      async reconcile(command, identity) {
        reconciliations += 1;
        return {
          protocol: 'archimancy.command/v1alpha1',
          command,
          commandId: identity.commandId,
          correlationId: identity.commandId,
          transport: 'acknowledged',
          durableResult: 'succeeded',
          output: { entryId: 'entry-1' },
          workflow: 'notStarted',
          reconciliation: 'ready',
        };
      },
    }, { id: () => 'action-1' });
    const definition = journey('action.reconcile.v1', async (context) => {
      const handle = await client.submit('Entry.create.v1', { message: 'hello' }, { idempotencyKey: 'entry-create-once' });
      expect(handle.getSnapshot().durableResult).toBe('unknown');
      const state = await context.reconcileAction(handle);
      await context.expect(state.output).toEqual({ entryId: 'entry-1' });
      handle.dispose();
    });

    const result = await runJourney(definition, adapter('run-action-reconcile'), runOptions('run-action-reconcile'));

    expect(result.status).toBe('passed');
    expect(submissions).toBe(1);
    expect(reconciliations).toBe(1);
    expect(result.actions).toEqual([{
      kind: 'application-command',
      command: 'Entry.create.v1',
      actionId: 'action-1',
      idempotencyKey: 'entry-create-once',
      durableResult: 'succeeded',
      reconciliation: 'ready',
    }]);
  });

  it('blocks an unsupported requirement instead of reporting a false pass', async () => {
    const definition = journey('browser.review.v1', async () => {}, {
      modes: ['local'],
      requirements: ['browser'],
    });
    const result = await runJourney(
      definition,
      adapter('run-002', { supports: () => false }),
      runOptions('run-002'),
    );

    expect(result.status).toBe('blocked');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_PROVIDER_INCOMPATIBLE' }));
  });

  it('cleans external fixtures in reverse dependency order and proves absence', async () => {
    const removed = new Set<string>();
    const cleanupOrder: string[] = [];
    const scope = 'journey-test/run-003';
    const database: ResourceFixture = { id: 'database', scope };
    const row: ResourceFixture = { id: 'row', scope };
    const definition = journey('fixture.cleanup.v1', async (context) => {
      context.owns(database, {
        cleanup: async (resource) => { cleanupOrder.push(resource.id); removed.add(resource.id); },
        verifyAbsent: async (resource) => removed.has(resource.id),
      });
      context.owns(row, {
        dependsOn: [database],
        cleanup: async (resource) => { cleanupOrder.push(resource.id); removed.add(resource.id); },
        verifyAbsent: async (resource) => removed.has(resource.id),
      });
    });

    const result = await runJourney(definition, adapter('run-003'), runOptions('run-003'));

    expect(result.status).toBe('passed');
    expect(cleanupOrder).toEqual(['row', 'database']);
    expect(result.cleanup.map(({ status }) => status)).toEqual(['removed', 'removed']);
  });

  it('fails closed before deleting a resource outside the isolation lease', async () => {
    let cleanupCalled = false;
    const definition = journey('fixture.scope.v1', async (context) => {
      context.owns({ id: 'foreign', scope: 'another-run' }, {
        cleanup: async () => { cleanupCalled = true; },
        verifyAbsent: async () => false,
      });
    });

    const result = await runJourney(definition, adapter('run-004'), runOptions('run-004'));

    expect(result.status).toBe('failed');
    expect(cleanupCalled).toBe(false);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_CLEANUP_INCOMPLETE' }));
  });

  it('withholds dependency cleanup when a consumer cannot be removed', async () => {
    const cleaned: string[] = [];
    const scope = 'journey-test/run-005';
    const database: ResourceFixture = { id: 'database', scope };
    const row: ResourceFixture = { id: 'row', scope };
    const definition = journey('fixture.failure.v1', async (context) => {
      context.owns(database, {
        cleanup: async (resource) => { cleaned.push(resource.id); },
        verifyAbsent: async () => false,
        maximumAttempts: 1,
      });
      context.owns(row, {
        dependsOn: [database],
        cleanup: async () => { throw new Error('delete denied'); },
        verifyAbsent: async () => false,
        maximumAttempts: 1,
      });
    });

    const result = await runJourney(definition, adapter('run-005'), runOptions('run-005'));

    expect(result.status).toBe('cleanupFailed');
    expect(cleaned).toEqual([]);
    expect(result.cleanup).toEqual([
      expect.objectContaining({ resource: expect.objectContaining({ id: 'row' }), status: 'failed' }),
      expect.objectContaining({ resource: expect.objectContaining({ id: 'database' }), status: 'blocked' }),
    ]);
  });

  it('reports an invalid cleanup graph as cleanup failure rather than an ordinary assertion failure', async () => {
    const scope = 'journey-test/run-005b';
    const first: ResourceFixture = { id: 'first', scope };
    const second: ResourceFixture = { id: 'second', scope };
    const definition = journey('fixture.cycle.v1', async (context) => {
      context.owns(first, {
        dependsOn: [second],
        cleanup: async () => {},
        verifyAbsent: async () => false,
      });
      context.owns(second, {
        dependsOn: [first],
        cleanup: async () => {},
        verifyAbsent: async () => false,
      });
    });

    const result = await runJourney(definition, adapter('run-005b'), runOptions('run-005b'));

    expect(result.status).toBe('cleanupFailed');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_CLEANUP_INCOMPLETE' }));
  });

  it('settles a non-cooperative handler at the declared deadline and still returns evidence', async () => {
    const definition = journey('timeout.boundary.v1', async () => new Promise<void>(() => {}), {
      modes: ['local'],
      timeoutMs: 20,
    });
    const startedAt = Date.now();

    const result = await runJourney(definition, adapter('run-006'), runOptions('run-006'));

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(result.status).toBe('failed');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_ASSERTION_TIMEOUT' }));
  });

  it('keeps returned evidence immutable when timed-out application code completes later', async () => {
    const definition = journey('timeout.snapshot.v1', async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }, {
      modes: ['local'],
      timeoutMs: 10,
    });

    const result = await runJourney(definition, adapter('run-006b'), runOptions('run-006b'));
    const snapshot = JSON.stringify(result);
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([expect.objectContaining({ name: 'journey', status: 'failed' })]);
    expect(JSON.stringify(result)).toBe(snapshot);
  });

  it('bounds cleanup callbacks that ignore cancellation', async () => {
    const definition = journey('cleanup.timeout.v1', async (context) => {
      context.owns({ id: 'hung', scope: 'journey-test/run-006c' }, {
        cleanup: async () => new Promise<void>(() => {}),
        verifyAbsent: async () => false,
        timeoutMs: 10,
        maximumAttempts: 1,
      });
    });

    const result = await runJourney(definition, adapter('run-006c'), runOptions('run-006c'));

    expect(result.status).toBe('cleanupFailed');
    expect(result.cleanup).toEqual([
      expect.objectContaining({ resource: expect.objectContaining({ id: 'hung' }), status: 'failed', attempts: 1 }),
    ]);
  });

  it('redacts adapter-supplied credential evidence and returns a safe failed result', async () => {
    const definition = journey('evidence.redaction.v1', async () => {});
    const unsafe = adapter('run-007', {
      begin: async () => ({
        isolation: {
          id: 'lease-run-007',
          scope: 'journey-test/run-007',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          orphanPolicy: 'retain-with-remediation',
        },
        providerReceipts: [{ kind: 'provider', reference: 'Bearer this-must-not-escape' }],
        physicalResourceReceipts: [],
        evidence: [],
      }),
    });

    const result = await runJourney(definition, unsafe, runOptions('run-007'));

    expect(result.status).toBe('failed');
    expect(result.providerReceipts).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('this-must-not-escape');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_EVIDENCE_REDACTION_FAILED' }));
  });

  it.each(['local', 'deployed', 'browser'] as const)('uses issued opaque fixture-bound public HTTP clients in %s mode', async (mode) => {
    const revoked = new Set<string>();
    const observed: Array<{ readonly principalId: string; readonly path: string }> = [];
    const definition = journey('identity.public-http.lifecycle.v1', async (context) => {
      const tenantA = await context.identity({ label: 'tenant-a' });
      const tenantB = await context.identity({ label: 'tenant-b' });
      const tenantAClient = await context.publicHttp(tenantA);
      const tenantBClient = await context.publicHttp(tenantB);

      await context.expect(tenantAClient.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 200 });
      await context.expect(tenantBClient.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 403 });
      await context.expect(tenantAClient.request({
        path: '/tenants/tenant-a/documents',
        headers: { authorization: 'Bearer journey-must-not-supply-authentication' },
      })).toReject(undefined, 'refuses caller-supplied authentication');

      await context.revokeIdentity(tenantA);
      await context.expect(tenantAClient.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 401 });

      const reissuedTenantA = await context.identity({ label: 'tenant-a-reissue' });
      const reissuedClient = await context.publicHttp(reissuedTenantA);
      await context.expect(reissuedClient.request({ path: '/tenants/tenant-a/documents' })).toMatch({ status: 200 });
    }, {
      modes: ['local', 'deployed', 'browser'],
      requirements: ['identity-fixtures', 'JourneyIdentityPublicHttpTransport.v1'],
    });

    const result = await runJourney(definition, adapter(`run-public-http-${mode}`, {
      mode,
      createIdentity: async (request, _run, options) => ({
        ...identity(options.runId),
        id: `identity-${request.label}`,
        principalId: request.label?.startsWith('tenant-a') ? 'tenant-a' : request.label ?? 'unlabelled',
        identity: {
          id: request.label?.startsWith('tenant-a') ? 'tenant-a' : request.label ?? 'unlabelled',
          kind: 'human',
          issuer: 'journey-test',
          subject: request.label?.startsWith('tenant-a') ? 'tenant-a' : request.label ?? 'unlabelled',
        },
      }),
      identityPublicHttp: {
        clientForIdentity: async (fixture) => ({
          apiVersion: 'archimancy.journeyIdentityPublicHttpTransport/v1alpha1',
          request: async (request) => {
            observed.push({ principalId: fixture.principalId, path: request.path });
            if (revoked.has(fixture.id)) return { status: 401, body: { reason: 'fixture-revoked' } };
            if (fixture.principalId !== 'tenant-a') return { status: 403, body: { reason: 'cross-tenant' } };
            return { status: 200, body: { tenant: 'tenant-a' } };
          },
        }),
        revokeIdentity: async (fixture) => { revoked.add(fixture.id); },
      },
    }), { ...runOptions(`run-public-http-${mode}`), mode });

    expect(result.status).toBe('passed');
    expect(observed).toEqual([
      { principalId: 'tenant-a', path: '/tenants/tenant-a/documents' },
      { principalId: 'tenant-b', path: '/tenants/tenant-a/documents' },
      { principalId: 'tenant-a', path: '/tenants/tenant-a/documents' },
      { principalId: 'tenant-a', path: '/tenants/tenant-a/documents' },
    ]);
    expect(JSON.stringify(result)).not.toContain('journey-must-not-supply-authentication');
  });

  it.each([
    ['forged same-run', 'publicHttp'],
    ['forged same-run', 'revokeIdentity'],
    ['forged same-run', 'as'],
    ['substituted issued', 'publicHttp'],
    ['substituted issued', 'revokeIdentity'],
    ['substituted issued', 'as'],
    ['cross-run', 'publicHttp'],
    ['cross-run', 'revokeIdentity'],
    ['cross-run', 'as'],
  ] as const)('rejects %s fixtures before %s adapter effects', async (fixtureCase, use) => {
    const effects = { begin: 0, createIdentity: 0, clientForIdentity: 0, revokeIdentity: 0, runAs: 0 };
    const definition = journey(`identity.fixture.${fixtureCase.replaceAll(' ', '-')}.${use.toLowerCase()}.v1`, async (context) => {
      const issued = fixtureCase === 'forged same-run'
        ? undefined
        : await context.identity({ label: 'issued-user' });
      const candidate = fixtureCase === 'forged same-run'
        ? {
            id: 'forged-admin',
            runId: context.runId,
            principalId: 'admin',
            identity: { id: 'admin', kind: 'human' as const, issuer: 'forged', subject: 'admin' },
          }
        : fixtureCase === 'cross-run'
          ? { ...issued!, runId: 'another-run', identity: { ...issued!.identity } }
          : { ...issued!, id: 'substituted-admin', principalId: 'admin', identity: { ...issued!.identity, id: 'admin', subject: 'admin' } };
      if (use === 'publicHttp') await context.publicHttp(candidate);
      else if (use === 'revokeIdentity') await context.revokeIdentity(candidate);
      else await context.as(candidate, () => { throw new Error('foreign identity must not enter closure'); });
    }, {
      requirements: ['identity-fixtures', 'JourneyIdentityPublicHttpTransport.v1'],
    });
    const result = await runJourney(definition, adapter(`run-identity-${fixtureCase}-${use}`, {
      begin: async () => {
        effects.begin += 1;
        return {
          isolation: {
            id: `lease-${fixtureCase}-${use}`,
            scope: `journey-test/run-identity-${fixtureCase}-${use}`,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            orphanPolicy: 'retain-with-remediation' as const,
          },
          providerReceipts: [], physicalResourceReceipts: [], evidence: [],
        };
      },
      createIdentity: async (_request, _run, options) => {
        effects.createIdentity += 1;
        return identity(options.runId);
      },
      runAs: async (_identity, closure) => {
        effects.runAs += 1;
        return closure();
      },
      identityPublicHttp: {
        clientForIdentity: async () => {
          effects.clientForIdentity += 1;
          throw new Error('unissued identity must not reach client binding');
        },
        revokeIdentity: async () => {
          effects.revokeIdentity += 1;
          throw new Error('unissued identity must not reach revocation');
        },
      },
    }), runOptions(`run-identity-${fixtureCase}-${use}`));

    expect(result.status).toBe('failed');
    expect(effects).toEqual({
      begin: 1,
      createIdentity: fixtureCase === 'forged same-run' ? 0 : 1,
      clientForIdentity: 0,
      revokeIdentity: 0,
      runAs: 0,
    });
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: fixtureCase === 'cross-run' ? 'JOURNEY_AUTHORITY_SETUP_FAILED' : 'JOURNEY_FIXTURE_UNAVAILABLE',
      message: expect.stringContaining(fixtureCase === 'cross-run' ? 'another journey run' : 'exact context-issued fixture'),
    }));
  });

  it('seals issued fixture claims before a public client is bound', async () => {
    let boundPrincipal: string | undefined;
    let adapterIssued: JourneyIdentityFixture | undefined;
    const definition = journey('identity.fixture.claim-mutation.v1', async (context) => {
      const issued = await context.identity({ label: 'sealed-user' });
      expect(Object.isFrozen(issued)).toBe(true);
      expect(Object.isFrozen(issued.identity)).toBe(true);
      expect(Reflect.set(issued, 'principalId', 'admin')).toBe(false);
      expect(Reflect.set(issued.identity, 'subject', 'admin')).toBe(false);
      const client = await context.publicHttp(issued);
      await context.expect(client.request({ path: '/documents' })).toMatch({ status: 200 });
    }, {
      requirements: ['identity-fixtures', 'JourneyIdentityPublicHttpTransport.v1'],
    });
    const result = await runJourney(definition, adapter('run-sealed-identity', {
      createIdentity: async (_request, _run, options) => {
        adapterIssued = {
          ...identity(options.runId),
          id: 'issued-sealed-user', principalId: 'sealed-user',
          identity: { id: 'sealed-user', kind: 'human', issuer: 'journey-test', subject: 'sealed-user' },
        };
        return adapterIssued;
      },
      identityPublicHttp: {
        clientForIdentity: async (fixture) => {
          expect(fixture).toBe(adapterIssued);
          boundPrincipal = fixture.principalId;
          return {
            apiVersion: 'archimancy.journeyIdentityPublicHttpTransport/v1alpha1',
            request: async () => ({ status: 200, body: { principal: fixture.principalId } }),
          };
        },
        revokeIdentity: async () => {},
      },
    }), runOptions('run-sealed-identity'));

    expect(result.status).toBe('passed');
    expect(boundPrincipal).toBe('sealed-user');
  });

  it.each(['local', 'deployed', 'browser'] as const)('blocks %s before any setup when the identity public HTTP transport is absent', async (mode) => {
    const effects = { begin: 0, createIdentity: 0, runAs: 0, browser: 0, client: 0, handler: 0 };
    const definition = journey('identity.public-http.missing.v1', async (context) => {
      effects.handler += 1;
      const fixture = await context.identity({ label: 'must-not-exist' });
      await context.publicHttp(fixture);
    }, {
      modes: ['local', 'deployed', 'browser'],
      requirements: ['identity-fixtures', 'JourneyIdentityPublicHttpTransport.v1'],
    });
    const result = await runJourney(definition, adapter(`run-public-http-missing-${mode}`, {
      mode,
      begin: async () => {
        effects.begin += 1;
        throw new Error('preflight must block before begin');
      },
      createIdentity: async () => {
        effects.createIdentity += 1;
        throw new Error('preflight must block before createIdentity');
      },
      runAs: async () => {
        effects.runAs += 1;
        throw new Error('preflight must block before runAs');
      },
      browser: {
        goto: async () => { effects.browser += 1; },
        click: async () => { effects.browser += 1; },
        fill: async () => { effects.browser += 1; },
        visible: async () => { effects.browser += 1; return true; },
        text: async () => { effects.browser += 1; return ''; },
      },
      // No identityPublicHttp member: a declared, otherwise-supported capability must still block.
    }), { ...runOptions(`run-public-http-missing-${mode}`), mode });

    expect(result.status).toBe('blocked');
    expect(result.steps).toHaveLength(0);
    expect(result.assertions).toHaveLength(0);
    expect(result.providerReceipts).toEqual([]);
    expect(result.physicalResourceReceipts).toEqual([]);
    expect(effects).toEqual({ begin: 0, createIdentity: 0, runAs: 0, browser: 0, client: 0, handler: 0 });
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'JOURNEY_PROVIDER_INCOMPATIBLE',
      message: expect.stringContaining('JourneyIdentityPublicHttpTransport.v1'),
    }));
  });
});


function deferredJourneyValue<T>() {
  let resolve: (value: T) => void = () => { throw new Error('Deferred not initialized.'); };
  let reject: (error: unknown) => void = () => { throw new Error('Deferred not initialized.'); };
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}
const journeyTick = () => new Promise<void>(resolve => setTimeout(resolve, 25));
function lateJourneyEnvironment(runId: string) {
  return { isolation: { id: `lease-${runId}`, scope: `journey-test/${runId}`,
    expiresAt: new Date(Date.now() + 60_000).toISOString(), orphanPolicy: 'retain-with-remediation' as const },
    providerReceipts: [], physicalResourceReceipts: [], evidence: [] };
}

describe('owning journey completion', () => {
  it('does not dispatch setup or finalization for a pre-aborted run', async () => {
    const cancellation = new AbortController(); cancellation.abort(new Error('Already cancelled.'));
    let begins = 0, finishes = 0;
    const result = await runJourney(journey('join.preabort.v1', () => {}), adapter('join-preabort', {
      begin: async () => { begins += 1; return lateJourneyEnvironment('join-preabort'); },
      finish: async () => { finishes += 1; return []; },
    }), { ...runOptions('join-preabort'), signal: cancellation.signal });
    expect(begins).toBe(0); expect(finishes).toBe(0);
    expect((await joinJourney(result)).execution).toEqual({ state: 'joined', pendingOperations: 0 });
    expect(result.status).toBe('failed');
  });

  it('joins late setup and one fresh-signal finalization without promoting the failed snapshot', async () => {
    const gate = deferredJourneyValue<ReturnType<typeof lateJourneyEnvironment>>();
    const setup: { signal: AbortSignal | undefined } = { signal: undefined }; let finishes = 0;
    const result = await runJourney(journey('join.setup.v1', () => {}), adapter('join-setup', {
      begin: (_definition, options) => { setup.signal = options.signal; return gate.promise; },
      finish: async (_draft, _environment, signal) => { finishes += 1; expect(signal.aborted).toBe(false); return []; },
    }), { ...runOptions('join-setup'), timeoutMs: 10 });
    const snapshot = JSON.stringify(result); let joined = false;
    const completion = joinJourney(result).then(value => { joined = true; return value; });
    expect(result.status).toBe('failed'); expect(result.execution?.state).toBe('pending');
    expect(setup.signal?.aborted).toBe(true); await journeyTick(); expect(joined).toBe(false); expect(finishes).toBe(0);
    gate.resolve(lateJourneyEnvironment('join-setup'));
    const final = await completion;
    expect(final.status).toBe('failed'); expect(final.execution).toEqual({ state: 'joined', pendingOperations: 0 });
    expect(finishes).toBe(1); expect(JSON.stringify(result)).toBe(snapshot);
  });

  it('retains late identity/handler registration before taking the cleanup snapshot', async () => {
    const gate = deferredJourneyValue<JourneyIdentityFixture>(); let removed = false, creates = 0;
    const definition = journey('join.late-owner.v1', async context => {
      await context.identity();
      context.owns({ id: 'late', scope: 'journey-test/join-late' }, {
        cleanup: async () => { removed = true; }, verifyAbsent: async () => removed,
      });
      // Already-created resource registration is allowed, NEW effects are not.
      await context.identity();
    }, { requirements: ['identity-fixtures'] });
    const result = await runJourney(definition, adapter('join-late', { createIdentity: () => { creates += 1; return gate.promise; } }), { ...runOptions('join-late'), timeoutMs: 10 });
    expect(result.execution?.state).toBe('pending'); expect(removed).toBe(false);
    gate.resolve(identity('join-late'));
    const final = await joinJourney(result);
    expect(creates).toBe(1); expect(removed).toBe(true); expect(final.status).toBe('failed');
    expect(final.cleanup).toEqual([expect.objectContaining({ status: 'removed' })]);
  });

  it('drains an unawaited context operation including its outer validation', async () => {
    const gate = deferredJourneyValue<JourneyIdentityFixture>();
    const definition = journey('join.detached-context.v1', context => { void context.identity(); }, { requirements: ['identity-fixtures'] });
    const result = await runJourney(definition, adapter('join-detached', { createIdentity: () => gate.promise }), { ...runOptions('join-detached'), timeoutMs: 10 });
    let joined = false; const completion = joinJourney(result).then(value => { joined = true; return value; });
    await journeyTick(); expect(joined).toBe(false);
    gate.resolve(identity('join-detached'));
    expect((await completion).execution).toEqual({ state: 'joined', pendingOperations: 0 });
  });

  it('never overlaps timed-out cleanup attempts or dependent teardown', async () => {
    const gate = deferredJourneyValue<void>(); let calls = 0, removed = false, databaseRemoved = false;
    const definition = journey('join.cleanup-retry.v1', context => {
      const database = context.owns({ id: 'database', scope: 'journey-test/join-cleanup' }, {
        cleanup: async () => { databaseRemoved = true; }, verifyAbsent: async () => databaseRemoved,
      });
      context.owns({ id: 'child', scope: 'journey-test/join-cleanup' }, {
        cleanup: async () => { calls += 1; await gate.promise; removed = true; },
        verifyAbsent: async () => removed, dependsOn: [database], maximumAttempts: 2, timeoutMs: 10,
      });
    });
    const result = await runJourney(definition, adapter('join-cleanup'), runOptions('join-cleanup'));
    expect(result.status).toBe('cleanupFailed'); expect(result.execution?.state).toBe('pending');
    await journeyTick(); expect(calls).toBe(1); expect(databaseRemoved).toBe(false);
    gate.resolve(undefined); const final = await joinJourney(result);
    expect(calls).toBe(1); expect(databaseRemoved).toBe(true);
    expect(final.status).toBe('cleanupFailed'); expect(final.execution?.state).toBe('joined');
  });

  it('joins a failed final cleanup without claiming resource absence', async () => {
    const gate = deferredJourneyValue<void>(); let dependencyRemoved = false;
    const definition = journey('join.cleanup-unknown.v1', context => {
      const dependency = context.owns({ id: 'dependency', scope: 'journey-test/join-unknown' }, {
        cleanup: async () => { dependencyRemoved = true; }, verifyAbsent: async () => dependencyRemoved,
      });
      context.owns({ id: 'unknown', scope: 'journey-test/join-unknown' }, {
        cleanup: () => gate.promise, verifyAbsent: async () => false, dependsOn: [dependency], maximumAttempts: 1, timeoutMs: 10,
      });
    });
    const result = await runJourney(definition, adapter('join-unknown'), runOptions('join-unknown'));
    expect(dependencyRemoved).toBe(false); gate.resolve(undefined);
    const final = await joinJourney(result);
    expect(final.execution?.state).toBe('joined'); expect(final.status).toBe('cleanupFailed'); expect(dependencyRemoved).toBe(false);
    expect(final.cleanup.map(row => row.status)).toEqual(['failed', 'blocked']);
  });

  it('joins the original timed-out finish once; repeated joins never redispatch', async () => {
    const gate = deferredJourneyValue<readonly []>(); let finishes = 0;
    const result = await runJourney(journey('join.finish.v1', () => {}), adapter('join-finish', {
      finish: () => { finishes += 1; return gate.promise; },
    }), { ...runOptions('join-finish'), timeoutMs: 10 });
    expect(result.status).toBe('failed'); expect(result.execution?.state).toBe('pending');
    expect(joinJourney(result)).toBe(joinJourney(result)); await journeyTick(); expect(finishes).toBe(1);
    gate.resolve([]); const final = await joinJourney(result);
    expect(final.status).toBe('failed'); expect(final.execution?.state).toBe('joined'); expect(finishes).toBe(1);
  });

  it('refuses copied or deserialized completion inputs', async () => {
    const result = await runJourney(journey('join.nominal.v1', () => {}), adapter('join-nominal'), runOptions('join-nominal'));
    await expect(joinJourney({ ...result })).rejects.toThrow('exact process-issued result');
    await expect(joinJourney(JSON.parse(JSON.stringify(result)))).rejects.toThrow('exact process-issued result');
    expect(await joinJourney(result)).toBe(result);
  });

  it('gates escaped browser and assertion callbacks after the run is sealed', async () => {
    const escaped: { browser?: JourneyBrowserContext; assertion?: JourneyAssertion<number> } = {}; let calls = 0;
    const definition = journey('join.escaped.v1', context => { escaped.browser = context.browser(); escaped.assertion = context.expect(1); }, { requirements: ['browser'] });
    const result = await runJourney(definition, adapter('join-escaped', { browser: {
      goto: async () => { calls += 1; }, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
    } }), runOptions('join-escaped'));
    await joinJourney(result); if (!escaped.browser || !escaped.assertion) throw new Error('Escaped fixture missing.');
    await expect(escaped.browser.goto('/')).rejects.toThrow('RETIRED');
    await expect(escaped.assertion.toSatisfy(() => { calls += 1; return true; })).rejects.toThrow('RETIRED');
    expect(calls).toBe(0);
  });

  it('gates escaped fixture public HTTP requests after settlement', async () => {
    const escaped: { client?: JourneyIdentityPublicHttpClient } = {}; let requests = 0;
    const definition = journey('join.http.v1', async context => { escaped.client = await context.publicHttp(await context.identity()); },
      { requirements: ['identity-fixtures', journeyIdentityPublicHttpTransportRequirement] });
    const result = await runJourney(definition, adapter('join-http', { identityPublicHttp: {
      clientForIdentity: async () => ({ apiVersion: journeyIdentityPublicHttpTransportVersion, request: async () => { requests += 1; return { status: 200 }; } }),
      revokeIdentity: async () => {},
    } }), runOptions('join-http'));
    await joinJourney(result); if (!escaped.client) throw new Error('Client missing.');
    await expect(escaped.client.request({ path: '/' })).rejects.toThrow('RETIRED'); expect(requests).toBe(0);
  });

  it('keeps a delayed runAs callback from entering after cancellation', async () => {
    const gate = deferredJourneyValue<void>(); let entered = 0;
    const definition = journey('join.run-as.v1', async context => { await context.as(await context.identity(), () => { entered += 1; }); }, { requirements: ['identity-fixtures'] });
    const result = await runJourney(definition, adapter('join-as', { runAs: async (_identity, use) => { await gate.promise; return use(); } }), { ...runOptions('join-as'), timeoutMs: 10 });
    gate.resolve(undefined); expect((await joinJourney(result)).status).toBe('failed'); expect(entered).toBe(0);
  });

  it('observes late setup rejection while preserving failed outcome', async () => {
    const gate = deferredJourneyValue<ReturnType<typeof lateJourneyEnvironment>>();
    const result = await runJourney(journey('join.reject.v1', () => {}), adapter('join-reject', { begin: () => gate.promise }), { ...runOptions('join-reject'), timeoutMs: 10 });
    gate.reject(new Error('Late synthetic setup rejection.'));
    const final = await joinJourney(result);
    expect(final.status).toBe('failed'); expect(final.execution?.state).toBe('joined');
    expect(final.diagnostics).toContainEqual(expect.objectContaining({ message: 'Late synthetic setup rejection.' }));
  });

  it('does not mistake an expected rejection for semantic failure', async () => {
    const definition = journey('join.expected-reject.v1', async context => { await context.expect(Promise.reject(new Error('Expected.'))).toReject(); });
    const result = await runJourney(definition, adapter('join-expected'), runOptions('join-expected'));
    expect(result.status).toBe('passed'); expect((await joinJourney(result)).execution?.state).toBe('joined');
  });
});


describe('journey retirement between adapter stages', () => {
  it('does not rehydrate a browser action that resolves after cancellation', async () => {
    const gate = deferredJourneyValue<ApplicationCommandIdentity>(); let rehydrations = 0;
    const definition = journey('join.browser-between-stages.v1', async context => {
      await context.browser().action({ by: 'role', role: 'button', name: 'Submit' });
    }, { modes: ['browser'], requirements: ['browser', 'browser-application-actions'] });
    const result = await runJourney(definition, adapter('join-browser-between', { mode: 'browser', browser: {
      goto: async () => {}, click: async () => {}, fill: async () => {}, visible: async () => true, text: async () => '',
      action: () => gate.promise,
      rehydrateAction: async () => { rehydrations += 1; throw new Error('Retired action must not rehydrate.'); },
    } }), { ...runOptions('join-browser-between'), mode: 'browser', timeoutMs: 10 });
    expect(result.execution?.state).toBe('pending');
    gate.resolve({ apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1', command: 'neutral.submit.v1', commandId: 'neutral-submit', idempotencyKey: 'neutral-submit-key' });
    const final = await joinJourney(result);
    expect(final.status).toBe('failed'); expect(rehydrations).toBe(0); expect(final.execution?.state).toBe('joined');
  });

  it('refuses resource registration after application drain seals the cleanup set', async () => {
    const escaped: { context?: JourneyContext } = {}; let describes = 0;
    const result = await runJourney(journey('join.register-after-seal.v1', context => { escaped.context = context; }),
      adapter('join-register-after', { describeOwnedResource: resource => { describes += 1; return describeResource(resource); } }), runOptions('join-register-after'));
    await joinJourney(result); if (!escaped.context) throw new Error('Context missing.');
    const context = escaped.context;
    expect(() => context.owns({ id: 'too-late', scope: 'journey-test/join-register-after' }, {
      cleanup: async () => {}, verifyAbsent: async () => true,
    })).toThrow('RETIRED');
    expect(describes).toBe(0);
  });
});


describe('journey completion survives projection and receiver failures', () => {
  it('retains a pending nominal join while withholding an unsafe step projection', async () => {
    const gate = deferredJourneyValue<void>(); let finishes = 0;
    const result = await runJourney(journey('join.redaction-pending.v1', async context => {
      await context.step('Bearer synthetic-sensitive-step', () => gate.promise);
    }), adapter('join-redaction', { finish: async () => { finishes += 1; return []; } }), { ...runOptions('join-redaction'), timeoutMs: 10 });
    expect(result.execution?.state).toBe('pending'); expect(result.status).toBe('failed');
    expect(JSON.stringify(result)).not.toContain('synthetic-sensitive-step');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_EVIDENCE_REDACTION_FAILED' }));
    let settled = false; const completion = joinJourney(result).then(value => { settled = true; return value; });
    await journeyTick(); expect(settled).toBe(false); expect(finishes).toBe(0);
    gate.resolve(undefined); const final = await completion;
    expect(final.execution?.state).toBe('joined'); expect(final.status).toBe('failed'); expect(finishes).toBe(1);
    expect(JSON.stringify(final)).not.toContain('synthetic-sensitive-step');
  });

  it('rejects unsafe result identity before dispatching setup', async () => {
    let begins = 0;
    await expect(runJourney(journey('join.unsafe-options.v1', () => {}), adapter('join-unsafe', {
      begin: async () => { begins += 1; return lateJourneyEnvironment('join-unsafe'); },
    }), { ...runOptions('join-unsafe'), sourceRevision: 'Bearer synthetic-private-revision' })).rejects.toThrow();
    expect(begins).toBe(0);
  });

  it('preserves the adapter receiver for one method-style finish', async () => {
    const state = { finishes: 0 };
    const owned = defineJourneyAdapter({ ...adapter('join-finish-receiver'), state,
      async finish() { this.state.finishes += 1; return []; },
    });
    const result = await runJourney(journey('join.finish-receiver.v1', () => {}), owned, runOptions('join-finish-receiver'));
    expect(result.status).toBe('passed'); expect(state.finishes).toBe(1); expect((await joinJourney(result)).execution?.state).toBe('joined');
  });
});


it('preserves incomplete cleanup when unsafe resource evidence is withheld', async () => {
  const gate = deferredJourneyValue<void>();
  const result = await runJourney(journey('join.cleanup-redaction.v1', context => {
    context.owns({ id: 'unsafe-description', scope: 'journey-test/join-cleanup-redaction' }, {
      cleanup: () => gate.promise, verifyAbsent: async () => false, timeoutMs: 10, maximumAttempts: 1,
    });
  }), adapter('join-cleanup-redaction', { describeOwnedResource: resource => ({ ...describeResource(resource), summary: 'Bearer synthetic-sensitive-resource' }) }), runOptions('join-cleanup-redaction'));
  expect(result.execution?.state).toBe('pending'); expect(result.status).toBe('cleanupFailed');
  expect(JSON.stringify(result)).not.toContain('synthetic-sensitive-resource');
  gate.resolve(undefined); const final = await joinJourney(result);
  expect(final.execution?.state).toBe('joined'); expect(final.status).toBe('cleanupFailed');
  expect(final.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_CLEANUP_INCOMPLETE' }));
  expect(JSON.stringify(final)).not.toContain('synthetic-sensitive-resource');
});


function unsafeJourneyThrownValue(shape: string, effects: { diagnosticCallbacks: number }): unknown {
  if (shape === 'null-prototype') return Object.create(null);
  if (shape === 'message-getter') {
    return Object.defineProperty(new Error('withheld'), 'message', { get() {
      effects.diagnosticCallbacks += 1; throw new Error('Bearer synthetic-private-getter');
    } });
  }
  if (shape === 'coercion') return { [Symbol.toPrimitive]() {
    effects.diagnosticCallbacks += 1; throw new Error('Bearer synthetic-private-coercion');
  }, toString() { effects.diagnosticCallbacks += 1; return 'Bearer synthetic-private-string'; } };
  const revoked = Proxy.revocable({}, {}); revoked.revoke(); return revoked.proxy;
}

// These are real runner calls, not helper-only projection tests: each failure
// must preserve its original promise and the cleanup/finalization dependency.
describe.each(['setup', 'handler', 'cleanup', 'finalization'] as const)('total thrown diagnostic conversion during %s', stage => {
  it.each(['null-prototype', 'message-getter', 'coercion', 'revoked-proxy'] as const)('retains failed completion for %s', async shape => {
    const runId = `join-throw-${stage}-${shape}`;
    const events: string[] = [], effects = { diagnosticCallbacks: 0 };
    const thrown = unsafeJourneyThrownValue(shape, effects);
    let removed = false, dependencyRemoved = false, attempts = 0;
    const definition = journey(`${runId}.v1`, context => {
      events.push('handler');
      const dependency = context.owns({ id: 'dependency', scope: `journey-test/${runId}` }, {
        cleanup: async () => { events.push('dependency'); dependencyRemoved = true; }, verifyAbsent: async () => dependencyRemoved, maximumAttempts: 1,
      });
      context.owns({ id: 'child', scope: `journey-test/${runId}` }, {
        cleanup: async () => {
          attempts += 1; events.push('child');
          if (stage === 'cleanup') throw thrown;
          removed = true;
        }, verifyAbsent: async () => removed, maximumAttempts: 2, dependsOn: [dependency],
      });
      if (stage === 'handler') throw thrown;
    });
    const result = await runJourney(definition, adapter(runId, {
      begin: async () => { events.push('setup'); if (stage === 'setup') throw thrown; return lateJourneyEnvironment(runId); },
      finish: async () => { events.push('finish'); if (stage === 'finalization') throw thrown; return []; },
    }), runOptions(runId));
    const final = await joinJourney(result);
    expect(final).toBe(result); expect(final.execution).toEqual({ state: 'joined', pendingOperations: 0 });
    expect(final.status).toBe(stage === 'cleanup' ? 'cleanupFailed' : 'failed');
    expect(effects.diagnosticCallbacks).toBe(0); expect(JSON.stringify(final)).not.toContain('synthetic-private');
    if (stage === 'setup') { expect(events).toEqual(['setup']); expect(attempts).toBe(0); }
    else if (stage === 'cleanup') {
      expect(events).toEqual(['setup', 'handler', 'child', 'child', 'finish']);
      expect(final.cleanup.map(row => row.status)).toEqual(['failed', 'blocked']);
      expect(final.cleanup[0]?.diagnostic).toContain('unsafe thrown diagnostic DATA was withheld');
    } else {
      expect(events).toEqual(['setup', 'handler', 'child', 'dependency', 'finish']);
      expect(final.cleanup.map(row => row.status)).toEqual(['removed', 'removed']);
    }
  });
});

it.each(['message-getter', 'coercion'] as const)('joins a late unsafe handler rejection and still cleans owned resources: %s', async shape => {
  const gate = deferredJourneyValue<void>(), effects = { diagnosticCallbacks: 0 };
  let removed = false, finishes = 0;
  const runId = `join-late-throw-${shape}`;
  const result = await runJourney(journey(`${runId}.v1`, async context => {
    context.owns({ id: 'child', scope: `journey-test/${runId}` }, {
      cleanup: async () => { removed = true; }, verifyAbsent: async () => removed,
    });
    await gate.promise;
  }), adapter(runId, { finish: async () => { finishes += 1; return []; } }), { ...runOptions(runId), timeoutMs: 10 });
  const original = JSON.stringify(result); expect(result.execution?.state).toBe('pending'); expect(removed).toBe(false);
  gate.reject(unsafeJourneyThrownValue(shape, effects));
  const final = await joinJourney(result);
  expect(final.status).toBe('failed'); expect(final.execution?.state).toBe('joined');
  expect(removed).toBe(true); expect(finishes).toBe(1); expect(effects.diagnosticCallbacks).toBe(0);
  expect(JSON.stringify(result)).toBe(original); expect(JSON.stringify(final)).not.toContain('synthetic-private');
});

it.each(['setup', 'handler'] as const)('uses captured issued error DATA rather than later metadata accessors: %s', async stage => {
  const runId = `join-issued-error-${stage}`; let reads = 0;
  const error = new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', 'Nominal fixture unavailable.', 'neutral-fixture');
  for (const key of ['code', 'message', 'source']) Object.defineProperty(error, key, { get() { reads += 1; throw new Error('Bearer synthetic-private-metadata'); } });
  const result = await runJourney(journey(`${runId}.v1`, () => { throw error; }), adapter(runId, {
    begin: async () => { if (stage === 'setup') throw error; return lateJourneyEnvironment(runId); },
  }), runOptions(runId));
  expect((await joinJourney(result)).status).toBe(stage === 'setup' ? 'blocked' : 'failed');
  expect(result.diagnostics).toContainEqual({ code: 'JOURNEY_FIXTURE_UNAVAILABLE', message: 'Nominal fixture unavailable.', source: 'neutral-fixture' });
  expect(reads).toBe(0);
});

it.each(['refused', 'not implemented'] as const)('blocks a run whose context.identity() is %s by the adapter', async (refusal) => {
  const runId = `identity-refusal-${refusal.replace(' ', '-')}`;
  const result = await runJourney(journey(`${runId}.v1`, async context => {
    await context.identity({ roles: ['support-lead'] });
  }), refusal === 'refused'
    ? adapter(runId, { createIdentity: async () => { throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', 'No identity provider issues test identities here.', 'identity'); } })
    : withoutIdentityFixtures(adapter(runId)), runOptions(runId));
  const final = await joinJourney(result);
  expect(final.status).toBe('blocked');
  expect(final.diagnostics).toContainEqual(expect.objectContaining({
    code: refusal === 'refused' ? 'JOURNEY_FIXTURE_UNAVAILABLE' : 'JOURNEY_PROVIDER_INCOMPATIBLE',
  }));
});

it('retains context error wrapping and finalization for a noncoercible event rejection', async () => {
  const runId = 'join-event-throw'; let finishes = 0;
  const result = await runJourney(journey(`${runId}.v1`, async context => {
    await context.expectEvent({}, () => true);
  }, { requirements: ['application-events'] }), adapter(runId, {
    waitForEvent: async () => { throw Object.create(null); }, finish: async () => { finishes += 1; return []; },
  }), runOptions(runId));
  expect((await joinJourney(result)).status).toBe('failed'); expect(finishes).toBe(1);
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_ADAPTER_FAILED', message: expect.stringContaining('unsafe thrown diagnostic DATA was withheld') }));
});

it('does not inspect a hostile cancellation reason before preserving the failed completion', async () => {
  let reads = 0, begins = 0;
  const reason = new Proxy({}, { getPrototypeOf() { reads += 1; throw new Error('private'); }, getOwnPropertyDescriptor() { reads += 1; throw new Error('private'); } });
  const signal = new AbortController(); signal.abort(reason);
  const result = await runJourney(journey('join.abort-throw.v1', () => {}), adapter('join-abort-throw', {
    begin: async () => { begins += 1; return lateJourneyEnvironment('join-abort-throw'); },
  }), { ...runOptions('join-abort-throw'), signal: signal.signal });
  expect((await joinJourney(result)).status).toBe('failed'); expect(begins).toBe(0); expect(reads).toBe(0);
});

describe('journey failure kinds each report their own code', () => {
  it('reports a failed assertion as JOURNEY_ASSERTION_FAILED with the step, expected and actual', async () => {
    const runId = 'kind-assertion';
    const result = await runJourney(journey(`${runId}.v1`, async context => {
      await context.step('check the inbox', () => context.expect({ status: 'open' }).toEqual({ status: 'answered' }));
    }), adapter(runId), runOptions(runId));
    expect(result.status).toBe('failed');
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: 'JOURNEY_ASSERTION_FAILED',
      message: expect.stringMatching(/step "check the inbox".*expected \{"status":"answered"\}, actual \{"status":"open"\}/u),
    })]);
    expect(result.diagnostics.map(row => row.code)).not.toContain('JOURNEY_DEPENDENCY_UNRESOLVED');
  });

  it('keeps an adapter error\'s own code and cause under JOURNEY_ADAPTER_FAILED', async () => {
    const runId = 'kind-adapter';
    const result = await runJourney(journey(`${runId}.v1`, async context => {
      await context.expectEvent({}, () => true);
    }, { requirements: ['application-events'] }), adapter(runId, {
      waitForEvent: async () => { throw Object.assign(new Error('locator did not match'), { code: 'LOCATOR_TIMEOUT' }); },
    }), runOptions(runId));
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: 'JOURNEY_ADAPTER_FAILED',
      message: expect.stringContaining('[LOCATOR_TIMEOUT] locator did not match'),
    })]);
  });

  it('keeps a registered journey code carried by an adapter error', async () => {
    const runId = 'kind-adapter-registered';
    const result = await runJourney(journey(`${runId}.v1`, async context => {
      await context.expectEvent({}, () => true);
    }, { requirements: ['application-events'] }), adapter(runId, {
      waitForEvent: async () => { throw new JourneyExecutionError('JOURNEY_ASSERTION_TIMEOUT', 'No event arrived in time.', 'events'); },
    }), runOptions(runId));
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'JOURNEY_ASSERTION_TIMEOUT' })]);
  });

  it('still reports an unresolved dependency as JOURNEY_DEPENDENCY_UNRESOLVED', async () => {
    const runId = 'kind-dependency';
    const result = await runJourney(journey(`${runId}.v1`, async context => {
      await context.reconcileCommand({} as never);
    }), adapter(runId), runOptions(runId));
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_DEPENDENCY_UNRESOLVED' }));
  });

  it('refuses a journey error built with an unregistered code', () => {
    expect(() => new JourneyExecutionError('NOT_A_CODE' as never, 'x')).toThrow(TypeError);
  });
});
