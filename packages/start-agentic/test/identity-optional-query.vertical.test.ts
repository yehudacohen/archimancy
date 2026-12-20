import { authenticateOptionalAgenticStarterRequest } from '@archimancy/start-agentic/identity-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());
describe('Starter optional query identity', () => {
  it('admits absent and signed-out requests without identity or workspace bootstrap', async () => {
    const bootstrap = vi.fn(async () => { throw new Error('must not bootstrap'); });
    const lookup = vi.fn(async () => { throw new Error('must not read workspace'); });
    expect(await authenticateOptionalAgenticStarterRequest(new Request('http://example.test/catalog'), { bootstrap, lookup })).toEqual({ state: 'absent' });
    expect(await authenticateOptionalAgenticStarterRequest(new Request('http://example.test/catalog', {
      headers: { cookie: 'archimancy_starter_signed_out=1; archimancy_workspace=ignored' },
    }), { bootstrap, lookup })).toEqual({ state: 'absent' });
    expect(bootstrap).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });
  it('never downgrades an explicit credential to a visitor', async () => {
    expect(await authenticateOptionalAgenticStarterRequest(new Request('http://example.test/catalog', {
      headers: { authorization: 'Bearer invalid', cookie: 'archimancy_starter_signed_out=1' },
    }))).toEqual({ state: 'rejected' });
  });
  it('retains selected-workspace authentication and fails closed when its authority is unavailable', async () => {
    vi.stubEnv('ARCHIMANCY_APPLICATION_NAME', 'query-fixture');
    const workspaceId = '9d389c54-4e6e-4e69-995f-c663946cef3e';
    const request = new Request('http://example.test/catalog', { headers: { cookie: `archimancy_workspace=${workspaceId}` } });
    const result = await authenticateOptionalAgenticStarterRequest(request, {
      lookup: async () => ({ workspaceId, role: 'workspace-member' }),
    });
    expect(result).toMatchObject({ state: 'authenticated', admission: { trustedContext: { workspaceId } } });
    await expect(authenticateOptionalAgenticStarterRequest(request, { lookup: async () => undefined })).rejects.toThrow();
    await expect(authenticateOptionalAgenticStarterRequest(request, { lookup: async () => { throw new Error('authority unavailable'); } })).rejects.toThrow('authority unavailable');
  });
});
