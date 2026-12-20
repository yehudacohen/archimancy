import {
  type ApplicationApprovalPageView,
  type ApplicationApprovalRoutesOptions,
  createApplicationApprovalRoutes,
} from '@archimancy/identity/server';
import { oryKratosSignInUrl } from './account-routes.js';

export type OryApprovalPageView = ApplicationApprovalPageView;

export interface OryApprovalRoutesOptions extends ApplicationApprovalRoutesOptions {
  /** The signed-in identity subject of this browser request (the Kratos identity ID), or undefined. */
  readonly session: (request: Request) => Promise<string | undefined>;
  /**
   * Sign-in URL for a browser without a session; it returns to `returnTo`.
   * Defaults to the account sign-in page (`createOryKratosAccountRoutes`).
   */
  readonly signIn?: (returnTo: string) => string;
}

/**
 * Call-approval pages for an IdentityProvider `handle` over a Kratos session.
 * `GET <base>/<id>` shows the review to the signed-in person who started the
 * call, and `POST <base>/<id>` approves or denies it; a browser without a
 * session goes to the account sign-in page. Returns undefined for other paths.
 */
export function createOryApprovalRoutes(options: OryApprovalRoutesOptions) {
  return createApplicationApprovalRoutes({ ...options, signIn: options.signIn ?? oryKratosSignInUrl });
}
