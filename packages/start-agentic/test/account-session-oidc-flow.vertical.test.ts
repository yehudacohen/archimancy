// typecast-file-boundary: lightweight React hook and ApplicationIdentityClient test harness executes AgenticAccountSession without a DOM runtime.
import {
  type ApplicationIdentityClient,
  ApplicationIdentityClientError,
  type ApplicationIdentityFlowView,
  applicationIdentityHttpProtocol,
} from '@archimancy/identity/client';
import { afterEach, describe, expect, test, vi } from 'vitest';

type HookState = {
  states: unknown[];
  refs: Array<{ current: unknown }>;
  effects: Array<{ fn: () => unknown; deps: readonly unknown[] | undefined }>;
  prevDeps: Array<readonly unknown[] | undefined>;
  cursor: number;
  refCursor: number;
  effectCursor: number;
};

const hookState: HookState = {
  states: [],
  refs: [],
  effects: [],
  prevDeps: [],
  cursor: 0,
  refCursor: 0,
  effectCursor: 0,
};

function resetHookState() {
  hookState.states = [];
  hookState.refs = [];
  hookState.effects = [];
  hookState.prevDeps = [];
  hookState.cursor = 0;
  hookState.refCursor = 0;
  hookState.effectCursor = 0;
}

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  return next.some((value, index) => !Object.is(value, prev[index]));
}

let mockClient: ApplicationIdentityClient;
let mockSession: {
  phase: 'loading' | 'ready' | 'error';
  data?: {
    authenticated: boolean;
    principal?: { identity: { subject: string } };
    capabilities?: {
      workspaceAdministration: boolean;
      applicationOperations: boolean;
      workspaceSelection: 'none' | 'admitted';
      recovery?: boolean;
      verification?: boolean;
    };
  };
  refresh: () => Promise<{ authenticated: boolean }>;
  logout: () => Promise<unknown>;
};

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const idx = hookState.cursor++;
      if (!(idx in hookState.states)) {
        hookState.states[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        hookState.states[idx] = typeof next === 'function'
          ? (next as (prev: T) => T)(hookState.states[idx] as T)
          : next;
      };
      return [hookState.states[idx] as T, setState] as const;
    },
    useRef<T>(initial: T) {
      const idx = hookState.refCursor++;
      if (!(idx in hookState.refs)) {
        hookState.refs[idx] = { current: initial };
      }
      return hookState.refs[idx] as { current: T };
    },
    useEffect(fn: () => unknown, deps?: readonly unknown[]) {
      const idx = hookState.effectCursor++;
      const prev = hookState.prevDeps[idx];
      if (depsChanged(prev, deps)) {
        hookState.prevDeps[idx] = deps;
        hookState.effects.push({ fn, deps });
      }
    },
    useContext: () => mockClient,
    useMemo: <T,>(fn: () => T) => fn(),
    useSyncExternalStore<T>(_subscribe: () => () => void, getSnapshot: () => T) {
      return getSnapshot();
    },
  };
});

vi.mock('@archimancy/react/identity', () => ({
  useApplicationIdentityClient: () => mockClient,
  useApplicationIdentitySession: () => mockSession,
}));

// static-import-exception: load AgenticAccountSession after vi.mock installs the React hook harness overrides.
const { AgenticAccountSession, AgenticIdentityFlow } = await import('../src/account.js');

interface FakeNode {
  type: unknown;
  props: Record<string, unknown>;
}

function collectNodes(node: unknown, out: FakeNode[] = []): FakeNode[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, out);
    return out;
  }
  const candidate = node as { type?: unknown; props?: Record<string, unknown> };
  if (candidate.props && typeof candidate.props === 'object') {
    out.push({ type: candidate.type, props: candidate.props });
    collectNodes(candidate.props.children, out);
  }
  return out;
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  return '';
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function renderAndRunEffects(props = {}) {
  hookState.cursor = 0;
  hookState.refCursor = 0;
  hookState.effectCursor = 0;
  hookState.effects = [];
  const tree = AgenticAccountSession(props);
  const pendingEffects = [...hookState.effects];
  hookState.effects = [];
  for (const effect of pendingEffects) {
    effect.fn();
  }
  return tree;
}

