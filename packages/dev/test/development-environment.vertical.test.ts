// typecast-file-boundary: Test doubles intentionally model untyped process, filesystem, and HTTP boundary values.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationPlan, ApplicationSourceProvenance } from '@archimancy/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DevelopmentAgentProvider, DevelopmentEvent } from '../src/agent/index.js';
import { applicationPlanSelectionResolver } from '../src/application-plan-selection.js';
import type { DevelopmentChangePlan } from '../src/contracts.js';
import { DevelopmentCoordinator } from '../src/coordinator.js';
import { openDevelopmentJournal } from '../src/journal.js';
import { createDevelopmentDaemon } from '../src/server.js';
import { renderDevelopmentPortal } from '../src/ui.js';
import { applyDevelopmentChange, developmentContentDigest, undoDevelopmentChange } from '../src/workspace.js';

describe('independent development environment', () => {
  const roots: string[] = [];
  afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

  it('stops once the server closes, without waiting on its unreferenced connection sweeper', async () => {
    const root = await temporaryRoot();
    const daemon = await createDevelopmentDaemon({ projectName: 'neutral', workspaceRoot: root, revision: () => 'r', target: 'local', port: 0, servePortal: false });
    await daemon.start();
    const response = await fetch(`${daemon.origin}/v1/internal/local-operation`, { headers: { authorization: `Bearer ${daemon.sessionToken}`, origin: daemon.origin } });
    expect(response.status).toBe(404);
    await response.text();
    // A process whose only handle is the unreferenced sweeper exits before it fires; a held sweeper models that.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try { await expect(daemon.stop()).resolves.toBeUndefined(); }
    finally { vi.useRealTimers(); }
  });

  it('persists a verified hash-chained SQLite/WAL journal across restart', async () => {
    const root = await temporaryRoot();
    const path = join(root, '.archimancy/dev/journal.sqlite');
    const first = await openDevelopmentJournal(path);
    await first.append('session.started', { sessionId: 'one' });
    await first.append('plan.approved', { planId: 'plan-one' });
    expect(await first.verify()).toEqual({ valid: true, verifiedThrough: 2 });
    first.close();
    const recovered = await openDevelopmentJournal(path);
    expect((await recovered.events()).map(({ kind }) => kind)).toEqual(['session.started', 'plan.approved']);
    expect(await recovered.verify()).toEqual({ valid: true, verifiedThrough: 2 });
    recovered.close();
  });

  it('applies and undoes only reviewed files while preserving unrelated dirty work', async () => {
    const root = await temporaryRoot();
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src/app.ts'), 'old\n');
    await writeFile(join(root, 'src/unrelated.ts'), 'dirty and user-owned\n');
    const applied = await applyDevelopmentChange(root, plan({ path: 'src/app.ts', baseDigest: developmentContentDigest('old\n'), nextText: 'new\n', classification: 'update' }));
    expect(await readFile(join(root, 'src/app.ts'), 'utf8')).toBe('new\n');
    expect(await readFile(join(root, 'src/unrelated.ts'), 'utf8')).toBe('dirty and user-owned\n');
    await undoDevelopmentChange(root, applied);
    expect(await readFile(join(root, 'src/app.ts'), 'utf8')).toBe('old\n');
    expect(await readFile(join(root, 'src/unrelated.ts'), 'utf8')).toBe('dirty and user-owned\n');
  });

  it('fails optimistic concurrency and path/symlink escape attempts closed', async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, 'current.ts'), 'current');
    await expect(applyDevelopmentChange(root, plan({ path: 'current.ts', baseDigest: developmentContentDigest('reviewed'), nextText: 'unsafe', classification: 'update' }))).rejects.toThrow(/reviewed at/u);
    await expect(applyDevelopmentChange(root, plan({ path: '../escape.ts', baseDigest: 'absent', nextText: 'unsafe', classification: 'create' }))).rejects.toThrow(/escapes/u);
    const outside = await temporaryRoot();
    await symlink(outside, join(root, 'outside'));
    await expect(applyDevelopmentChange(root, plan({ path: 'outside/escape.ts', baseDigest: 'absent', nextText: 'unsafe', classification: 'create' }))).rejects.toThrow(/symbolic link/u);
  });

  it('requires scoped approval, persists validation evidence, and recovers undo state', async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, 'app.ts'), 'before\n');
    const path = join(root, '.archimancy/dev/journal.sqlite');
    const journal = await openDevelopmentJournal(path);
    const coordinator = await DevelopmentCoordinator.open({
      workspaceRoot: root,
      projectId: 'proof',
      revision: () => 'revision-one',
      journal,
      validationCommands: { typecheck: { executable: process.execPath, args: ['-e', 'process.stdout.write("validated")'] } },
    });
    const reviewed = { ...plan({ path: 'app.ts', baseDigest: developmentContentDigest('before\n'), nextText: 'after\n', classification: 'update' }), id: 'plan_reviewed', validation: [{ id: 'typecheck', commandClass: 'typecheck' as const, required: true as const, timeoutMs: 5_000 }] };
    await coordinator.propose(reviewed);
    await expect(coordinator.apply(reviewed.id)).rejects.toThrow(/not been approved/u);
    await expect(coordinator.approve(reviewed.id, [], 'developer:one')).rejects.toThrow(/source-mutation/u);
    await coordinator.approve(reviewed.id, ['source-mutation'], 'developer:one');
    await expect(coordinator.apply(reviewed.id)).resolves.toMatchObject({ state: 'complete', evidence: [{ state: 'passed', redactedOutput: 'validated' }] });
    expect(await readFile(join(root, 'app.ts'), 'utf8')).toBe('after\n');
    journal.close();
    const recoveredJournal = await openDevelopmentJournal(path);
    const recovered = await DevelopmentCoordinator.open({ workspaceRoot: root, projectId: 'proof', revision: () => 'revision-one', journal: recoveredJournal });
    await recovered.undo(reviewed.id);
    expect(await readFile(join(root, 'app.ts'), 'utf8')).toBe('before\n');
    expect((await recoveredJournal.events()).map(({ kind }) => kind).slice(-2)).toEqual(['plan.completed', 'plan.undone']);
    recoveredJournal.close();
  });

  it('keeps secret canaries out of attachments, plans, validation evidence, and the durable journal', async () => {
    const canary = 'archimancy-secret-canary-7f5c88e87f13';
    const root = await temporaryRoot();
    await writeFile(join(root, 'app.ts'), 'before\n');
    const path = join(root, '.archimancy/dev/journal.sqlite');
    const journal = await openDevelopmentJournal(path);
    const coordinator = await DevelopmentCoordinator.open({
      workspaceRoot: root,
      projectId: 'secret-proof',
      revision: () => 'revision-one',
      journal,
      knownSecretValues: [canary],
      validationCommands: {
        typecheck: {
          executable: process.execPath,
          args: ['-e', `process.stdout.write(${JSON.stringify(canary)})`],
        },
      },
    });
    const attachment = await coordinator.admitSelection({
      id: 'selection_secret_proof',
      capturedAtRevision: 'revision-one',
      route: { pathname: '/app', searchKeys: [] },
      element: { role: 'button', boundedText: `Create ${canary}` },
      text: { boundedValue: `Visible ${canary}`, redaction: 'partial' },
      sourceHints: [],
    });
    expect(JSON.stringify(attachment)).not.toContain(canary);
    expect(JSON.stringify(attachment)).toContain('[REDACTED]');

    await expect(coordinator.propose({
      ...plan({
        path: 'app.ts',
        baseDigest: developmentContentDigest('before\n'),
        nextText: `export const credential = ${JSON.stringify(canary)};\n`,
        classification: 'update',
      }),
      id: 'plan_secret_rejected',
    })).rejects.toThrow(/known secret value/u);

    const reviewed = {
      ...plan({
        path: 'app.ts',
        baseDigest: developmentContentDigest('before\n'),
        nextText: 'after\n',
        classification: 'update',
      }),
      id: 'plan_secret_validation',
      validation: [{ id: 'typecheck', commandClass: 'typecheck' as const, required: true as const, timeoutMs: 5_000 }],
    };
    await coordinator.propose(reviewed);
    await coordinator.approve(reviewed.id, ['source-mutation'], 'developer:one');
    const outcome = await coordinator.apply(reviewed.id);
    expect(JSON.stringify(outcome)).not.toContain(canary);
    expect(outcome.evidence[0]?.redactedOutput).toBe('[REDACTED]');
    expect(JSON.stringify(await journal.events())).not.toContain(canary);
    journal.close();
  });

  it('resolves an opaque graph identity into revision-bound source, operation, and plan context', async () => {
    const root = await temporaryRoot();
    const journal = await openDevelopmentJournal(join(root, '.archimancy/dev/journal.sqlite'));
    const provenance = {
      apiVersion: 'archimancy.provenance/v1alpha1' as const,
      id: 'source:documents',
      origin: 'authored' as const,
      module: 'src/features/documents/model.ts',
      symbol: 'DocumentList',
      location: { file: 'src/features/documents/model.ts', line: 41, column: 5 },
    };
    const plan = applicationPlanFixture(provenance);
    const coordinator = await DevelopmentCoordinator.open({
      workspaceRoot: root,
      projectId: 'agentic-start',
      revision: () => 'sha256:revision',
      journal,
      selectionResolver: applicationPlanSelectionResolver({ currentPlan: () => plan }),
    });

    await coordinator.admitSelection({
      id: 'selection_documents_view',
      capturedAtRevision: 'sha256:revision',
      route: { pathname: '/app/documents', searchKeys: [] },
      element: { role: 'main', boundedText: 'Documents' },
      sourceHints: [{ provenanceId: 'query.document-list', confidence: 'exact' }],
    });

    const attachments = coordinator.context().attachments;
    expect(attachments.map(({ class: attachmentClass }) => attachmentClass)).toEqual([
      'visualSelection',
      'source',
      'graphNode',
      'operation',
      'applicationPlanNode',
      'applicationPlanNode',
      'applicationPlanNode',
      'applicationPlanNode',
    ]);
    expect(attachments.every(({ capturedAtRevision }) => capturedAtRevision === 'sha256:revision')).toBe(true);
    expect(attachments.find(({ class: attachmentClass }) => attachmentClass === 'source')).toMatchObject({
      resolution: 'exact',
      payload: { provenance: { module: 'src/features/documents/model.ts', symbol: 'DocumentList' } },
    });
    expect(JSON.stringify(attachments)).not.toContain(root);
    journal.close();
  });

  it('renders the independent recovery portal without generated-application code', () => {
    const html = renderDevelopmentPortal({ projectName: 'proof', revision: 'sha256:revision', target: 'local', scriptNonce: 'test-nonce' });
    expect(html).toContain('Archimancy Builder');
    expect(html).toContain('The portal remains available when the application cannot compile or start.');
    expect(html).toContain('PROVIDER GUARANTEES');
    expect(html).toContain('SCHEDULES AND DATASETS');
    expect(html).toContain('real-account qualification required');
    expect(html).toContain('What outcome do you want?');
    expect(html).toContain('Approve exact scopes');
    expect(html).toContain('archimancy dev --agent');
    expect(html).toContain('aria-label="Builder workflow"');
    for (const surface of ['Conversation', 'Plan', 'Changes', 'Preview', 'Evidence']) {
      expect(html).toContain(`>${surface}</a>`);
    }
  });

  it.skipIf(process.env.ARCHIMANCY_DEV_LIVE !== '1')('keeps health and recovery state available independently of an application failure', async () => {
    const root = await temporaryRoot();
    await mkdir(join(root, 'src/features/documents'), { recursive: true });
    await writeFile(
      join(root, 'src/features/documents/model.ts'),
      'export const DocumentList = true;\n',
    );
    const applicationOrigin = 'http://127.0.0.1:3010';
    let revision = 'sha256:revision';
    let applicationState: 'ready' | 'failed' = 'ready';
    const plan = applicationPlanFixture({
      apiVersion: 'archimancy.provenance/v1alpha1',
      id: 'source:documents-live',
      origin: 'authored',
      module: 'src/features/documents/model.ts',
      symbol: 'DocumentList',
      location: {
        file: 'src/features/documents/model.ts',
        line: 1,
        column: 14,
      },
    });
    const journalPath = join(root, '.archimancy/dev/journal.sqlite');
    const daemon = await createDevelopmentDaemon({
      projectName: 'proof',
      workspaceRoot: root,
      revision: () => revision,
      target: 'local',
      port: 0,
      journalPath,
      allowedOrigins: [applicationOrigin],
      selectionResolver: applicationPlanSelectionResolver({ currentPlan: () => plan }),
      state: async () => ({
        application: applicationState === 'ready'
          ? { state: 'ready', message: 'Application compiled and started.' }
          : { state: 'failed', message: 'Typecheck failed.' },
        runtime: { state: 'ready', message: 'Providers healthy.' },
      }),
    });
    await daemon.start();
    try {
      expect(await fetch(`${daemon.origin}/v1/health`).then((response) => response.json())).toMatchObject({ ready: true, applicationIndependent: true });
      const state = await fetch(`${daemon.origin}/v1/state`, { headers: { authorization: `Bearer ${daemon.sessionToken}`, origin: daemon.origin } }).then((response) => response.json());
      expect(state).toMatchObject({ application: { state: 'ready' }, runtime: { state: 'ready' }, journal: { valid: true } });
      expect((await fetch(`${daemon.origin}/v1/state`, { headers: { authorization: 'Bearer invalid' } })).status).toBe(403);
      const preflight = await fetch(`${daemon.origin}/v1/selections`, { method: 'OPTIONS', headers: { origin: applicationOrigin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-archimancy-bridge, x-archimancy-bridge-nonce' } });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(applicationOrigin);
      const bridgeContext = await fetch(`${daemon.origin}/v1/bridge-context`, {
        headers: {
          origin: applicationOrigin,
          'x-archimancy-bridge': daemon.bridgeToken,
          'x-archimancy-bridge-nonce': 'nonce_for_context_001',
        },
      });
      expect(bridgeContext.status).toBe(200);
      expect(await bridgeContext.json()).toEqual({ projectId: 'proof', revision: 'sha256:revision' });
      const selection = await fetch(`${daemon.origin}/v1/selections`, { method: 'POST', headers: { origin: applicationOrigin, 'content-type': 'application/json', 'x-archimancy-bridge': daemon.bridgeToken, 'x-archimancy-bridge-nonce': 'nonce_for_selection_001' }, body: JSON.stringify({ id: 'selection_one_001', capturedAtRevision: 'sha256:revision', route: { pathname: '/app/documents', searchKeys: [] }, element: { role: 'main', boundedText: 'Documents' }, sourceHints: [{ provenanceId: 'query.document-list', confidence: 'exact' }] }) });
      expect(selection.status).toBe(201);
      expect(selection.headers.get('access-control-allow-origin')).toBe(applicationOrigin);
      expect(daemon.coordinator.snapshot().attachments).toHaveLength(8);
      const attachmentIds = (daemon.coordinator.snapshot().attachments as readonly { readonly id: string }[]).map(({ id }) => id);
      const portalHeaders = {
        authorization: `Bearer ${daemon.sessionToken}`,
        origin: daemon.origin,
        'content-type': 'application/json',
        'x-archimancy-csrf': '1',
      };
      expect((await fetch(`${daemon.origin}/v1/referents`, {
        method: 'POST',
        headers: portalHeaders,
        body: JSON.stringify({
          id: 'referent_documents_selection',
          label: 'the Documents surface',
          attachmentIds,
          resolution: 'exact',
        }),
      })).status).toBe(201);
      applicationState = 'failed';
      expect(await fetch(`${daemon.origin}/v1/state`, {
        headers: { authorization: `Bearer ${daemon.sessionToken}`, origin: daemon.origin },
      }).then((response) => response.json())).toMatchObject({
        application: { state: 'failed' },
        runtime: { state: 'ready' },
        development: {
          attachments: expect.arrayContaining([
            expect.objectContaining({ class: 'source', resolution: 'exact' }),
            expect.objectContaining({ class: 'applicationPlanNode', resolution: 'exact' }),
          ]),
          referents: [expect.objectContaining({ id: 'referent_documents_selection' })],
        },
      });
      revision = 'sha256:next-revision';
      const staleSelection = await fetch(`${daemon.origin}/v1/selections`, { method: 'POST', headers: { origin: applicationOrigin, 'content-type': 'application/json', 'x-archimancy-bridge': daemon.bridgeToken, 'x-archimancy-bridge-nonce': 'nonce_for_selection_002' }, body: JSON.stringify({ id: 'selection_stale_001', capturedAtRevision: 'sha256:revision', route: { pathname: '/app', searchKeys: [] }, sourceHints: [] }) });
      expect(staleSelection.status).toBe(422);
    } finally { await daemon.stop(); }
    const recovered = await createDevelopmentDaemon({
      projectName: 'proof',
      workspaceRoot: root,
      revision: () => revision,
      target: 'local',
      port: 0,
      journalPath,
      selectionResolver: applicationPlanSelectionResolver({ currentPlan: () => plan }),
      state: async () => ({
        application: { state: 'ready', message: 'Application repaired.' },
        runtime: { state: 'ready', message: 'Providers healthy.' },
      }),
    });
    expect(recovered.coordinator.snapshot()).toMatchObject({
      attachments: expect.arrayContaining([
        expect.objectContaining({ class: 'visualSelection' }),
        expect.objectContaining({ class: 'source' }),
        expect.objectContaining({ class: 'graphNode' }),
        expect.objectContaining({ class: 'operation' }),
      ]),
      referents: [expect.objectContaining({ id: 'referent_documents_selection' })],
    });
    await recovered.start();
    await recovered.stop();
  });

  it.skipIf(process.env.ARCHIMANCY_DEV_LIVE !== '1')('brokers a reviewed agent proposal through apply, undo, and daemon recovery', async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, 'app.ts'), 'before\n');
    const proposed = { ...plan({ path: 'app.ts', baseDigest: developmentContentDigest('before\n'), nextText: 'after\n', classification: 'update' }), id: 'plan_agent_review' };
    let restoreCount = 0;
    const provider = (): DevelopmentAgentProvider => ({
      async startSession() { return { id: 'session_reviewed', provider: 'proof', createdAt: '2026-08-20T00:00:00.000Z' }; },
      inspect: () => events({ type: 'message', text: 'Inspection only.' }),
      propose: () => events({ type: 'plan', plan: proposed }),
      continue: () => events({ type: 'message', text: 'Continued.' }),
      async cancel(input) { return { sessionId: input.sessionId, turnId: input.turnId, state: 'cancelled' }; },
      async close() {},
      async restoreSession(session) { restoreCount += 1; return session; },
    });
    const journalPath = join(root, '.archimancy/dev/journal.sqlite');
    const daemon = await createDevelopmentDaemon({ projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local', port: 0, journalPath, agentProvider: provider() });
    await daemon.start();
    const headers = { authorization: `Bearer ${daemon.sessionToken}`, origin: daemon.origin, 'content-type': 'application/json', 'x-archimancy-csrf': '1' };
    try {
      const started = await fetch(`${daemon.origin}/v1/agent/sessions`, { method: 'POST', headers, body: '{}' }).then((response) => response.json()) as { readonly session: { readonly id: string } };
      const turn = await fetch(`${daemon.origin}/v1/agent/sessions/${started.session.id}/turns`, { method: 'POST', headers, body: JSON.stringify({ kind: 'propose', request: 'Update the application.' }) });
      expect(turn.status).toBe(200);
      expect(await turn.text()).toContain('plan_agent_review');
      expect(daemon.coordinator.snapshot().plans).toEqual([expect.objectContaining({ id: 'plan_agent_review', requiredApprovals: ['source-mutation'] })]);
      expect((await fetch(`${daemon.origin}/v1/plans/plan_agent_review/approve`, { method: 'POST', headers, body: JSON.stringify({ classes: ['source-mutation'], principal: 'developer:test' }) })).status).toBe(200);
      expect((await fetch(`${daemon.origin}/v1/plans/plan_agent_review/apply`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
      expect(await readFile(join(root, 'app.ts'), 'utf8')).toBe('after\n');
      expect((await fetch(`${daemon.origin}/v1/plans/plan_agent_review/undo`, { method: 'POST', headers, body: '{}' })).status).toBe(200);
      expect(await readFile(join(root, 'app.ts'), 'utf8')).toBe('before\n');
    } finally { await daemon.stop(); }
    const recovered = await createDevelopmentDaemon({ projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local', port: 0, journalPath, agentProvider: provider() });
    expect(restoreCount).toBe(1);
    await recovered.start();
    await recovered.stop();
  });

  it('keeps local-operation admission on the authenticated loopback API without accepting caller authority', async () => {
    const root = await temporaryRoot();
    let admissions = 0;
    const admission = {
      apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1' as const,
      operationId: 'development', revision: 1, phase: 'blocked' as const,
      code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF',
    };
    let executions = 0;
    const privateController = {
      async admit() { admissions += 1; return admission; },
      async status() { return admissions ? admission : undefined; },
      async executeFresh() { executions += 1; return admission; },
    };
    const daemon = await createDevelopmentDaemon({
      projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local',
      port: 0, servePortal: false,
      localOperation: privateController,
    });
    await daemon.start();
    const headers = {
      authorization: `Bearer ${daemon.sessionToken}`, origin: daemon.origin,
      'x-archimancy-csrf': '1', 'content-type': 'application/json',
    };
    try {
      expect((await fetch(daemon.origin, { headers })).status).toBe(404);
      expect((await fetch(`${daemon.origin}/v1/internal/local-operation/admit`, {
        method: 'POST', headers: { ...headers, authorization: 'Bearer forged' },
        body: JSON.stringify({ operationId: 'forged', plan: { ready: true }, epoch: 99 }),
      })).status).toBe(403);
      expect((await fetch(`${daemon.origin}/v1/internal/local-operation/admit`, {
        method: 'POST', headers: { ...headers, 'x-archimancy-csrf': '0' },
        body: JSON.stringify({ operationId: 'forged', plan: { ready: true }, epoch: 99 }),
      })).status).toBe(403);
      const forged = await fetch(`${daemon.origin}/v1/internal/local-operation/admit`, {
        method: 'POST', headers,
        body: JSON.stringify({ operationId: 'forged', plan: { ready: true }, epoch: 99 }),
      });
      expect(forged.status).toBe(400);
      const admitted = await fetch(`${daemon.origin}/v1/internal/local-operation/admit`, {
        method: 'POST', headers, body: '{}',
      });
      expect(admitted.status).toBe(200);
      expect(await admitted.json()).toEqual({ admission });
      expect(admissions).toBe(1);
      expect(await fetch(`${daemon.origin}/v1/internal/local-operation`, { headers })
        .then(response => response.json())).toEqual({ admission });
      for (const path of ['execute', 'execute-fresh']) {
        expect((await fetch(`${daemon.origin}/v1/internal/local-operation/${path}`, {
          method: 'POST', headers, body: '{}',
        })).status).toBe(404);
      }
      expect(executions).toBe(0);
    } finally { await daemon.stop(); }
  });

  it('bounds shutdown when a client leaves a keep-alive connection open', async () => {
    const root = await temporaryRoot();
    const daemon = await createDevelopmentDaemon({
      projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local', port: 0,
    });
    await daemon.start();
    const url = new URL(daemon.origin);
    const socket = connect(Number(url.port), url.hostname);
    await new Promise<void>((resolveConnection, rejectConnection) => {
      socket.once('connect', resolveConnection);
      socket.once('error', rejectConnection);
    });
    const closed = new Promise<void>((resolveClose) => socket.once('close', () => resolveClose()));
    const response = new Promise<void>((resolveResponse, rejectResponse) => {
      socket.once('data', () => resolveResponse());
      socket.once('error', rejectResponse);
    });
    socket.write('GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n');
    await response;
    const startedAt = Date.now();
    await daemon.stop();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    await closed;
    expect(socket.destroyed).toBe(true);
  });

  it('drains an admitted request before retiring its provider and journal', async () => {
    const root = await temporaryRoot();
    let admitState!: () => void;
    let releaseState!: () => void;
    const stateAdmitted = new Promise<void>((resolveAdmitted) => { admitState = resolveAdmitted; });
    const stateReleased = new Promise<void>((resolveReleased) => { releaseState = resolveReleased; });
    const phases: string[] = [];
    let providerStops = 0;
    const provider = proofAgentProvider(async () => { providerStops += 1; phases.push('provider-retired'); });
    const daemon = await createDevelopmentDaemon({
      projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local', port: 0,
      agentProvider: provider,
      state: async () => {
        admitState();
        await stateReleased;
        phases.push('state-effect-complete');
        return {
          application: { state: 'ready', message: 'Application request completed.' },
          runtime: { state: 'ready', message: 'Runtime request completed.' },
        };
      },
    });
    await daemon.start();
    const stateResponse = fetch(`${daemon.origin}/v1/state`, {
      headers: { authorization: `Bearer ${daemon.sessionToken}`, origin: daemon.origin },
    });
    await stateAdmitted;
    let stopped = false;
    const stop = daemon.stop().then(() => { stopped = true; });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 350));
    expect(stopped).toBe(false);
    expect(providerStops).toBe(0);
    await daemon.journal.append('shutdown.probe', { active: true });
    expect(await daemon.journal.verify()).toMatchObject({ valid: true });
    releaseState();
    expect((await stateResponse).status).toBe(200);
    await stop;
    expect(providerStops).toBe(1);
    expect(phases).toEqual(['state-effect-complete', 'provider-retired']);
  });

  it('surfaces a provider retirement failure instead of reporting successful shutdown', async () => {
    const root = await temporaryRoot();
    const daemon = await createDevelopmentDaemon({
      projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local', port: 0,
      agentProvider: proofAgentProvider(async () => { throw new Error('provider retirement failed'); }),
    });
    await daemon.start();
    await expect(daemon.stop()).rejects.toThrow('provider retirement failed');
  });

  it('does not retire provider or journal when a disconnected client leaves an admitted effect running', async () => {
    const root = await temporaryRoot();
    let admitState!: () => void;
    let releaseState!: () => void;
    const stateAdmitted = new Promise<void>((resolveAdmitted) => { admitState = resolveAdmitted; });
    const stateReleased = new Promise<void>((resolveReleased) => { releaseState = resolveReleased; });
    const phases: string[] = [];
    let providerStops = 0;
    const daemon = await createDevelopmentDaemon({
      projectName: 'proof', workspaceRoot: root, revision: 'sha256:revision', target: 'local', port: 0,
      agentProvider: proofAgentProvider(async () => { providerStops += 1; phases.push('provider-retired'); }),
      state: async () => {
        admitState();
        await stateReleased;
        phases.push('state-effect-complete');
        return {
          application: { state: 'ready', message: 'Disconnected request completed.' },
          runtime: { state: 'ready', message: 'Runtime request completed.' },
        };
      },
    });
    await daemon.start();
    const url = new URL(daemon.origin);
    const socket = connect(Number(url.port), url.hostname);
    await new Promise<void>((resolveConnection, rejectConnection) => {
      socket.once('connect', resolveConnection);
      socket.once('error', rejectConnection);
    });
    socket.write([
      'GET /v1/state HTTP/1.1',
      `Host: ${url.host}`,
      `Authorization: Bearer ${daemon.sessionToken}`,
      `Origin: ${daemon.origin}`,
      'Connection: keep-alive',
      '',
      '',
    ].join('\r\n'));
    await stateAdmitted;
    socket.destroy();
    let stopped = false;
    const stop = daemon.stop().then(() => { stopped = true; });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    expect(stopped).toBe(false);
    expect(providerStops).toBe(0);
    await daemon.journal.append('shutdown.disconnected-client-probe', { active: true });
    releaseState();
    await stop;
    expect(providerStops).toBe(1);
    expect(phases).toEqual(['state-effect-complete', 'provider-retired']);
    await expect(daemon.journal.append('shutdown.after-retirement', {})).rejects.toThrow();
    await expect(daemon.stop()).resolves.toBeUndefined();
  });

  async function temporaryRoot(): Promise<string> { const root = await mkdtemp(join(tmpdir(), 'archimancy-dev-')); roots.push(root); return root; }
});

async function* events(event: DevelopmentEvent): AsyncIterable<DevelopmentEvent> { yield event; }

function proofAgentProvider(stop: () => Promise<void>): DevelopmentAgentProvider {
  return {
    async startSession() { return { id: 'session_shutdown', provider: 'proof', createdAt: '2026-10-02T00:00:00.000Z' }; },
    inspect: () => events({ type: 'message', text: 'Inspection only.' }),
    propose: () => events({ type: 'message', text: 'Proposal only.' }),
    continue: () => events({ type: 'message', text: 'Continued.' }),
    async cancel(input) { return { sessionId: input.sessionId, turnId: input.turnId, state: 'cancelled' }; },
    async close() {},
    stop,
  };
}

function plan(file: DevelopmentChangePlan['files'][number]): DevelopmentChangePlan {
  return { id: 'plan-one', summary: 'Update one file', requestedOutcome: 'proof', contextReferents: [], files: [file], graphChanges: [], schemaChanges: [], authorityChanges: [], infrastructureChanges: [], dependencies: [], risks: [], validation: [], rollbackBoundary: { kind: 'agent-owned-hunks', files: [file.path] } };
}

function applicationPlanFixture(provenance: ApplicationSourceProvenance): ApplicationPlan {
  const identity = {
    apiVersion: 'archimancy.foundation/v1alpha1' as const,
    kind: 'graph-node' as const,
    id: 'archimancy://agentic-start/graph-node/query-document-list' as const,
    application: 'agentic-start',
    semanticKey: 'query.document-list',
  };
  return {
    schemaVersion: 'archimancy.applicationPlan/v1alpha1' as const,
    sourceGraphVersion: 'archimancy.appGraph/v1alpha1' as const,
    application: { ...identity, kind: 'application' as const, id: 'archimancy://agentic-start/application/root' as const },
    target: {
      apiVersion: 'archimancy.target/v1alpha1' as const,
      identity: { ...identity, kind: 'target' as const, id: 'archimancy://agentic-start/target/local' as const },
      target: 'local' as const,
      profile: 'starter',
      lifecycleAuthority: 'local-supervisor' as const,
      attributes: {},
    },
    generatedAt: '2026-08-27T00:00:00.000Z',
    sourceDigest: 'sha256:source',
    identities: [identity],
    semantic: {
      nodes: [{ id: identity.id, graphNodeId: 'query.document-list', kind: 'query', name: 'DocumentList', stability: 'stable' as const, fact: 'declared' as const, provenance: [provenance] }],
      edges: [],
      executions: [{ id: 'execution:document-list', identity: identity.id, graphNodeId: 'query.document-list', kind: 'query', scalingBoundary: 'replicated' as const, fact: 'declared' as const, provenance: [provenance] }],
      authority: [], dataFlows: [], state: [], exposures: [], observability: [], runtimeAccess: [],
    },
    resolution: {
      capabilities: [{ id: 'resolution:database', requirementId: 'database', consumer: identity.id, capability: { interface: 'TransactionalDatabase' }, maturity: 'stable' as const, disposition: 'supported' as const, guarantees: [], gaps: [], externalResponsibilities: [], fact: 'resolved' as const, provenance: [provenance] }],
    },
    physical: {
      nodes: [{ id: identity.id, deploymentNodeId: 'postgres', kind: 'database', provider: { interface: 'TransactionalDatabase', implementation: 'postgres', version: '1' }, scope: { connectionDigest: 'sha256:connection' }, lifecycle: { ownership: 'application' as const, intent: 'create' as const }, outputs: [], fact: 'planned' as const, provenance: [provenance] }],
      edges: [], nativePlans: [],
    },
    diagnostics: [], estimates: [], evidence: [],
  };
}
