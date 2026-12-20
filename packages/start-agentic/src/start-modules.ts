/**
 * Agentic Start module catalog.
 *
 * A generated application records the modules it selected in the tracked
 * `.archimancy-start.json` `modules` field. This catalog is data only: it names
 * what each module contributes so the generator and `archimancy start update`
 * render exactly the selected modules and nothing for the rest. A module's
 * source files live under `templates/modules/<id>/`; everything else a module
 * contributes (schema exports, application exports, navigation and package
 * entries) is declared here and rendered into the application's ordinary
 * entry files.
 */
export interface ApplicationAgenticStartModule {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** Modules that must also be selected. Missing prerequisites are refused, never added implicitly. */
  readonly requires: readonly string[];
  /** Archimancy packages the module's own source imports; versions follow the application's Archimancy line. */
  readonly packages: readonly string[];
  /** Named exports re-exported from `src/application.ts`. */
  readonly application?: {
    readonly from: string;
    readonly exports: readonly string[];
  };
  /**
   * Drizzle schema the module owns. Its file is kept, and its export stays in
   * `src/database-schema.ts`, while the module is removed with its data
   * retained, so no migration ever drops its tables without an approved
   * data disposition.
   */
  readonly schema?: {
    readonly file: string;
    readonly from: string;
    /**
     * Names `src/database-schema.ts` re-exports, or `'all'` when the module's
     * schema file re-exports whole package schemas. drizzle-kit discovers
     * tables and enums only as top-level exports, so a module must never
     * export its tables grouped inside an object.
     */
    readonly exports: readonly string[] | 'all';
    /** Every database object the module exclusively owns. */
    readonly tables: readonly string[];
    readonly types: readonly string[];
  };
  readonly navigation: readonly {
    readonly to: string;
    readonly label: string;
  }[];
}

const modules = {
  workspaces: {
    id: 'workspaces',
    title: 'Workspaces',
    summary:
      'Multi-tenant workspaces, memberships, invitations, atomic owner bootstrap, RLS guards, and data-lifecycle requests.',
    requires: [],
    packages: ['@archimancy/workspaces', '@archimancy/data-lifecycle'],
    application: {
      from: './features/workspaces/model',
      exports: ['Workspace', 'Membership', 'Invitation', 'WorkspaceRoles'],
    },
    schema: {
      file: 'src/features/workspaces/schema.ts',
      from: './features/workspaces/schema',
      exports: [
        'Workspace',
        'Membership',
        'Invitation',
        'workspaceState',
        'workspaceRole',
        'workspaceMembershipStatus',
        'workspaceInvitationStatus',
        'applicationDataLifecycleRequests',
        'applicationDataLifecycleState',
      ],
      tables: ['workspaces', 'workspace_memberships', 'workspace_invitations', 'data_lifecycle_requests'],
      types: [
        'workspace_state',
        'workspace_role',
        'workspace_membership_status',
        'workspace_invitation_status',
        'data_lifecycle_state',
      ],
    },
    navigation: [{ to: '/workspaces', label: 'Workspaces' }],
  },
  billing: {
    id: 'billing',
    title: 'Billing & Usage',
    summary:
      'Provider-neutral plans, subscriptions, entitlements, and usage metering without vendor lock-in.',
    requires: [],
    packages: ['@archimancy/billing', '@archimancy/usage'],
    application: {
      from: './features/billing/model',
      exports: ['BillingCatalog', 'UsageAccounting'],
    },
    schema: {
      file: 'src/features/billing/schema.ts',
      from: './features/billing/schema',
      exports: 'all',
      tables: ['billing_plans', 'billing_subscriptions', 'usage_facts'],
      types: [],
    },
    navigation: [{ to: '/billing', label: 'Billing' }],
  },
  mcp: {
    id: 'mcp',
    title: 'MCP Server',
    summary:
      'Stateless Model Context Protocol server endpoint exposing authorized application operations.',
    requires: [],
    packages: ['@archimancy/mcp'],
    application: {
      from: './features/mcp/server',
      exports: ['McpServerSurface'],
    },
    navigation: [{ to: '/mcp', label: 'MCP' }],
  },
  support: {
    id: 'support',
    title: 'Support & Operations',
    summary:
      'Deterministic-first support triage with model-use opt-out enforcement and operational control surfaces.',
    requires: [],
    packages: ['@archimancy/agent-control', '@archimancy/operations-ui'],
    application: {
      from: './features/support/assistant',
      exports: ['SupportTriageAgent'],
    },
    navigation: [{ to: '/support', label: 'Support' }],
  },
  search: {
    id: 'search',
    title: 'Search',
    summary:
      'Provider-neutral search projection definitions synchronized from authoritative relational models.',
    requires: [],
    packages: ['@archimancy/search'],
    application: {
      from: './features/search/index',
      exports: ['ApplicationSearchCatalog'],
    },
    navigation: [{ to: '/search', label: 'Search' }],
  },
  integrations: {
    id: 'integrations',
    title: 'Integrations',
    summary:
      'Provider-neutral connection intent with requested scopes and server-owned provider state.',
    requires: [],
    packages: ['@archimancy/integrations'],
    application: {
      from: './features/integrations/model',
      exports: ['IntegrationConnection', 'IntegrationConnections'],
    },
    schema: {
      file: 'src/features/integrations/schema.ts',
      from: './features/integrations/schema',
      exports: [
        'IntegrationConnection',
        'integrationConnectionKind',
        'integrationConnectionState',
      ],
      tables: ['integration_connections'],
      types: ['integration_connection_kind', 'integration_connection_state'],
    },
    navigation: [{ to: '/integrations', label: 'Integrations' }],
  },
} as const satisfies Readonly<Record<string, ApplicationAgenticStartModule>>;

export const applicationAgenticStartModules: Readonly<
  Record<string, ApplicationAgenticStartModule>
> = Object.freeze(modules);

/**
 * Validates a module selection against the catalog. Unknown ids, duplicate
 * ids and missing prerequisites are refused before anything is written.
 * Returns the selection in catalog order so rendering is deterministic.
 */
export function resolveApplicationAgenticStartModules(
  selection: readonly string[],
): readonly ApplicationAgenticStartModule[] {
  const seen = new Set<string>();
  for (const id of selection) {
    if (!Object.hasOwn(applicationAgenticStartModules, id)) {
      throw new Error(
        `Unknown Agentic Start module ${JSON.stringify(id)}. Available modules: ${Object.keys(applicationAgenticStartModules).join(', ')}.`,
      );
    }
    if (seen.has(id)) {
      throw new Error(`Agentic Start module ${JSON.stringify(id)} is selected twice.`);
    }
    seen.add(id);
  }
  for (const id of selection) {
    const missing = applicationAgenticStartModules[id]?.requires.filter(
      (required) => !seen.has(required),
    ) ?? [];
    if (missing.length > 0) {
      throw new Error(
        `Agentic Start module ${JSON.stringify(id)} requires ${missing.map((required) => JSON.stringify(required)).join(', ')}. Select it explicitly.`,
      );
    }
  }
  return Object.freeze(
    Object.values(applicationAgenticStartModules).filter(({ id }) => seen.has(id)),
  );
}
