import {
  type ApplicationIdentityAccountView,
  type ApplicationIdentityClient,
  ApplicationIdentityClientError,
  type ApplicationIdentityContinuation,
  type ApplicationIdentityFlowField,
  type ApplicationIdentityFlowMessage,
  type ApplicationIdentityFlowView,
  type ApplicationIdentitySessionDeviceView,
  applicationIdentityTransitionInput,
  createApplicationIdentityClient,
} from '@archimancy/identity/client';
import {
  useApplicationIdentityClient,
  useApplicationIdentitySession,
} from '@archimancy/react/identity';
import {
  type Context,
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

const applicationIdentityClientContextKey = Symbol.for('@archimancy/react/identity-client-context');

/**
 * Validates a browser navigation target before calling `location.assign`.
 * Allows only relative root paths (`/path`, excluding protocol-relative `//` and `/\`)
 * or absolute `http:`/`https:` URLs without control characters or backslashes.
 */
export function safeContinuationUri(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\]/u.test(trimmed)) return undefined;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? undefined : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

function safeSameOriginContinuationUri(value: string | undefined): string | undefined {
  const safe = safeContinuationUri(value);
  if (!safe) return undefined;
  if (safe.startsWith('/')) return safe.startsWith('//') ? undefined : safe;
  const currentOrigin = globalThis.location?.origin;
  if (!currentOrigin) return undefined;
  try {
    return new URL(safe).origin === currentOrigin ? safe : undefined;
  } catch {
    return undefined;
  }
}

function sharedApplicationIdentityClientContext(): Context<ApplicationIdentityClient | undefined> {
  const state = globalThis as Record<symbol, Context<ApplicationIdentityClient | undefined> | undefined>;
  const existing = state[applicationIdentityClientContextKey];
  if (existing) return existing;
  const created = createContext<ApplicationIdentityClient | undefined>(undefined);
  state[applicationIdentityClientContextKey] = created;
  return created;
}

export interface AgenticAccountSettingsProps {
  /**
   * Overrides the framework browser client for a custom transport or test.
   * Ordinary applications should omit this property.
   */
  readonly client?: ApplicationIdentityClient;
  readonly title?: string;
  readonly description?: ReactNode;
}

export interface AgenticAccountSessionProps {
  readonly loginLabel?: string;
  readonly registrationLabel?: string;
  readonly defaultMode?: 'login' | 'register';
  readonly signedInHref?: string;
  readonly signedOutHref?: string;
  /**
   * Also ask for the optional account traits the identity schema declares.
   * Required traits are always asked for.
   */
  readonly optionalTraits?: boolean;
}

function callbackFlowFromLocation(): string | undefined {
  const search = globalThis.location?.search;
  if (!search) return undefined;
  const raw = new URLSearchParams(search).get('flow')?.trim();
  if (!raw || raw.length > 512 || /[\s\u0000-\u001f\u007f]/u.test(raw)) return undefined;
  return raw;
}

function clearCallbackFlowFromLocation(): void {
  const loc = globalThis.location;
  const history = globalThis.history;
  if (!loc?.search || typeof history?.replaceState !== 'function') return;
  const params = new URLSearchParams(loc.search);
  if (!params.has('flow')) return;
  params.delete('flow');
  const query = params.toString();
  const next = `${loc.pathname ?? ''}${query ? `?${query}` : ''}${loc.hash ?? ''}`;
  history.replaceState(history.state, '', next);
}