function renderIdentityFlow(props: Parameters<typeof AgenticIdentityFlow>[0]) {
  hookState.cursor = 0;
  hookState.refCursor = 0;
  hookState.effectCursor = 0;
  hookState.effects = [];
  const tree = AgenticIdentityFlow(props);
  const pendingEffects = [...hookState.effects];
  hookState.effects = [];
  for (const effect of pendingEffects) {
    effect.fn();
  }
  return tree;
}

afterEach(() => {
  resetHookState();
  vi.unstubAllGlobals();
});

describe('AgenticAccountSession OIDC mount and callback continuation', () => {
  test('eagerly initializes login flow on mount so external OIDC provider buttons are immediately visible without focus', async () => {
    resetHookState();
    vi.stubGlobal('location', { search: '', assign: vi.fn() });
    const beginFlow = vi.fn(async (): Promise<ApplicationIdentityFlowView> => ({
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow',
      id: 'login~flow-initial',
      flowKind: 'login',
      state: 'active',
      allowedTransitions: ['password', 'oidc'],
      fields: [
        { key: 'identifier', kind: 'identifier', type: 'email', required: true, label: 'Email' },
        { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password' },
      ],
      externalProviders: [{ id: 'google', label: 'Google' }],
      issuedAt: '2026-12-24T00:00:00.000Z',
      expiresAt: '2026-12-24T01:00:00.000Z',
    }));
    mockClient = {
      beginFlow,
      transitionFlow: vi.fn(),
    } as unknown as ApplicationIdentityClient;
    mockSession = {
      phase: 'ready',
      data: { authenticated: false },
      refresh: vi.fn(async () => ({ authenticated: false })),
      logout: vi.fn(async () => undefined),
    };

    renderAndRunEffects();
    await flushMicrotasks();
    const afterMount = renderAndRunEffects();
    const buttons = collectNodes(afterMount)
      .filter((n) => n.type === 'button')
      .map((n) => textOf(n.props.children));

    expect(beginFlow).toHaveBeenCalledTimes(1);
    expect(beginFlow).toHaveBeenCalledWith('login', {});
    expect(buttons).toContain('Continue with Google');
  });

  test('resumes ?flow=<id> on fresh mount after OIDC callback, submits required traits against the original flow ID, and establishes session', async () => {
    resetHookState();
    const assign = vi.fn();
    const replaceState = vi.fn();
    vi.stubGlobal('location', {
      pathname: '/sign-in',
      search: '?returnTo=%2Fdashboard&flow=flow-cb-42',
      hash: '#auth',
      assign,
    });
    vi.stubGlobal('history', { state: { idx: 0 }, replaceState });

    const beginFlow = vi.fn();
    const flow = vi.fn(async (flowId: string): Promise<ApplicationIdentityFlowView> => {
      if (flowId === 'login~flow-cb-42') {
        throw new ApplicationIdentityClientError({
          protocol: applicationIdentityHttpProtocol,
          kind: 'error',
          code: 'flow_expired',
          message: 'This form expired.',
          retryable: true,
        }, 410);
      }
      if (flowId === 'register~flow-cb-42') {
        return {
          protocol: applicationIdentityHttpProtocol,
          kind: 'flow',
          id: 'register~flow-cb-42',
          flowKind: 'register',
          state: 'active',
          allowedTransitions: ['oidc'],
          fields: [
            { key: 'traits.acceptedTerms', kind: 'trait', type: 'boolean', required: true, label: 'Accept terms' },
          ],
          externalProviders: [{ id: 'google', label: 'Google' }],
          issuedAt: '2026-12-24T00:00:00.000Z',
          expiresAt: '2026-12-24T01:00:00.000Z',
        };
      }
      throw new Error(`Unexpected flow lookup: ${flowId}`);
    });
    const transitionFlow = vi.fn(async () => ({
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow',
      id: 'register~flow-cb-42',
      flowKind: 'register',
      state: 'complete',
      allowedTransitions: [],
      fields: [],
      issuedAt: '2026-12-24T00:00:00.000Z',
      expiresAt: '2026-12-24T01:00:00.000Z',
    }));
    const refresh = vi.fn(async () => {
      mockSession.data = { authenticated: true, principal: { identity: { subject: 'user-42' } } };
      return { authenticated: true };
    });

    mockClient = {
      beginFlow,
      flow,
      transitionFlow,
    } as unknown as ApplicationIdentityClient;
    mockSession = {
      phase: 'ready',
      data: { authenticated: false },
      refresh,
      logout: vi.fn(async () => undefined),
    };

    // 1. Fresh mount recovers register~flow-cb-42 without creating a new flow.
    renderAndRunEffects({ signedInHref: '/dashboard' });
    await flushMicrotasks();
    // Re-render after mode flipped to 'register' and verify effect does not clobber recovered flow.
    const afterRecover = renderAndRunEffects({ signedInHref: '/dashboard' });
    await flushMicrotasks();

    expect(beginFlow).not.toHaveBeenCalled();
    expect(flow).toHaveBeenCalledWith('login~flow-cb-42');
    expect(flow).toHaveBeenCalledWith('register~flow-cb-42');
    // Stale ?flow= query parameter is stripped while preserving other query parameters and hash.
    expect(replaceState).toHaveBeenCalledWith({ idx: 0 }, '', '/sign-in?returnTo=%2Fdashboard#auth');

    const nodes = collectNodes(afterRecover);
    const checkbox = nodes.find((n) => n.type === 'input' && n.props.type === 'checkbox');
    expect(checkbox).toBeDefined();
    const submitBtn = nodes.find((n) => n.type === 'button' && n.props.type === 'submit');
    expect(textOf(submitBtn?.props.children)).toBe('Complete account');

    // 2. Check the required trait box, re-render, and submit the form.
    (checkbox?.props.onChange as (e: { currentTarget: { checked: boolean } }) => void)({
      currentTarget: { checked: true },
    });
    const afterCheck = renderAndRunEffects({ signedInHref: '/dashboard' });
    const form = collectNodes(afterCheck).find((n) => n.type === 'form');
    await (form?.props.onSubmit as (e: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => undefined,
    });
    await flushMicrotasks();

    expect(beginFlow).not.toHaveBeenCalled();
    expect(transitionFlow).toHaveBeenCalledTimes(1);
    expect(transitionFlow).toHaveBeenCalledWith(
      'register~flow-cb-42',
      'oidc',
      { traits: { acceptedTerms: true } },
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/dashboard');

    const signedInTree = renderAndRunEffects({ signedInHref: '/dashboard' });
    const signedInNodes = collectNodes(signedInTree);
    expect(signedInNodes.some((n) => n.type === 'strong' && textOf(n.props.children) === 'user-42')).toBe(true);
  });

  test('updates flowRef synchronously on intermediate flow steps so subsequent submit uses the new flow ID', async () => {
    resetHookState();
    vi.stubGlobal('location', { pathname: '/sign-in', search: '', hash: '', assign: vi.fn() });

    const beginFlow = vi.fn(async (): Promise<ApplicationIdentityFlowView> => ({
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow',
      id: 'login~flow-step-1',
      flowKind: 'login',
      state: 'active',
      allowedTransitions: ['password'],
      fields: [
        { key: 'identifier', kind: 'identifier', type: 'email', required: true, label: 'Email' },
        { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password' },
      ],
      issuedAt: '2026-12-24T00:00:00.000Z',
      expiresAt: '2026-12-24T01:00:00.000Z',
    }));
    const transitionFlow = vi.fn()
      .mockResolvedValueOnce({
        protocol: applicationIdentityHttpProtocol,
        kind: 'flow',
        id: 'login~flow-step-2',
        flowKind: 'login',
        state: 'active',
        allowedTransitions: ['password'],
        fields: [
          { key: 'identifier', kind: 'identifier', type: 'email', required: true, label: 'Email' },
          { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password' },
        ],
        issuedAt: '2026-12-24T00:00:00.000Z',
        expiresAt: '2026-12-24T01:00:00.000Z',
      })
      .mockResolvedValueOnce({
        protocol: applicationIdentityHttpProtocol,
        kind: 'flow',
        id: 'login~flow-step-2',
        flowKind: 'login',
        state: 'complete',
        allowedTransitions: [],
        fields: [],
        issuedAt: '2026-12-24T00:00:00.000Z',
        expiresAt: '2026-12-24T01:00:00.000Z',
      });
    mockClient = {
      beginFlow,
      transitionFlow,
    } as unknown as ApplicationIdentityClient;
    mockSession = {
      phase: 'ready',
      data: { authenticated: false },
      refresh: vi.fn(async () => ({ authenticated: true })),
      logout: vi.fn(async () => undefined),
    };

    renderAndRunEffects();
    await flushMicrotasks();
    const mounted = renderAndRunEffects();
    const form = collectNodes(mounted).find((n) => n.type === 'form');
    const onSubmit = form?.props.onSubmit as (e: { preventDefault: () => void }) => Promise<void>;

    await onSubmit({ preventDefault: () => undefined });
    await flushMicrotasks();
    // Rapid second submit before re-render must use login~flow-step-2 from flowRef.current.
    await onSubmit({ preventDefault: () => undefined });
    await flushMicrotasks();

    expect(beginFlow).toHaveBeenCalledTimes(1);
    expect(transitionFlow).toHaveBeenNthCalledWith(1, 'login~flow-step-1', 'password', expect.any(Object));
    expect(transitionFlow).toHaveBeenNthCalledWith(2, 'login~flow-step-2', 'password', expect.any(Object));
  });

  test('seeds pre-filled traits, submits oidcCompletionProvider without rendering Continue with Continue or password, and preserves active user edits on same flow', async () => {
    resetHookState();
    const callbackFlow: ApplicationIdentityFlowView = {
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow',
      id: 'register~cb-v26',
      flowKind: 'register',
      state: 'active',
      allowedTransitions: ['oidc'],
      oidcCompletionProvider: 'google',
      fields: [
        {
          key: 'traits.email',
          kind: 'trait',
          type: 'email',
          required: true,
          label: 'Email address',
          initialValue: 'user@example.test',
        },
        {
          key: 'traits.acceptedTerms',
          kind: 'trait',
          type: 'boolean',
          required: true,
          label: 'Accept terms',
        },
      ],
      messages: [
        {
          severity: 'error',
          text: 'Property acceptedTerms is missing.',
          field: 'traits.acceptedTerms',
        },
      ],
      issuedAt: '2026-12-27T00:00:00.000Z',
      expiresAt: '2026-12-27T01:00:00.000Z',
    };

    const loadFlow = vi.fn(async (id: string) => {
      if (id === 'login~cb-v26') {
        throw new ApplicationIdentityClientError({
          protocol: applicationIdentityHttpProtocol,
          kind: 'error',
          code: 'flow_expired',
          message: 'Expired.',
          retryable: true,
          messages: [],
        }, 410);
      }
      return callbackFlow;
    });
    const transitionFlow = vi.fn()
      // First submit returns the same flow ID with a pre-filled server value; user edit must not be clobbered.
      .mockResolvedValueOnce({ ...callbackFlow })
      .mockResolvedValueOnce({
        ...callbackFlow,
        state: 'complete',
        allowedTransitions: [],
        fields: [],
        messages: [],
      });

    mockClient = {
      beginFlow: vi.fn(async () => callbackFlow),
      flow: loadFlow,
      transitionFlow,
    } as unknown as ApplicationIdentityClient;
    mockSession = {
      phase: 'ready',
      data: { authenticated: false },
      refresh: vi.fn(async () => ({ authenticated: true })),
      logout: vi.fn(async () => undefined),
    };

    vi.stubGlobal('location', {
      href: 'https://app.example.test/sign-up?flow=cb-v26',
      search: '?flow=cb-v26',
      pathname: '/sign-up',
      hash: '',
      origin: 'https://app.example.test',
      assign: vi.fn(),
    });
    vi.stubGlobal('history', { replaceState: vi.fn() });

    renderAndRunEffects();
    await flushMicrotasks();
    await flushMicrotasks();

    const tree = renderAndRunEffects();
    const nodes = collectNodes(tree);
    expect(loadFlow).toHaveBeenCalledWith('register~cb-v26');
    expect(nodes.some((n) => n.type === 'button' && textOf(n.props.children).includes('Continue with Continue'))).toBe(false);
    expect(nodes.some((n) => n.type === 'input' && n.props.type === 'password')).toBe(false);

    const emailInput = nodes.find((n) => n.type === 'input' && n.props.id === 'account-traits-email');
    expect(emailInput?.props.value).toBe('user@example.test');

    // User edits email and checks acceptedTerms before submitting.
    const onEmailChange = emailInput?.props.onChange as (event: { currentTarget: { value: string } }) => void;
    onEmailChange({ currentTarget: { value: 'edited@example.test' } });
    const termsCheckbox = nodes.find((n) => n.type === 'input' && n.props.id === 'account-traits-acceptedTerms');
    const onTermsChange = termsCheckbox?.props.onChange as (event: { currentTarget: { checked: boolean } }) => void;
    onTermsChange({ currentTarget: { checked: true } });

    const updatedTree = renderAndRunEffects();
    const form = collectNodes(updatedTree).find((n) => n.type === 'form');
    const onSubmit = form?.props.onSubmit as (event: { preventDefault: () => void }) => Promise<void>;
    await onSubmit({ preventDefault: () => undefined });
    await flushMicrotasks();

    expect(transitionFlow).toHaveBeenNthCalledWith(1, 'register~cb-v26', 'oidc', {
      provider: 'google',
      traits: { email: 'edited@example.test', acceptedTerms: true },
    });

    // After same-flow active response carrying initialValue: 'user@example.test', user edit remains intact.
    const afterFirstSubmitTree = renderAndRunEffects();
    const editedEmailAfterResponse = collectNodes(afterFirstSubmitTree).find((n) => n.type === 'input' && n.props.id === 'account-traits-email');
    expect(editedEmailAfterResponse?.props.value).toBe('edited@example.test');
  });

  test('AgenticIdentityFlow ignores mismatched ?flow= kinds and refuses external completion redirects', async () => {
    const loadFlow = vi.fn(async () => ({
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow' as const,
      id: 'recover~r1',
      flowKind: 'recover' as const,
      state: 'active' as const,
      allowedTransitions: ['code', 'link'],
      issuedAt: '2026-12-27T00:00:00.000Z',
      expiresAt: '2026-12-27T00:10:00.000Z',
      fields: [{ key: 'code', kind: 'code' as const, type: 'text' as const, required: true }],
    }));
    const transitionFlow = vi.fn(async () => ({
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow' as const,
      id: 'recover~r1',
      flowKind: 'recover' as const,
      state: 'complete' as const,
      allowedTransitions: [],
      issuedAt: '2026-12-27T00:00:00.000Z',
      expiresAt: '2026-12-27T00:10:00.000Z',
      continuationUri: 'https://evil.example.test/phish',
    }));
    const assign = vi.fn();
    mockClient = {
      flow: loadFlow,
      transitionFlow,
    } as unknown as ApplicationIdentityClient;
    mockSession = {
      phase: 'ready',
      data: {
        authenticated: false,
        capabilities: {
          workspaceAdministration: false,
          applicationOperations: false,
          workspaceSelection: 'none',
          recovery: true,
          verification: true,
        },
      },
      refresh: vi.fn(async () => ({ authenticated: false })),
      logout: vi.fn(async () => undefined),
    };
    vi.stubGlobal('location', {
      href: 'https://app.example.test/recover?flow=login~other-flow',
      search: '?flow=login~other-flow',
      pathname: '/recover',
      hash: '',
      origin: 'https://app.example.test',
      assign,
    });

    // Mismatched `?flow=login~...` is ignored on `kind="recover"`.
    renderIdentityFlow({ kind: 'recover', client: mockClient });
    await flushMicrotasks();
    expect(loadFlow).not.toHaveBeenCalled();

    // External `continuationUri` is never navigated to on completion.
    resetHookState();
    const initialFlow: ApplicationIdentityFlowView = {
      protocol: applicationIdentityHttpProtocol,
      kind: 'flow',
      id: 'recover~r1',
      flowKind: 'recover',
      state: 'active',
      allowedTransitions: ['code', 'link'],
      issuedAt: '2026-12-27T00:00:00.000Z',
      expiresAt: '2026-12-27T00:10:00.000Z',
      fields: [{ key: 'code', kind: 'code', type: 'text', required: true }],
    };
    const codeTree = renderIdentityFlow({ kind: 'recover', client: mockClient, initialFlow });
    const codeInput = collectNodes(codeTree).find((n) => n.type === 'input' && n.props.id === 'recover-code');
    const onChange = codeInput?.props.onChange as (event: { currentTarget: { value: string } }) => void;
    onChange({ currentTarget: { value: '123456' } });
    const updatedTree = renderIdentityFlow({ kind: 'recover', client: mockClient, initialFlow });
    const form = collectNodes(updatedTree).find((n) => n.type === 'form');
    const onSubmit = form?.props.onSubmit as (event: { preventDefault: () => void }) => void;
    onSubmit({ preventDefault: () => undefined });
    await flushMicrotasks();
    expect(transitionFlow).toHaveBeenCalledWith('recover~r1', 'code', { code: '123456' });
    expect(assign).not.toHaveBeenCalled();
  });

  test('renders neutral loading UI while beginFlow is pending and surfaces a working retry button on failure', async () => {
    resetHookState();
    vi.stubGlobal('location', { search: '', assign: vi.fn() });
    let resolveFirst!: (view: ApplicationIdentityFlowView) => void;
    let rejectFirst!: (cause: unknown) => void;
    let calls = 0;
    const beginFlow = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<ApplicationIdentityFlowView>((resolve, reject) => {
          resolveFirst = resolve;
          rejectFirst = reject;
        });
      }
      return Promise.resolve<ApplicationIdentityFlowView>({
        protocol: applicationIdentityHttpProtocol,
        kind: 'flow',
        id: 'login~flow-retry-ok',
        flowKind: 'login',
        state: 'active',
        allowedTransitions: ['password', 'oidc'],
        fields: [
          { key: 'identifier', kind: 'identifier', type: 'email', required: true, label: 'Email' },
          { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password' },
        ],
        externalProviders: [{ id: 'google', label: 'Google' }],
        issuedAt: '2026-12-28T00:00:00.000Z',
        expiresAt: '2026-12-28T01:00:00.000Z',
      });
    });
    mockClient = {
      beginFlow,
      transitionFlow: vi.fn(),
    } as unknown as ApplicationIdentityClient;
    mockSession = {
      phase: 'ready',
      data: { authenticated: false },
      refresh: vi.fn(async () => ({ authenticated: false })),
      logout: vi.fn(async () => undefined),
    };

    // Pending: shows loading status region, NEVER a password-only Email/Password form.
    const loadingTree = renderAndRunEffects();
    expect(collectNodes(loadingTree).some((n) => n.type === 'input')).toBe(false);
    const loadingStatus = collectNodes(loadingTree).find((n) => n.props.role === 'status');
    expect(textOf(loadingStatus?.props.children)).toContain('Loading sign-in options');
    expect(resolveFirst).toBeDefined();

    // Rejection: renders error alert with explicit Try again button.
    rejectFirst(new Error('Application identity request timed out after 10000ms.'));
    await flushMicrotasks();
    const errorTree = renderAndRunEffects();
    const alert = collectNodes(errorTree).find((n) => n.props.role === 'alert');
    expect(textOf(alert?.props.children)).toContain('timed out');
    const retryButton = collectNodes(errorTree).find(
      (n) => n.type === 'button' && textOf(n.props.children) === 'Try again',
    );
    expect(retryButton).toBeDefined();

    // Clicking Try again re-triggers beginFlow() and renders OIDC + schema fields on success.
    const onClick = retryButton?.props.onClick as () => void;
    onClick();
    await flushMicrotasks();
    const readyTree = renderAndRunEffects();
    const buttons = collectNodes(readyTree)
      .filter((n) => n.type === 'button')
      .map((n) => textOf(n.props.children));
    expect(beginFlow).toHaveBeenCalledTimes(2);
    expect(buttons).toContain('Continue with Google');
    expect(collectNodes(readyTree).some((n) => n.type === 'input')).toBe(true);
  });
});
