import type { ApplicationRequestIdentityEvidence } from '@archimancy/core';
import {
  admitAgenticWorkspaceRequest,
  authenticateAgenticProfileRequest,
  authenticateOptionalAgenticProfileRequest,
} from '@archimancy/start-agentic/identity-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('postgres', () => ({ default: () => database.query }));
const selected = '9d389c54-4e6e-4e69-995f-c663946cef3e';
const previous = '6a148499-1364-4b95-a4bb-aa996303e9a0';
const expiresAt = '2100-01-01T00:00:00.000Z';

function request(path = '/queries/catalog/snapshot', workspace?: string, signal?: AbortSignal) {
  return new Request(`https://neutral.example.test${path}`, {
    method: path === '/__archimancy/v1/identity/session' ? 'GET' : 'POST',
    ...(signal === undefined ? {} : { signal }),
    headers: { cookie: `ory_kratos_session=neutral${workspace ? `; archimancy_workspace=${workspace}` : ''}` } });
}
function session() {
  return { id: 'session-neutral', active: true, expires_at: expiresAt,
    authentication_methods: [{ method: 'password' }],
    identity: { id: 'subject-neutral', schema_id: 'human', traits: { email: 'human@example.test' } } };
}
beforeEach(() => {
  vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'neutral');
  vi.stubEnv('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'https://identity.example.test');
  vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'https://identity-admin.example.test');
  vi.stubEnv('ARCHIMANCY_ORY_KRATOS_ISSUER', 'https://issuer.example.test');
  vi.stubEnv('ARCHIMANCY_DATABASE_APPLICATION_URL', 'postgres://neutral:neutral@localhost:1/neutral');
  database.query.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(session())));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('selected Ory verified identity association', () => {
  it('runs only after real adapter verification and current workspace lookup, preserving managed facts', async () => {
    const order: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => { order.push('ory'); return Response.json(session()); }));
    database.query.mockImplementation(async () => { order.push('workspace'); return [{ workspace_id: selected,
      owner_principal_id: 'principal:neutral:ory:subject-neutral', membership_role: null }]; });
    const project = vi.fn(async (evidence: ApplicationRequestIdentityEvidence, context: { dependencies: { association: string } }) => {
      order.push('association');
      expect(evidence.principal.roles).toEqual(['authenticated', 'workspace-owner']);
      expect(evidence.trustedContext).toEqual({ issuer: 'https://issuer.example.test', principalScope: selected,
        workspaceId: selected, workspaceRole: 'workspace-owner' });
      expect(evidence.principal).not.toHaveProperty('catalogRevision');
      expect(evidence.principal).not.toHaveProperty('trustedContextDigest');
      expect(Object.isFrozen(evidence.principal.identity)).toBe(true);
      expect(context.dependencies.association).toBe('selected');
      return { attributes: { customerKey: 'neutral-customer' }, expiresAt: '2099-01-01T00:00:00.000Z' };
    });
    const admission = await authenticateAgenticProfileRequest(request(undefined, selected), 'starter', {
      dependencies: { association: 'selected' }, project,
    });
    expect(order).toEqual(['ory', 'workspace', 'association']);
    expect(admission?.principal).toMatchObject({ id: 'principal:neutral:ory:subject-neutral',
      identity: { subject: 'subject-neutral' }, audience: ['neutral'], roles: ['authenticated', 'workspace-owner'],
      attributes: { customerKey: 'neutral-customer' }, expiresAt: '2099-01-01T00:00:00.000Z',
      catalogRevision: 'neutral-catalog-v1', authorityRevision: 'neutral-authority-v1' });
    expect(admission?.trustedContext.workspaceId).toBe(selected);
    expect(admission?.principal.trustedContextDigest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('does not call association for absent, unsupported or provider-rejected optional credentials', async () => {
    const project = vi.fn(async () => ({}));
    const projection = { dependencies: {}, project };
    await expect(authenticateOptionalAgenticProfileRequest(new Request('https://neutral.example.test/'), 'starter', projection))
      .resolves.toEqual({ state: 'absent' });
    await expect(authenticateOptionalAgenticProfileRequest(new Request('https://neutral.example.test/', {
      headers: { authorization: 'Bearer invalid' } }), 'starter', projection)).resolves.toEqual({ state: 'rejected' });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 401 })));
    await expect(authenticateOptionalAgenticProfileRequest(request(), 'starter', projection)).resolves.toEqual({ state: 'rejected' });
    expect(project).not.toHaveBeenCalled(); expect(database.query).not.toHaveBeenCalled();
  });

  it.each(['/queries/catalog/snapshot', '/__archimancy/v1/identity/session', '/__archimancy/v1/commands/operation/progress'])(
    'never catches association failure as authenticated fallback or visitor at %s', async path => {
      const failure = new Error('association unavailable');
      const project = vi.fn(async () => { throw failure; });
      await expect(authenticateOptionalAgenticProfileRequest(request(path), 'starter', { dependencies: {}, project }))
        .rejects.toBe(failure);
      expect(project).toHaveBeenCalledTimes(1);
    });

  it.each(['/queries/catalog/snapshot', '/__archimancy/v1/identity/session', '/__archimancy/v1/commands/operation/progress'])(
    'rejects malformed authority-bearing association output outside all fallback paths at %s', async path => {
      await expect(authenticateOptionalAgenticProfileRequest(request(path), 'starter', {
        dependencies: {}, project: async () => ({ attributes: { associated: true }, roles: ['workspace-owner'] }),
      })).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
    });

  it('retains actual GET-session malformed-selector policy without lending workspace authority to association', async () => {
    const project = vi.fn(async (evidence: ApplicationRequestIdentityEvidence) => {
      expect(evidence.trustedContext).not.toHaveProperty('workspaceId');
      expect(evidence.principal.roles).toEqual(['authenticated']); return { attributes: { associated: true } };
    });
    const result = await authenticateAgenticProfileRequest(request('/__archimancy/v1/identity/session', 'invalid'),
      'starter', { dependencies: {}, project });
    expect(result?.principal.attributes).toEqual({ associated: true });
    expect(project).toHaveBeenCalledTimes(1); expect(database.query).not.toHaveBeenCalled();
  });

  it('joins the actual association promise after abort and then refuses without restoring attributes', async () => {
    const controller = new AbortController();
    let finish: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let settled = false;
    const result = authenticateAgenticProfileRequest(request(undefined, undefined, controller.signal), 'starter', {
      dependencies: {}, project: async () => { entered?.(); await pending; return { attributes: { obsolete: true } }; },
    });
    void result.then(() => { settled = true; }, () => { settled = true; });
    await started; controller.abort(new Error('cancelled'));
    await Promise.resolve(); expect(settled).toBe(false);
    finish?.(); await expect(result).rejects.toThrow('cancelled');
  });

  it('refuses cancellation between kernel completion and the owning admission continuation', async () => {
    const controller = new AbortController();
    const failure = new Error('cancelled at owning continuation');
    await expect(authenticateAgenticProfileRequest(request(undefined, undefined, controller.signal), 'starter', {
      dependencies: {}, project: async () => {
        queueMicrotask(() => queueMicrotask(() => controller.abort(failure)));
        return { attributes: { obsolete: true } };
      },
    })).rejects.toBe(failure);
  });

  it('rechecks expiry after the actual callback settles before issuing canonical admission', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2099-12-31T00:00:00.000Z'));
    await expect(authenticateAgenticProfileRequest(request(), 'starter', {
      dependencies: {}, project: async () => { vi.setSystemTime(new Date('2100-01-02T00:00:00.000Z')); return {}; },
    })).rejects.toThrow('AGENTIC_IDENTITY_PROJECTION_REFUSED');
  });

  it('captures selected application and callback before asynchronous verification', async () => {
    const project = vi.fn(async () => ({ attributes: { selected: true } }));
    const replacement = vi.fn(async () => ({ attributes: { selected: false } }));
    const projection = { dependencies: { selected: true }, project };
    vi.stubGlobal('fetch', vi.fn(async () => {
      projection.project = replacement; vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'changed');
      return Response.json(session());
    }));
    const result = await authenticateAgenticProfileRequest(request(), 'starter', projection);
    expect(result?.principal.audience).toEqual(['neutral']);
    expect(result?.principal.attributes).toEqual({ selected: true });
    expect(project).toHaveBeenCalledTimes(1); expect(replacement).not.toHaveBeenCalled();
  });

  it('keeps trusted receipt-progress policy while withholding workspace association without a lookup', async () => {
    const project = vi.fn(async (evidence: ApplicationRequestIdentityEvidence) => {
      expect(evidence.trustedContext).not.toHaveProperty('workspaceId');
      expect(evidence.principal.roles).toEqual(['authenticated']);
      return {};
    });
    await authenticateAgenticProfileRequest(request('/__archimancy/v1/commands/operation/progress', selected),
      'starter', { dependencies: {}, project });
    expect(database.query).not.toHaveBeenCalled(); expect(project).toHaveBeenCalledTimes(1);
  });

  it('does not turn a session workspace-store failure into a successful association failure', async () => {
    database.query.mockRejectedValue(new Error('membership store unavailable'));
    const failure = new Error('association failed after safe session projection');
    const project = vi.fn(async (evidence: ApplicationRequestIdentityEvidence) => {
      expect(evidence.trustedContext).not.toHaveProperty('workspaceId');
      expect(evidence.principal.roles).toEqual(['authenticated']); throw failure;
    });
    await expect(authenticateAgenticProfileRequest(request('/__archimancy/v1/identity/session', selected),
      'starter', { dependencies: {}, project })).rejects.toBe(failure);
  });

  it('does not invoke association when the current workspace is denied', async () => {
    database.query.mockResolvedValue([]);
    const project = vi.fn(async () => ({}));
    await expect(authenticateAgenticProfileRequest(request(undefined, selected), 'starter', { dependencies: {}, project }))
      .rejects.toMatchObject({ code: 'ARCHIMANCY_WORKSPACE_ACCESS_DENIED' });
    expect(project).not.toHaveBeenCalled();
  });

  it.each([undefined, selected])('does not carry earlier workspace authority into selector %s', async workspace => {
    const original = await authenticateAgenticProfileRequest(request(), 'starter');
    if (!original) throw new Error('neutral verification must succeed');
    const prior = { ...original, principal: { ...original.principal, roles: ['authenticated', 'workspace-owner', 'custom-verified-role'] },
      trustedContext: { ...original.trustedContext, workspaceId: previous, workspaceRole: 'workspace-owner', principalScope: previous } };
    const lookup = vi.fn(async () => ({ workspaceId: selected, role: 'workspace-member' as const }));
    const current = await admitAgenticWorkspaceRequest(request(undefined, workspace), prior, lookup);
    expect(current.principal.roles).toEqual(['authenticated', 'custom-verified-role', ...(workspace ? ['workspace-member'] : [])]);
    expect(current.trustedContext.principalScope).toBe(workspace ?? original.principal.id);
    if (workspace) {
      expect(lookup).toHaveBeenCalledWith({ workspaceId: selected, principalId: original.principal.id });
      expect(current.trustedContext.workspaceId).toBe(selected); expect(current.trustedContext.workspaceRole).toBe('workspace-member');
    } else { expect(lookup).not.toHaveBeenCalled(); expect(current.trustedContext).not.toHaveProperty('workspaceId'); }
    expect(prior.principal.roles).toContain('workspace-owner');
  });
});
