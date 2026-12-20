import {
  type AdmitFetchRequestOptions,
  type AdmittedArchimancyFetchContext,
  type ArchimancyFetchApplicationTarget,
  admitFetchRequest,
} from '@archimancy/server';

export interface ArchimancyHonoVariables {
  readonly archimancy: AdmittedArchimancyFetchContext;
}

export interface ArchimancyHonoEnv {
  Variables: ArchimancyHonoVariables;
}

/**
 * Minimal structural Hono `Context` shape so `@archimancy/hono` works seamlessly
 * with Hono v4 without forcing a hard runtime dependency when `hono` is an
 * optional peerDependency.
 */
export interface HonoLikeContext {
  readonly req: {
    readonly raw: Request;
    readonly path: string;
  };
  readonly var: Partial<ArchimancyHonoVariables> & Readonly<Record<string, unknown>>;
  set(key: 'archimancy', value: AdmittedArchimancyFetchContext): void;
  get?(key: 'archimancy'): AdmittedArchimancyFetchContext | undefined;
}

export type HonoNext = () => Promise<void>;

export type HonoArchimancyMiddlewareHandler = (
  c: HonoLikeContext,
  next: HonoNext,
) => Promise<Response | undefined>;

export interface HonoArchimancyMiddlewareOptions extends AdmitFetchRequestOptions {
  /**
   * When `true` (default), requests targeting `basePath` (default
   * `/__archimancy/v1`) are handled directly by the admitted Archimancy gateway.
   */
  readonly handleArchimancyRoutes?: boolean;
}

/**
 * Thin Hono middleware adapter built on `@archimancy/server`'s shared
 * `admitFetchRequest(application, request)` core.
 *
 * Exposes the admitted context on typed `c.var.archimancy` AND runs downstream
 * Hono route handlers inside `admitted.run(...)` so framework-neutral server
 * helpers (`currentArchimancyServerRequest()`, `createArchimancyServerQueryOperation()`)
 * also resolve cleanly without extra wiring.
 */
export function honoArchimancyMiddleware(
  application: ArchimancyFetchApplicationTarget,
  options: HonoArchimancyMiddlewareOptions = {},
): HonoArchimancyMiddlewareHandler {
  const basePath = options.basePath ?? '/__archimancy/v1';
  const handleArchimancyRoutes = options.handleArchimancyRoutes !== false;

  return async function archimancyHonoAdmissionMiddleware(
    c: HonoLikeContext,
    next: HonoNext,
  ): Promise<Response | undefined> {
    const admitted = admitFetchRequest(application, c.req.raw, { basePath });
    c.set('archimancy', admitted);

    if (
      handleArchimancyRoutes
      && (c.req.path === basePath || c.req.path.startsWith(`${basePath}/`))
    ) {
      return admitted.handle(c.req.raw);
    }

    await admitted.run(() => next());
    return undefined;
  };
}

/**
 * Typed convenience accessor returning `c.var.archimancy` or throwing a clear
 * error if `honoArchimancyMiddleware(application)` has not been mounted.
 */
export function getArchimancyContext(c: HonoLikeContext): AdmittedArchimancyFetchContext {
  const admitted = c.var.archimancy ?? c.get?.('archimancy');
  if (!admitted) {
    throw new Error(
      'ARCHIMANCY_HONO_CONTEXT_MISSING: Register honoArchimancyMiddleware(application) before accessing c.var.archimancy.',
    );
  }
  return admitted;
}
