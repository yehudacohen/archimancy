import { applicationIdentityHttpProtocol } from '@archimancy/identity/client';
import { ApplicationIdentityProvider } from '@archimancy/react/identity';
import {
  AgenticAccountSession,
  AgenticAccountSettings,
  AgenticIdentityFlow,
  AgenticStartOnboarding,
  clearAgenticWorkspaceSelection,
  readAgenticWorkspaceSelection,
  selectAgenticWorkspace,
} from '@archimancy/start-agentic/react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Agentic Start onboarding', () => {
  it('renders a neutral loading state instead of an inert password-only form before flow initialization', () => {
    const html = renderToStaticMarkup(createElement(
      ApplicationIdentityProvider,
      {
        initialSession: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'session',
          authenticated: false,
          assurance: [],
        },
      },
      createElement(AgenticAccountSession),
    ));

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading sign-in options');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('Password');
    expect(html).not.toContain('disabled=""');
  });

  it('owns provider-neutral account security without generated provider plumbing', () => {
    const html = renderToStaticMarkup(createElement(AgenticAccountSettings));

    expect(html).toContain('Provider-neutral identity');
    expect(html).toContain('Account security');
    expect(html).toContain('agentic-account-settings');
    expect(html).toContain('Signed in as');
    expect(html).toContain('Multi-factor authentication');
    expect(html).toContain('Verification and recovery');
    expect(html).not.toContain('account-recovery-email');
    expect(html).not.toContain('<main');
    expect(html).not.toContain('Ory');
  });

  it('shows a human-friendly label in AgenticAccountSession and hides opaque UUID subjects', () => {
    const uuid = '2600b694-1234-4567-89ab-0123456789ab';
    const basePrincipal = {
      id: 'principal-1',
      kind: 'human' as const,
      authenticationMethod: 'password',
      audience: ['research'],
      admittedAt: '2026-12-27T00:00:00.000Z',
    };

    const withUuidOnly = renderToStaticMarkup(createElement(
      ApplicationIdentityProvider,
      {
        initialSession: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'session',
          authenticated: true,
          assurance: [],
          principal: {
            ...basePrincipal,
            identity: { id: uuid, kind: 'human', issuer: 'https://identity.example.test', subject: uuid },
          },
        },
      },
      createElement(AgenticAccountSession),
    ));
    expect(withUuidOnly).toContain('Signed in');
    expect(withUuidOnly).not.toContain('Signed in as');
    expect(withUuidOnly).not.toContain(uuid);

    const withDisplayName = renderToStaticMarkup(createElement(
      ApplicationIdentityProvider,
      {
        initialSession: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'session',
          authenticated: true,
          assurance: [],
          principal: Object.assign(
            {
              ...basePrincipal,
              identity: { id: uuid, kind: 'human' as const, issuer: 'https://identity.example.test', subject: uuid },
            },
            { displayName: 'alice@example.test' },
          ),
        },
      },
      createElement(AgenticAccountSession),
    ));
    expect(withDisplayName).toContain('Signed in as');
    expect(withDisplayName).toContain('alice@example.test');
    expect(withDisplayName).not.toContain(uuid);

    const withReadableSubject = renderToStaticMarkup(createElement(
      ApplicationIdentityProvider,
      {
        initialSession: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'session',
          authenticated: true,
          assurance: [],
          principal: {
            ...basePrincipal,
            identity: { id: 'local-1', kind: 'human', issuer: 'https://identity.example.test', subject: 'local-developer' },
          },
        },
      },
      createElement(AgenticAccountSession),
    ));
    expect(withReadableSubject).toContain('Signed in as');
    expect(withReadableSubject).toContain('local-developer');
  });

  it('renders email step, code step, and polite disabled copy in AgenticIdentityFlow', () => {
    const disabledHtml = renderToStaticMarkup(createElement(
      ApplicationIdentityProvider,
      {
        initialSession: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'session',
          authenticated: false,
          assurance: [],
          capabilities: {
            workspaceAdministration: false,
            applicationOperations: false,
            workspaceSelection: 'none',
            recovery: false,
            verification: false,
          },
        },
      },
      createElement(AgenticIdentityFlow, { kind: 'recover' }),
    ));
    expect(disabledHtml).toContain('Password recovery is not currently available for this site.');
    expect(disabledHtml).not.toContain('courier');
    expect(disabledHtml).not.toContain('recover-email');

    const codeStepHtml = renderToStaticMarkup(createElement(
      ApplicationIdentityProvider,
      {
        initialSession: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'session',
          authenticated: false,
          assurance: [],
          capabilities: {
            workspaceAdministration: false,
            applicationOperations: false,
            workspaceSelection: 'none',
            recovery: true,
            verification: true,
          },
        },
      },
      createElement(AgenticIdentityFlow, {
        kind: 'verify',
        initialFlow: {
          protocol: applicationIdentityHttpProtocol,
          kind: 'flow',
          id: 'verify~flow-1',
          flowKind: 'verify',
          state: 'active',
          allowedTransitions: ['code', 'link'],
          issuedAt: '2026-12-27T00:00:00.000Z',
          expiresAt: '2026-12-27T00:10:00.000Z',
          fields: [{ key: 'code', kind: 'code', type: 'text', required: true, label: 'Verification code' }],
        },
      }),
    ));
    expect(codeStepHtml).toContain('verify-code');
    expect(codeStepHtml).toContain('One-time code');
    expect(codeStepHtml).toContain('Verify code');
  });

  it('makes the credential-free boundary and progressive next steps explicit', () => {
    const html = renderToStaticMarkup(AgenticStartOnboarding({
      application: 'research',
      operationsHref: '/operations',
    }));

    expect(html).toContain('research is ready to explore');
    expect(html).toContain('default: starter · non-production');
    expect(html).toContain('Use the product');
    expect(html).toContain('Open operations');
    expect(html).toContain('bun run plan');
    expect(html).toContain('href="/operations"');
    expect(html).not.toContain('password');
    expect(html).not.toContain('token');
  });

  it('stores only a SameSite workspace selector and never browser authority', () => {
    const writes: string[] = [];
    const dispatched: string[] = [];
    vi.stubGlobal('document', {
      set cookie(value: string) {
        writes.push(value);
      },
    });
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal('Event', class BrowserEvent {
      constructor(readonly type: string) {}
    });
    vi.stubGlobal('dispatchEvent', (event: { readonly type: string }) => {
      dispatched.push(event.type);
      return true;
    });

    selectAgenticWorkspace('9D389C54-4E6E-4E69-995F-C663946CEF3E');
    clearAgenticWorkspaceSelection();

    expect(writes).toEqual([
      'archimancy_workspace=9d389c54-4e6e-4e69-995f-c663946cef3e; Path=/; SameSite=Lax; Secure',
      'archimancy_workspace=; Path=/; SameSite=Lax; Max-Age=0; Secure',
    ]);
    expect(dispatched).toEqual([
      'archimancy:workspace-selection',
      'archimancy:workspace-selection',
    ]);
    expect(writes.join(' ')).not.toMatch(/role|principal|authorization/i);
  });

  it('exposes only the validated untrusted selector for browser-local scoping', () => {
    vi.stubGlobal('document', {
      cookie: 'theme=dark; archimancy_workspace=9D389C54-4E6E-4E69-995F-C663946CEF3E; ignored=value',
    });
    expect(readAgenticWorkspaceSelection()).toBe(
      '9d389c54-4e6e-4e69-995f-c663946cef3e',
    );

    vi.stubGlobal('document', { cookie: 'archimancy_workspace=not-authority' });
    expect(readAgenticWorkspaceSelection()).toBeUndefined();
  });
});
