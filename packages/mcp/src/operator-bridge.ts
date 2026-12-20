export interface OperatorMcpSurfaceDescriptor {
  readonly gatewayName: string;
  readonly gatewayId: string;
  readonly consoleBasePath: string;
  readonly operatorRole: string;
  readonly observerRole: string;
  readonly readOperationIds: readonly string[];
  readonly commandOperationIds: readonly string[];
  readonly readOnlyMcpPath: string;
  readonly approvalGatedMcpPath?: string;
}

export interface OperatorConsoleSessionPrincipal {
  readonly id: string;
  readonly roles: readonly string[];
  readonly authorizationVersion?: string;
}

export interface OperatorConsoleGatewayReceiver {
  handle(request: Request): Promise<Response> | Response;
}

export type OperatorConsoleReceiver = OperatorConsoleGatewayReceiver | string;

export interface BindOperatorConsoleBridgeOptions {
  /**
   * Single canonical owning `gateway.admin-operations` receiver — either an
   * in-process `{ handle(request) }` gateway or an internal cluster base URL.
   */
  readonly receiver: OperatorConsoleReceiver;
  /** Optional custom fetch implementation when `receiver` is a base URL. */
  readonly fetch?: typeof globalThis.fetch;
  /** Resolves the signed-in browser operator principal from the incoming request. */
  readonly resolveSession: (
    request: Request,
  ) =>
    | Promise<OperatorConsoleSessionPrincipal | null | undefined>
    | OperatorConsoleSessionPrincipal
    | null
    | undefined;
  /** Require `x-archimancy-csrf: 1` on operator mutations (default: `true`). */
  readonly requireCsrfHeader?: boolean;
  /** Optional hook to attach trusted internal headers when forwarding to the owning gateway. */
  readonly forwardHeaders?: (
    request: Request,
    principal: OperatorConsoleSessionPrincipal,
  ) => Readonly<Record<string, string>>;
}

export interface OperatorConsoleBridge {
  readonly basePath: string;
  readonly gatewayId: string;
  readonly surface: OperatorMcpSurfaceDescriptor;
  matches(request: Request): boolean;
  handle(request: Request): Promise<Response>;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function normalizeBasePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed.startsWith('/')) {
    throw new Error(`OPERATOR_CONSOLE_BASE_PATH_INVALID: Console bridge basePath must start with "/" (got ${JSON.stringify(path)}).`);
  }
  return trimmed.endsWith('/') && trimmed.length > 1 ? trimmed.slice(0, -1) : trimmed;
}

function jsonResponse(status: number, body: Readonly<Record<string, unknown>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function parseConsoleRoute(
  pathname: string,
  basePath: string,
): { readonly kind: 'read' | 'command'; readonly operationId: string } | undefined {
  if (!pathname.startsWith(`${basePath}/`)) return undefined;
  const relative = pathname.slice(basePath.length + 1);
  if (relative.startsWith('reads/')) {
    const encoded = relative.slice('reads/'.length);
    if (!encoded) return undefined;
    return { kind: 'read', operationId: decodeURIComponent(encoded) };
  }
  if (relative.startsWith('commands/')) {
    const encoded = relative.slice('commands/'.length);
    if (!encoded) return undefined;
    return { kind: 'command', operationId: decodeURIComponent(encoded) };
  }
  return undefined;
}

/**
 * Bridges a signed-in browser operator console onto the SINGLE canonical owning
 * `gateway.admin-operations` receiver without duplicating operator operations
 * onto a second public generated gateway (preventing `ambiguous receivers`).
 */
export function bindOperatorConsoleBridge(
  surface: OperatorMcpSurfaceDescriptor,
  options: BindOperatorConsoleBridgeOptions,
): OperatorConsoleBridge {
  const basePath = normalizeBasePath(surface.consoleBasePath);
  const requireCsrfHeader = options.requireCsrfHeader !== false;
  const allowedReads = new Set(surface.readOperationIds);
  const allowedCommands = new Set(surface.commandOperationIds);

  const dispatchToReceiver = async (request: Request): Promise<Response> => {
    if (typeof options.receiver === 'string') {
      const send = options.fetch ?? globalThis.fetch;
      return send(request);
    }
    return options.receiver.handle(request);
  };

  const matches = (request: Request): boolean => {
    const url = new URL(request.url);
    return url.pathname === basePath || url.pathname.startsWith(`${basePath}/`);
  };

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const parsed = parseConsoleRoute(url.pathname, basePath);
    if (!parsed) {
      return jsonResponse(404, { error: 'not_found', message: 'Unknown operator console route.' });
    }

    const isAllowed = parsed.kind === 'read'
      ? allowedReads.has(parsed.operationId)
      : allowedCommands.has(parsed.operationId);
    if (!isAllowed) {
      return jsonResponse(404, {
        error: 'operation_not_exposed',
        operationId: parsed.operationId,
        gatewayId: surface.gatewayId,
      });
    }

    const principal = await options.resolveSession(request);
    if (!principal?.id.trim()) {
      return jsonResponse(401, {
        error: 'unauthenticated',
        message: 'Operator console access requires a signed-in principal.',
      });
    }

    const hasOperatorRole = principal.roles.includes(surface.operatorRole);
    const hasObserverRole = principal.roles.includes(surface.observerRole);
    if (parsed.kind === 'read' && !hasOperatorRole && !hasObserverRole) {
      return jsonResponse(403, {
        error: 'forbidden',
        message: `Operator read requires role "${surface.observerRole}" or "${surface.operatorRole}".`,
      });
    }
    if (parsed.kind === 'command' && !hasOperatorRole) {
      return jsonResponse(403, {
        error: 'forbidden',
        message: `Operator command requires role "${surface.operatorRole}".`,
      });
    }

    if (parsed.kind === 'command') {
      if (request.method !== 'POST') {
        return jsonResponse(405, {
          error: 'method_not_allowed',
          message: 'Operator commands must be invoked with POST.',
        });
      }
      if (requireCsrfHeader && request.headers.get('x-archimancy-csrf') !== '1') {
        return jsonResponse(403, {
          error: 'csrf_required',
          message: 'Operator console mutations require the same-origin x-archimancy-csrf: 1 header.',
        });
      }
    }

    const receiverBase = typeof options.receiver === 'string'
      ? options.receiver.replace(/\/+$/u, '')
      : url.origin;
    const targetPath = parsed.kind === 'read'
      ? `/__archimancy/internal/v1/operations/reads/${encodeURIComponent(parsed.operationId)}`
      : `/__archimancy/internal/v1/operations/commands/${encodeURIComponent(parsed.operationId)}`;
    const targetUrl = new URL(`${targetPath}${url.search}`, receiverBase);

    const headers = new Headers();
    for (const [name, value] of request.headers.entries()) {
      if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) {
        headers.append(name, value);
      }
    }
    headers.set('x-archimancy-operator-bridge', surface.gatewayId);
    headers.set('x-archimancy-operator-principal', principal.id);
    headers.set('x-archimancy-operator-roles', principal.roles.join(','));
    if (options.forwardHeaders) {
      for (const [name, value] of Object.entries(options.forwardHeaders(request, principal))) {
        headers.set(name, value);
      }
    }

    const body = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null
      ? await request.arrayBuffer()
      : undefined;
    return dispatchToReceiver(new Request(targetUrl, {
      method: request.method,
      headers,
      ...(body ? { body } : {}),
    }));
  };

  return Object.freeze({
    basePath,
    gatewayId: surface.gatewayId,
    surface,
    matches,
    handle,
  });
}