const defaultAccountFields: Readonly<Record<'login' | 'register', readonly ApplicationIdentityFlowField[]>> = {
  login: [
    { key: 'identifier', kind: 'identifier', type: 'email', required: true, label: 'Email', autocomplete: 'username' },
    { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password', autocomplete: 'current-password' },
  ],
  register: [
    { key: 'traits.email', kind: 'trait', type: 'email', required: true, label: 'Email', autocomplete: 'email' },
    { key: 'password', kind: 'password', type: 'password', required: true, label: 'Password', autocomplete: 'new-password' },
  ],
};

/**
 * Maintained sign-in, registration, session restoration, and logout surface.
 *
 * The inputs come from the identity provider's flow, which projects the
 * application's identity schema: registration asks for every required trait
 * the schema declares (a boolean trait is a confirmation box labelled with
 * its schema title). Provider validation messages are shown on their fields.
 */
export function AgenticAccountSession(
  props: AgenticAccountSessionProps = {},
): ReactNode {
  const client = useApplicationIdentityClient();
  const session = useApplicationIdentitySession();
  const [mode, setMode] = useState<'login' | 'register'>(
    props.defaultMode ?? 'login',
  );
  const [flow, setFlow] = useState<ApplicationIdentityFlowView>();
  const [values, setValues] = useState<Readonly<Record<string, string | boolean>>>({});
  const [messages, setMessages] = useState<readonly ApplicationIdentityFlowMessage[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const editedFieldsRef = useRef<Set<string>>(new Set());
  const callbackHandled = useRef<string | undefined>(undefined);
  const resuming = useRef<Promise<ApplicationIdentityFlowView | undefined> | undefined>(undefined);
  const starting = useRef<{ readonly mode: 'login' | 'register'; readonly flow: Promise<ApplicationIdentityFlowView> } | undefined>(undefined);
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    hydratedSnapshot,
    serverHydrationSnapshot,
  );
  const signedOut = session.phase !== 'loading' && (
    session.phase === 'error'
    || !session.data?.authenticated
    || !session.data.principal
  );

  function seedFlowValues(next: ApplicationIdentityFlowView, resetForNewFlow: boolean) {
    if (resetForNewFlow) {
      editedFieldsRef.current = new Set();
    }
    const nextFields = next.fields ?? [];
    if (nextFields.length === 0) return;
    setValues((current) => {
      let changed = false;
      const updated: Record<string, string | boolean> = { ...current };
      for (const field of nextFields) {
        if (field.kind === 'password' || field.type === 'password') continue;
        if (field.initialValue === undefined) continue;
        if (!resetForNewFlow && editedFieldsRef.current.has(field.key)) continue;
        if (updated[field.key] === field.initialValue) continue;
        updated[field.key] = field.initialValue;
        changed = true;
      }
      return changed ? updated : current;
    });
  }

  function beginFlow(): Promise<ApplicationIdentityFlowView> {
    const requested = modeRef.current;
    const current = flowRef.current;
    if (current?.flowKind === requested && current.state === 'active') return Promise.resolve(current);
    if (starting.current?.mode === requested) return starting.current.flow;
    const started = client.beginFlow(requested, props.signedInHref
      ? { continuation: { returnTo: props.signedInHref } satisfies ApplicationIdentityContinuation }
      : {}).then((next) => {
      if (starting.current?.flow === started) starting.current = undefined;
      if (requested === modeRef.current) {
        const isNewFlow = flowRef.current?.id !== next.id;
        flowRef.current = next;
        setFlow(next);
        seedFlowValues(next, isNewFlow);
      }
      return next;
    }, (cause: unknown) => {
      if (starting.current?.flow === started) starting.current = undefined;
      throw cause;
    });
    starting.current = { mode: requested, flow: started };
    return started;
  }

  function resumeFlow(callbackFlowId: string): Promise<ApplicationIdentityFlowView | undefined> {
    if (!client.flow) return beginFlow();
    const load = client.flow;
    const firstKind = modeRef.current;
    const secondKind = firstKind === 'login' ? 'register' : 'login';
    const promise = (async (): Promise<ApplicationIdentityFlowView> => {
      try {
        return await load(`${firstKind}~${callbackFlowId}`);
      } catch (cause) {
        if (cause instanceof ApplicationIdentityClientError && cause.code === 'flow_expired') {
          return await load(`${secondKind}~${callbackFlowId}`);
        }
        throw cause;
      }
    })().then((recovered) => {
      if (resuming.current === promise) resuming.current = undefined;
      const nextKind = recovered.flowKind === 'register' || recovered.flowKind === 'login'
        ? recovered.flowKind
        : modeRef.current;
      const isNewFlow = flowRef.current?.id !== recovered.id;
      flowRef.current = recovered;
      modeRef.current = nextKind;
      setMode(nextKind);
      setFlow(recovered);
      seedFlowValues(recovered, isNewFlow);
      setMessages(recovered.messages ?? []);
      setError(undefined);
      return recovered;
    }, (cause: unknown) => {
      if (resuming.current === promise) resuming.current = undefined;
      throw cause;
    });
    resuming.current = promise;
    return promise;
  }

  // Resume an external OIDC callback flow when `?flow=<id>` is present;
  // otherwise eagerly start the current login or registration flow so
  // schema-driven inputs and external OIDC providers are visible on mount.
  useEffect(() => {
    if (!hydrated || !signedOut) return;
    const callbackFlowId = callbackFlowFromLocation();
    if (callbackFlowId && callbackHandled.current !== callbackFlowId) {
      callbackHandled.current = callbackFlowId;
      resumeFlow(callbackFlowId)
        .catch((cause: unknown) => {
          setError(identityErrorMessage(cause, 'The authentication flow is unavailable.'));
        })
        .finally(() => {
          clearCallbackFlowFromLocation();
        });
      return;
    }
    if (resuming.current) return;
    if (flowRef.current?.flowKind === mode && flowRef.current.state === 'active') return;
    beginFlow().catch((cause: unknown) => {
      setError(identityErrorMessage(cause, mode === 'register' ? 'The sign-up form is unavailable.' : 'The sign-in form is unavailable.'));
    });
  }, [hydrated, signedOut, mode]);

  if (session.phase === 'loading') {
    return <span role="status" aria-label="Account session">Checking session…</span>;
  }
  if (signedOut) {
    const modeTitle = mode === 'login' ? props.loginLabel ?? 'Sign in' : props.registrationLabel ?? 'Create account';
    const activeFlow = flow?.flowKind === mode ? flow : undefined;
    const providerFields = activeFlow?.fields;
    const externalProviders = activeFlow?.externalProviders ?? [];
    const oidcOnlyCompletion = activeFlow !== undefined
      && activeFlow.allowedTransitions.length === 1
      && activeFlow.allowedTransitions[0] === 'oidc';
    const fields = (providerFields?.length ? providerFields : defaultAccountFields[mode])
      .filter(field => field.kind !== 'trait' || field.required || props.optionalTraits);

    function switchMode(next: 'login' | 'register', message?: string) {
      modeRef.current = next;
      flowRef.current = undefined;
      editedFieldsRef.current = new Set();
      setMode(next);
      setFlow(undefined);
      setMessages([]);
      setError(undefined);
      setNotice(message);
    }

    function retryBeginFlow() {
      setError(undefined);
      setMessages([]);
      beginFlow().catch((cause: unknown) => {
        setError(identityErrorMessage(cause, modeRef.current === 'register' ? 'The sign-up form is unavailable.' : 'The sign-in form is unavailable.'));
      });
    }

    if (!hydrated || (!activeFlow && !error)) {
      return (
        <section aria-label="Account session" aria-busy="true" className="grid gap-3">
          <strong>{modeTitle}</strong>
          <span role="status">{mode === 'register' ? 'Loading sign-up options…' : 'Loading sign-in options…'}</span>
        </section>
      );
    }
    if (!activeFlow && error) {
      return (
        <section aria-label="Account session" className="grid gap-3">
          <strong>{modeTitle}</strong>
          <span role="alert">{error}</span>
          <button className="button-link border-0" type="button" onClick={retryBeginFlow}>Try again</button>
          <button className="bg-transparent text-sm font-semibold text-emerald-800" type="button" onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? 'Need an account?' : 'Already registered?'}
          </button>
        </section>
      );
    }

    async function continueWithExternalProvider(providerId: string) {
      setPending(true);
      setError(undefined);
      setNotice(undefined);
      setMessages([]);
      try {
        const current = await beginFlow();
        const result = await client.transitionFlow(
          current.id,
          'oidc',
          { provider: providerId },
        );
        if (result.kind === 'flow' && result.continuationUri) {
          const safeTarget = safeContinuationUri(result.continuationUri);
          if (!safeTarget) {
            throw new Error('The identity provider returned an unsafe continuation URI.');
          }
          globalThis.location?.assign(safeTarget);
          return;
        }
        if (result.kind === 'flow' && result.state !== 'complete') {
          const isNewFlow = current.id !== result.id;
          flowRef.current = result;
          setFlow(result);
          seedFlowValues(result, isNewFlow);
          setMessages(result.messages ?? []);
          return;
        }
        const refreshed = await session.refresh();
        if (refreshed.authenticated && props.signedInHref) {
          globalThis.location?.assign(props.signedInHref);
        }
      } catch (cause) {
        if (cause instanceof ApplicationIdentityClientError) {
          if (cause.code === 'flow_expired' || cause.code === 'continuity_lost') {
            flowRef.current = undefined;
            setFlow(undefined);
          }
          setMessages(cause.messages);
        }
        setError(identityErrorMessage(cause, 'External sign-in failed.'));
      } finally {
        setPending(false);
      }
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      setPending(true);
      setError(undefined);
      setNotice(undefined);
      setMessages([]);
      try {
        const current = await beginFlow();
        const transition = current.allowedTransitions.includes('password')
          ? 'password'
          : current.allowedTransitions[0];
        if (!transition) {
          throw new Error(
            'The identity provider offered no admissible authentication transition.',
          );
        }
        const baseInput = applicationIdentityTransitionInput(fields, values);
        const transitionInput = transition === 'oidc' && current.oidcCompletionProvider
          ? { ...baseInput, provider: current.oidcCompletionProvider }
          : baseInput;
        const result = await client.transitionFlow(
          current.id,
          transition,
          transitionInput,
        );
        if (result.kind === 'flow' && result.state !== 'complete') {
          if (result.continuationUri) {
            const safeTarget = safeContinuationUri(result.continuationUri);
            if (!safeTarget) {
              throw new Error('The identity provider returned an unsafe continuation URI.');
            }
            globalThis.location?.assign(safeTarget);
            return;
          }
          // The provider needs another step; show what it asks for.
          const isNewFlow = current.id !== result.id;
          flowRef.current = result;
          setFlow(result);
          seedFlowValues(result, isNewFlow);
          setMessages(result.messages ?? []);
          if (!result.messages?.some(message => message.severity === 'error')) {
            setNotice('Continue with the next step.');
          }
          return;
        }
        const refreshed = await session.refresh();
        if (!refreshed.authenticated) {
          if (mode === 'register') {
            switchMode('login', 'Account created. Sign in to continue.');
            return;
          }
          throw new Error('Sign-in did not complete. Try again.');
        }
        if (props.signedInHref) {
          globalThis.location?.assign(props.signedInHref);
        }
      } catch (cause) {
        if (cause instanceof ApplicationIdentityClientError) {
          if (cause.code === 'flow_expired' || cause.code === 'continuity_lost') {
            flowRef.current = undefined;
            setFlow(undefined);
          }
          setMessages(cause.messages);
        }
        setError(identityErrorMessage(cause, 'Authentication failed.'));
      } finally {
        setPending(false);
      }
    }

    const fieldMessages = (key: string) => messages.filter(message => message.field === key);
    const stepMessages = messages.filter(message => !message.field || !fields.some(field => field.key === message.field));
    const inert = {
      inert: !hydrated || undefined,
      'aria-disabled': !hydrated || undefined,
      'aria-busy': !hydrated || undefined,
    };

    return (
      <form
        aria-label="Account session"
        className="grid gap-3"
        onSubmit={submit}
        onFocus={() => {
          if (hydrated && !resuming.current && !(flowRef.current?.flowKind === modeRef.current && flowRef.current.state === 'active')) {
            beginFlow().catch(() => undefined);
          }
        }}
      >
        <strong>
          {mode === 'login'
            ? props.loginLabel ?? 'Sign in'
            : props.registrationLabel ?? 'Create account'}
        </strong>
        {externalProviders.length > 0 && !oidcOnlyCompletion ? (
          <div className="grid gap-2" role="group" aria-label="External identity providers">
            {externalProviders.map((provider) => (
              <button
                key={provider.id}
                type="button"
                className="button-link border border-stone-300 bg-white text-stone-900"
                disabled={pending}
                {...inert}
                onClick={() => void continueWithExternalProvider(provider.id)}
              >
                {`Continue with ${provider.label}`}
              </button>
            ))}
          </div>
        ) : null}
        {fields.map((field) => {
          const id = `account-${field.key.replace(/[^A-Za-z0-9_-]/gu, '-')}`;
          const own = fieldMessages(field.key);
          const invalid = own.some(message => message.severity === 'error') || undefined;
          const described = own.length > 0 ? `${id}-messages` : undefined;
          const label = field.label ?? field.key.replace(/^traits\./u, '');
          const notes = own.length > 0
            ? <span id={described} className="text-sm text-red-700">{own.map(message => message.text).join(' ')}</span>
            : null;
          if (field.type === 'boolean') {
            return (
              <div key={field.key} className="grid gap-1">
                <label htmlFor={id} className="flex items-center gap-2">
                  <input
                    id={id}
                    type="checkbox"
                    checked={values[field.key] === true}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      editedFieldsRef.current.add(field.key);
                      setValues(current => ({ ...current, [field.key]: checked }));
                    }}
                    required={field.required}
                    aria-invalid={invalid}
                    aria-describedby={described}
                    {...inert}
                  />
                  {label}
                </label>
                {notes}
              </div>
            );
          }
          return (
            <div key={field.key} className="grid gap-1">
              <label htmlFor={id}>{label}</label>
              <input
                id={id}
                type={htmlInputType(field.type)}
                autoComplete={field.autocomplete ?? (field.kind === 'password'
                  ? mode === 'login' ? 'current-password' : 'new-password'
                  : undefined)}
                value={typeof values[field.key] === 'string' ? String(values[field.key]) : ''}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  editedFieldsRef.current.add(field.key);
                  setValues(current => ({ ...current, [field.key]: value }));
                }}
                required={field.required}
                {...(field.pattern ? { pattern: field.pattern } : {})}
                {...(field.maxLength ? { maxLength: field.maxLength } : {})}
                aria-invalid={invalid}
                aria-describedby={described}
                {...inert}
              />
              {notes}
            </div>
          );
        })}
        <button
          className="button-link border-0"
          type="submit"
          disabled={pending}
          inert={!hydrated || undefined}
          aria-disabled={!hydrated || pending || undefined}
          aria-busy={!hydrated || pending || undefined}
        >
          {pending ? 'Working…' : oidcOnlyCompletion ? 'Complete account' : mode === 'login' ? 'Sign in' : 'Sign up'}
        </button>
        <button
          className="bg-transparent text-sm font-semibold text-emerald-800"
          type="button"
          {...inert}
          onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}
        >
          {mode === 'login' ? 'Need an account?' : 'Already registered?'}
        </button>
        {notice ? <span role="status">{notice}</span> : null}
        {error || stepMessages.length > 0
          ? (
            <span role="alert">
              {[error, ...stepMessages.map(message => message.text)]
                .filter((text, index, all): text is string => Boolean(text) && all.indexOf(text) === index)
                .join(' ')}
            </span>
          )
          : null}
      </form>
    );
  }
  const principal = session.data?.principal;
  if (!principal) return null;
  const principalLabel = formatVisibleIdentityLabel(
    optionalPrincipalLabel(principal) ?? optionalPrincipalLabel(principal.identity),
    principal.identity.subject,
  );
  return (
    <section aria-label="Account session" className="grid gap-2 text-xs text-stone-600">
      {principalLabel
        ? <>Signed in as <strong className="truncate text-stone-900">{principalLabel}</strong></>
        : <span>Signed in</span>}
      <button className="text-left font-semibold text-emerald-800" type="button" inert={!hydrated || undefined} aria-disabled={!hydrated || undefined} aria-busy={!hydrated || undefined} onClick={() => void session.logout(props.signedOutHref ? { returnTo: props.signedOutHref } : undefined).then(() => globalThis.location?.assign(props.signedOutHref ?? '/sign-in'))}>
        Sign out
      </button>
    </section>
  );
}

const opaqueUuidSubjectPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function optionalPrincipalLabel(value: object): string | undefined {
  for (const key of ['displayName', 'contact', 'email']) {
    const candidate = Reflect.get(value, key);
    if (typeof candidate === 'string' && candidate.trim() && !opaqueUuidSubjectPattern.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  return undefined;
}

function formatVisibleIdentityLabel(
  candidate: string | undefined,
  subject: string | undefined,
): string | undefined {
  const trimmedCandidate = candidate?.trim();
  if (trimmedCandidate && !opaqueUuidSubjectPattern.test(trimmedCandidate)) {
    return trimmedCandidate;
  }
  const trimmedSubject = subject?.trim();
  if (trimmedSubject && !opaqueUuidSubjectPattern.test(trimmedSubject)) {
    return trimmedSubject;
  }
  return undefined;
}

function htmlInputType(type: ApplicationIdentityFlowField['type']): string {
  return type === 'datetime' ? 'datetime-local' : type;
}

function subscribeHydration(): () => void {
  return () => undefined;
}

function hydratedSnapshot(): true {
  return true;
}

function serverHydrationSnapshot(): false {
  return false;
}

/**
 * Maintained, provider-neutral account security surface for Agentic Start.
 *
 * Applications own the route and surrounding product design. Archimancy owns
 * identity protocol calls, recovery, MFA enrollment, and session revocation.
 */
export function AgenticAccountSettings(
  props: AgenticAccountSettingsProps = {},
): ReactNode {
  const contextClient = useContext(sharedApplicationIdentityClientContext());
  const defaultClient = useMemo(
    () => props.client ?? contextClient ?? createApplicationIdentityClient(),
    [contextClient, props.client],
  );
  const [account, setAccount] = useState<ApplicationIdentityAccountView>();
  const [sessions, setSessions] =
    useState<readonly ApplicationIdentitySessionDeviceView[]>([]);
  const [settingsFlow, setSettingsFlow] = useState<ApplicationIdentityFlowView>();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [passwordMessages, setPasswordMessages] = useState<readonly ApplicationIdentityFlowMessage[]>([]);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (typeof globalThis.location?.search !== 'string' || !defaultClient.flow) return;
    const rawFlow = new URLSearchParams(globalThis.location.search).get('flow')?.trim();
    if (!rawFlow) return;
    if (rawFlow.includes('~') && !rawFlow.startsWith('settings~')) return;
    const normalizedId = rawFlow.includes('~') ? rawFlow : `settings~${rawFlow}`;
    const controller = new AbortController();
    defaultClient.flow(normalizedId, { signal: controller.signal })
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setSettingsFlow(loaded);
        setPasswordMessages(loaded.messages ?? []);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(identityErrorMessage(cause, 'This password reset link has expired. Start recovery again.'));
        }
      });
    return () => controller.abort();
  }, [defaultClient]);

  async function saveNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settingsFlow) return;
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      const next = await defaultClient.transitionFlow(settingsFlow.id, 'password', { password: newPassword });
      if (next.kind === 'flow') {
        setSettingsFlow(next);
        setPasswordMessages(next.messages ?? []);
        if (next.state === 'complete') {
          setPasswordSaved(true);
          setNewPassword('');
          setConfirmPassword('');
          setNotice('Your password has been updated.');
        }
      } else {
        setPasswordSaved(true);
        setNewPassword('');
        setConfirmPassword('');
        setNotice('Your password has been updated.');
      }
    } catch (cause) {
      if (cause instanceof ApplicationIdentityClientError && cause.messages.length > 0) {
        setPasswordMessages(cause.messages);
      }
      setError(identityErrorMessage(cause, 'Could not update your password. Check the requirements and try again.'));
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      defaultClient.account({ signal: controller.signal }),
      defaultClient.sessions({ signal: controller.signal }),
    ])
      .then(([nextAccount, nextSessions]) => {
        setAccount(nextAccount);
        setEmail((current) => current || nextAccount.contact || '');
        setSessions(nextSessions);
        setError(undefined);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(identityErrorMessage(
            cause,
            'Sign in to manage account security.',
          ));
        }
      });
    return () => controller.abort();
  }, [defaultClient]);

  async function beginRecovery(kind: 'verify' | 'recover') {
    setPending(true);
    setError(undefined);
    try {
      const flow = await defaultClient.beginFlow(kind, { email });
      if (flow.continuationUri) {
        const safeTarget = safeContinuationUri(flow.continuationUri);
        if (!safeTarget) {
          throw new Error('The identity provider returned an unsafe continuation URI.');
        }
        globalThis.location.assign(safeTarget);
        return;
      }
      setNotice(`${kind === 'verify' ? 'Verification' : 'Recovery'} started.`);
    } catch (cause) {
      setError(identityErrorMessage(
        cause,
        'The identity provider could not start this flow.',
      ));
    } finally {
      setPending(false);
    }
  }

  async function enroll(method: 'totp' | 'webauthn') {
    setPending(true);
    setError(undefined);
    try {
      const enrollment = await defaultClient.beginMfa(method);
      const continuation = enrollment.setup?.challenge;
      const safeContinuation = safeContinuationUri(continuation);
      if (safeContinuation && (safeContinuation.startsWith('https://') || safeContinuation.startsWith('http://'))) {
        globalThis.location.assign(safeContinuation);
        return;
      }
      setNotice(`Continue ${method} enrollment with your authenticator.`);
    } catch (cause) {
      setError(identityErrorMessage(
        cause,
        'Multi-factor enrollment is not available.',
      ));
    } finally {
      setPending(false);
    }
  }

  async function revoke(sessionId: string) {
    setPending(true);
    setError(undefined);
    try {
      setSessions(await defaultClient.revokeSession(sessionId));
    } catch (cause) {
      setError(identityErrorMessage(
        cause,
        'The session could not be revoked.',
      ));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="agentic-account-settings">
      <header className="agentic-account-intro">
        <p className="eyebrow">Provider-neutral identity</p>
        <h2>{props.title ?? 'Account security'}</h2>
        <p>
          {props.description
            ?? 'Verification, recovery, MFA, and session credentials remain behind the framework identity boundary.'}
        </p>
      </header>
      {settingsFlow ? (
        <section className="agentic-account-section" aria-label="Reset password">
          <h2>Set a new password</h2>
          {passwordSaved ? (
            <p role="status">Your password has been updated.</p>
          ) : (
            <form className="agentic-account-form" onSubmit={(event) => void saveNewPassword(event)}>
              <label htmlFor="account-new-password">New password</label>
              <input
                id="account-new-password"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(event) => setNewPassword(event.currentTarget.value)}
              />
              <label htmlFor="account-confirm-password">Confirm password</label>
              <input
                id="account-confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.currentTarget.value)}
              />
              <div className="agentic-account-actions">
                <button type="submit" disabled={pending || !newPassword || !confirmPassword}>
                  {pending ? 'Saving…' : 'Update password'}
                </button>
              </div>
              {passwordMessages.length > 0 ? (
                <div role={passwordMessages.some((m) => m.severity === 'error') ? 'alert' : 'status'}>
                  {passwordMessages.map((message, index) => <p key={`${message.code ?? 'msg'}-${index}`}>{message.text}</p>)}
                </div>
              ) : null}
            </form>
          )}
        </section>
      ) : null}
      <section className="agentic-account-section" aria-label="Identity">
        <h2>Identity</h2>
        <dl className="agentic-account-facts">
          <div><dt>Signed in as</dt><dd>{account ? formatVisibleIdentityLabel(account.contact, account.identity.subject) ?? 'Signed in' : 'Loading account…'}</dd></div>
          <div><dt>Authentication</dt><dd>{account?.authenticationMethods.map(identityMethodLabel).join(', ') || 'Provider managed'}</dd></div>
        </dl>
      </section>
      <section className="agentic-account-section" aria-label="Sessions">
        <h2>Sessions</h2>
        <div className="agentic-account-list">
          {sessions.length === 0 ? <p>{account ? 'No active sessions were reported.' : 'Loading sessions…'}</p> : null}
          {sessions.map((session) => (
            <div className="agentic-account-list-item" key={session.id}>
              <div><strong>{session.current ? 'Current session' : 'Active session'}</strong><p>{session.authenticationMethods.map(identityMethodLabel).join(', ') || 'Provider managed'}</p></div>
              {session.current || !account?.capabilities.sessionRevocation
                ? <span className="agentic-account-state">{session.current ? 'This device' : 'Managed by provider'}</span>
                : (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => void revoke(session.id)}
                  >
                    Revoke
                  </button>
                )}
            </div>
          ))}
        </div>
      </section>
      <section className="agentic-account-section" aria-label="Multi-factor authentication">
        <h2>Multi-factor authentication</h2>
        {account?.mfa.length ? <div className="agentic-account-list">{account.mfa.map((method) => (
          <div className="agentic-account-list-item" key={method.id}><strong>{method.label ?? method.kind}</strong><span className="agentic-account-state">Enrolled</span></div>
        ))}</div> : null}
        {account?.capabilities.mfaEnrollment ? (
          <>
            <p>Add another factor without exposing provider-specific enrollment flows to application code.</p>
            <div className="agentic-account-actions">
              <button type="button" disabled={pending} onClick={() => void enroll('totp')}>Add authenticator app</button>
              <button type="button" disabled={pending} onClick={() => void enroll('webauthn')}>Add security key</button>
            </div>
          </>
        ) : account ? (
          <p>
            This identity profile does not offer multi-factor enrollment. Production profiles can expose authenticator and security-key enrollment here.
          </p>
        ) : <p>Loading multi-factor capabilities…</p>}
      </section>
      <section className="agentic-account-section" aria-label="Account recovery">
        <h2>Verification and recovery</h2>
        {account && (account.capabilities.verification || account.capabilities.recovery) ? (
          <form
            className="agentic-account-form"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              void beginRecovery('verify');
            }}
          >
            <label htmlFor="account-recovery-email">Account email</label>
            <input id="account-recovery-email" type="email" value={email} onChange={(event) => setEmail(event.currentTarget.value)} />
            <div className="agentic-account-actions">
              {account.capabilities.verification ? <button type="submit" disabled={pending || !email.trim()}>Verify email</button> : null}
              {account.capabilities.recovery ? <button type="button" disabled={pending || !email.trim()} onClick={() => void beginRecovery('recover')}>Recover account</button> : null}
            </div>
          </form>
        ) : account ? (
          <p>
            Email verification and password recovery are not currently available for this site.
          </p>
        ) : <p>Loading verification and recovery capabilities…</p>}
      </section>
      {notice ? <p className="agentic-account-notice" role="status">{notice}</p> : null}
      {error ? <p className="agentic-account-error" role="alert">{error}</p> : null}
    </div>
  );
}

function identityErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.trim()
    ? cause.message
    : fallback;
}

function identityMethodLabel(method: string): string {
  switch (method) {
    case 'deterministic-starter': return 'Local development identity';
    case 'password': return 'Password';
    case 'totp': return 'Authenticator app';
    case 'webauthn': return 'Security key or passkey';
    default: return method
      .split(/[-_]/u)
      .filter(Boolean)
      .map(part => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
      .join(' ');
  }
}

export interface AgenticIdentityFlowProps {
  readonly kind: 'verify' | 'recover';
  readonly client?: ApplicationIdentityClient;
  readonly initialFlow?: ApplicationIdentityFlowView;
}

/**
 * Maintained, provider-neutral email verification and password recovery flow
 * supporting Kratos' default email -> code -> completion lifecycle, including
 * resuming an existing `?flow=<id>` query parameter.
 */
export function AgenticIdentityFlow(props: AgenticIdentityFlowProps): ReactNode {
  const { kind } = props;
  const verification = kind === 'verify';
  const contextClient = useContext(sharedApplicationIdentityClientContext());
  const session = useApplicationIdentitySession();
  const defaultClient = useMemo(
    () => props.client ?? contextClient ?? createApplicationIdentityClient(),
    [contextClient, props.client],
  );
  const [flow, setFlow] = useState<ApplicationIdentityFlowView | undefined>(props.initialFlow);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [messages, setMessages] = useState<readonly ApplicationIdentityFlowMessage[]>(
    props.initialFlow?.messages ?? [],
  );
  const [error, setError] = useState<string>();

  const enabled = verification
    ? session.data?.capabilities?.verification !== false
    : session.data?.capabilities?.recovery !== false;

  useEffect(() => {
    if (!enabled || props.initialFlow || typeof globalThis.location?.search !== 'string') return;
    const rawFlow = new URLSearchParams(globalThis.location.search).get('flow')?.trim();
    if (!rawFlow) return;
    if (rawFlow.includes('~') && !rawFlow.startsWith(`${kind}~`)) return;
    const normalizedId = rawFlow.includes('~') ? rawFlow : `${kind}~${rawFlow}`;
    if (!defaultClient.flow) return;
    const controller = new AbortController();
    setPending(true);
    setError(undefined);
    defaultClient.flow(normalizedId, { signal: controller.signal })
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setFlow(loaded);
        setMessages(loaded.messages ?? []);
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        setError(identityErrorMessage(cause, 'This link has expired. Please start again.'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [defaultClient, enabled, kind, props.initialFlow]);

  const asksForCode = flow?.fields?.some((field) => field.kind === 'code' || field.key === 'code') ?? false;

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    setCompleted(false);
    try {
      const active = flow ?? await defaultClient.beginFlow(kind);
      if (!flow) setFlow(active);
      const next = await defaultClient.transitionFlow(active.id, 'code', { email: email.trim() });
      if (next.kind === 'flow') {
        setFlow(next);
        setMessages(next.messages ?? []);
        if (next.state === 'complete') {
          const safeTarget = safeSameOriginContinuationUri(next.continuationUri);
          if (safeTarget) {
            globalThis.location?.assign(safeTarget);
            return;
          }
          setCompleted(true);
        }
      } else {
        setCompleted(true);
      }
    } catch (cause) {
      if (cause instanceof ApplicationIdentityClientError && cause.messages.length > 0) {
        setMessages(cause.messages);
      }
      setError(identityErrorMessage(
        cause,
        verification
          ? 'Could not send a verification code right now. Please try again.'
          : 'Could not send a recovery code right now. Please try again.',
      ));
    } finally {
      setPending(false);
    }
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!flow) return;
    setPending(true);
    setError(undefined);
    try {
      const next = await defaultClient.transitionFlow(flow.id, 'code', { code: code.trim() });
      if (next.kind === 'flow') {
        setFlow(next);
        setMessages(next.messages ?? []);
        if (next.state === 'complete') {
          const safeTarget = safeSameOriginContinuationUri(next.continuationUri);
          if (safeTarget) {
            globalThis.location?.assign(safeTarget);
            return;
          }
          setCompleted(true);
        }
      } else {
        setCompleted(true);
      }
    } catch (cause) {
      if (cause instanceof ApplicationIdentityClientError && cause.messages.length > 0) {
        setMessages(cause.messages);
      }
      setError(identityErrorMessage(cause, 'That code was not accepted. Check it and try again.'));
    } finally {
      setPending(false);
    }
  }

  function resetFlow() {
    setFlow(undefined);
    setCode('');
    setMessages([]);
    setError(undefined);
    setCompleted(false);
  }

  return (
    <section aria-label={verification ? 'Email verification' : 'Password recovery'}>
      <p className="eyebrow">{verification ? 'Email verification' : 'Password recovery'}</p>
      <h1 className="mt-2 text-3xl font-semibold">
        {verification ? 'Verify your email' : 'Recover your account'}
      </h1>
      {!enabled ? (
        <p className="mt-4 text-sm leading-6 text-stone-700" role="status">
          {verification
            ? 'Email verification is not currently available for this site.'
            : 'Password recovery is not currently available for this site.'}
        </p>
      ) : completed ? (
        <p className="mt-4 text-sm leading-6 text-emerald-800" role="status">
          {verification
            ? 'Your email address has been verified.'
            : 'Your account recovery step is complete.'}
        </p>
      ) : asksForCode ? (
        <form className="mt-6 grid gap-3" onSubmit={(event) => void submitCode(event)}>
          <p className="text-sm leading-6 text-stone-600">
            Enter the one-time code sent to your email address.
          </p>
          <label htmlFor={`${kind}-code`} className="text-sm font-semibold">One-time code</label>
          <input
            id={`${kind}-code`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <button className="button-link border-0" type="submit" disabled={pending || !code.trim()}>
            {pending ? 'Checking…' : verification ? 'Verify code' : 'Continue'}
          </button>
          <button className="bg-transparent text-left text-sm font-semibold text-emerald-800" type="button" onClick={resetFlow}>
            Use a different email
          </button>
        </form>
      ) : (
        <form className="mt-6 grid gap-3" onSubmit={(event) => void submitEmail(event)}>
          <p className="text-sm leading-6 text-stone-600">
            {verification
              ? 'Enter your email address to receive a verification code.'
              : 'Enter your email address to receive a recovery code. For privacy, the response does not reveal whether an account exists.'}
          </p>
          <label htmlFor={`${kind}-email`} className="text-sm font-semibold">Email address</label>
          <input
            id={`${kind}-email`}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
          <button className="button-link border-0" type="submit" disabled={pending || !email.trim()}>
            {pending ? 'Sending…' : verification ? 'Send verification code' : 'Send recovery code'}
          </button>
        </form>
      )}
      {messages.length > 0 && !completed ? (
        <div className="mt-4 text-sm text-stone-700" role={messages.some(m => m.severity === 'error') ? 'alert' : 'status'}>
          {messages.map((message, index) => <p key={`${message.code ?? 'msg'}-${index}`}>{message.text}</p>)}
        </div>
      ) : null}
      {error ? <p className="mt-4 text-sm text-red-700" role="alert">{error}</p> : null}
    </section>
  );
}
