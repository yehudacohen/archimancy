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
  data?: { authenticated: boolean; principal?: { identity: { subject: string } } };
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
const { AgenticAccountSession } = await import('../src/account.js');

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
    vi.stubGlobal('location', { search: '?flow=flow-cb-42', assign });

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
});
