import starlight from '@astrojs/starlight';
import mermaid from 'astro-mermaid';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://archimancy.com',
  // Pages that were merged into another keep their old addresses working.
  redirects: {
    '/learn/start-here/build-it-with-your-agent': '/agents/build-with-your-agent',
    '/learn/develop/agent-development-loop': '/agents/build-with-your-agent',
    '/learn/why/one-program-many-infrastructures': '/learn/why/dependency-injection-for-infrastructure',
    '/deploy/aws-eks': '/runtimes/aws-eks',
    '/operate/operations-console-and-operator-mcp': '/building-blocks/modules/operations-console',
  },
  integrations: [
    // Diagrams stay as Mermaid text in the page source, readable by agents and rendered for people.
    mermaid({
      theme: 'base',
      autoTheme: false,
      mermaidConfig: {
        flowchart: {
          curve: 'basis',
          nodeSpacing: 32,
          rankSpacing: 44,
          padding: 12,
          htmlLabels: true,
        },
        themeVariables: {
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          fontSize: '14px',
          primaryColor: '#0e223a',
          primaryTextColor: '#F8FBFF',
          primaryBorderColor: '#66F2CE',
          lineColor: '#66F2CE',
          secondaryColor: '#142c49',
          tertiaryColor: '#071525',
        },
      },
    }),
    starlight({
      title: 'Archimancy',
      description: 'Conjure castles, not huts. Describe your distributed application as one typed graph in TypeScript.',
      logo: {
        light: './src/assets/brand/archimancy-logo-light.svg',
        dark: './src/assets/brand/archimancy-logo-dark.svg',
        replacesTitle: true,
      },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/theme.css'],
      components: {
        SocialIcons: './src/components/SocialIcons.astro',
      },
      head: [
        {
          tag: 'link',
          attrs: { rel: 'icon', href: '/favicon.ico', sizes: '16x16 32x32 48x48' },
        },
        {
          tag: 'link',
          attrs: { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml', sizes: 'any' },
        },
        {
          tag: 'link',
          attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:title', content: 'Archimancy — Conjure castles, not huts.' },
        },
        {
          tag: 'meta',
          attrs: {
            property: 'og:description',
            content: 'Describe your distributed application as one typed graph in TypeScript.',
          },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image', content: 'https://archimancy.com/social-card.png' },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image:width', content: '1200' },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image:height', content: '630' },
        },
        {
          tag: 'meta',
          attrs: { name: 'twitter:card', content: 'summary_large_image' },
        },
        {
          tag: 'meta',
          attrs: { name: 'twitter:image', content: 'https://archimancy.com/social-card.png' },
        },
      ],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/yehudacohen/archimancy',
        },
      ],
      sidebar: [
        {
          label: "Learn",
          items: [
            {
              label: "Start here",
              items: [
                { label: "What is Archimancy", slug: 'learn/start-here/what-is-archimancy' },
                { label: "Quickstart", slug: 'learn/start-here/quickstart' },
                { label: "Build it with your agent", slug: 'agents/build-with-your-agent' },
                { label: "How it works", slug: 'learn/start-here/how-it-works' },
                { label: "Choose a starting point", slug: 'learn/start-here/choose-a-starting-point' },
              ],
            },
            {
              label: "Starters",
              collapsed: true,
              items: [
                { label: "Agentic Start", slug: 'learn/starters/agentic-start' },
                { label: "Web app and API starters", slug: 'learn/starters/web-and-api-starters' },
                { label: "Own and customize generated code", slug: 'learn/starters/own-and-customize' },
                { label: "Keep a starter-based app up to date", slug: 'learn/starters/keep-up-to-date' },
              ],
            },
            {
              label: "Why Archimancy",
              collapsed: true,
              items: [
                { label: "Dependency injection for infrastructure", slug: 'learn/why/dependency-injection-for-infrastructure' },
                { label: "Lineage: from Spring to infrastructure as code", slug: 'learn/why/from-spring-to-infrastructure' },
                { label: "How it compares", slug: 'learn/why/how-it-compares' },
              ],
            },
            {
              label: "Tutorial: build a product",
              collapsed: false,
              items: [
                { label: "1. Your first model and live query", slug: 'learn/tutorial/01-model-and-live-query' },
                { label: "2. Commands, events and views", slug: 'learn/tutorial/02-commands-events-views' },
                { label: "3. A durable workflow", slug: 'learn/tutorial/03-durable-workflow' },
                { label: "4. Identity, roles and approvals", slug: 'learn/tutorial/04-identity-roles-approvals' },
                { label: "5. An agent tool over MCP", slug: 'learn/tutorial/05-agent-tool-over-mcp' },
                { label: "6. Run on Local, deploy to Kubernetes", slug: 'learn/tutorial/06-local-then-kubernetes' },
                { label: "7. Test it with journeys", slug: 'learn/tutorial/07-test-with-journeys' },
              ],
            },
            {
              label: "Concepts",
              collapsed: true,
              items: [
                { label: "The application graph", slug: 'learn/concepts/application-graph' },
                { label: "Composition: how your program becomes processes", slug: 'learn/concepts/composition-and-deployment' },
                { label: "Profiles, providers and injection", slug: 'learn/concepts/profiles-providers-injection' },
                { label: "Authority: principals, roles, grants and approvals", slug: 'learn/concepts/authority' },
                { label: "Effects, receipts and unknown outcomes", slug: 'learn/concepts/effects-and-unknown-outcomes' },
                { label: "Delivery and consistency guarantees", slug: 'learn/concepts/delivery-and-consistency' },
                { label: "Metadata-driven applications", slug: 'learn/concepts/metadata-driven-applications' },
              ],
            },
            {
              label: "Develop",
              collapsed: true,
              items: [
                { label: "Local development", slug: 'learn/develop/local-development' },
                { label: "Biomancy: live edits without restarts", slug: 'learn/develop/biomancy' },
              ],
            },
          ],
        },
        {
          label: "Building blocks",
          items: [
            { label: "Choose a building block", slug: 'building-blocks/choose' },
            {
              label: "Data",
              collapsed: true,
              items: [
                { label: "Data overview", slug: 'building-blocks/data/overview' },
                { label: "Models and migrations", slug: 'building-blocks/data/models-and-migrations' },
                { label: "Queries and live views", slug: 'building-blocks/data/queries-and-live-views' },
                { label: "Search indexes and projections", slug: 'building-blocks/data/search' },
                { label: "Object storage and artifacts", slug: 'building-blocks/data/object-storage-and-artifacts' },
                { label: "Analytics and lakehouse", slug: 'building-blocks/data/analytics-and-lakehouse' },
                { label: "Data lifecycle", slug: 'building-blocks/data/data-lifecycle' },
              ],
            },
            {
              label: "Behavior",
              collapsed: true,
              items: [
                { label: "Behavior overview", slug: 'building-blocks/behavior/overview' },
                { label: "Commands and operations", slug: 'building-blocks/behavior/commands-and-operations' },
                { label: "Events, streams and feeds", slug: 'building-blocks/behavior/events-streams-and-feeds' },
                { label: "Batch and stream processing", slug: 'building-blocks/behavior/batch-and-stream-processing' },
                { label: "Jobs", slug: 'building-blocks/behavior/jobs' },
                { label: "Workflows", slug: 'building-blocks/behavior/workflows' },
                { label: "Sagas", slug: 'building-blocks/behavior/sagas' },
                { label: "Schedules", slug: 'building-blocks/behavior/schedules' },
                { label: "Actors", slug: 'building-blocks/behavior/actors' },
              ],
            },
            {
              label: "Lifecycle management",
              collapsed: true,
              items: [
                { label: "Managed models and reconciliation", slug: 'building-blocks/lifecycle/managed-models-and-reconciliation' },
                { label: "Operators and custom resources", slug: 'building-blocks/lifecycle/operators-and-custom-resources' },
                { label: "Kubernetes resources with TypeKro", slug: 'building-blocks/lifecycle/kubernetes-resources-with-typekro' },
              ],
            },
            {
              label: "Interfaces",
              collapsed: true,
              items: [
                { label: "HTTP routes and gateways", slug: 'building-blocks/interfaces/http-routes-and-gateways' },
                { label: "Web apps", slug: 'building-blocks/interfaces/web-apps' },
                { label: "Server adapters", slug: 'building-blocks/interfaces/server-adapters' },
                { label: "MCP servers and tools", slug: 'building-blocks/interfaces/mcp-servers-and-tools' },
                { label: "Inbound webhooks", slug: 'building-blocks/interfaces/inbound-webhooks' },
                { label: "Notifications and email", slug: 'building-blocks/interfaces/notifications-and-email' },
              ],
            },
            {
              label: "Identity & access",
              collapsed: true,
              items: [
                { label: "Identity and access overview", slug: 'building-blocks/identity/overview' },
                { label: "Identity, sessions and OAuth", slug: 'building-blocks/identity/identity-sessions-oauth' },
                { label: "Roles and authorization", slug: 'building-blocks/identity/roles-and-authorization' },
                { label: "Approvals and review queues", slug: 'building-blocks/identity/approvals-and-review-queues' },
                { label: "Workspaces and multi-tenancy", slug: 'building-blocks/identity/workspaces-and-multi-tenancy' },
                { label: "Secrets and configuration", slug: 'building-blocks/identity/secrets-and-configuration' },
              ],
            },
            {
              label: "AI & agents",
              collapsed: true,
              items: [
                { label: "AI and agents overview", slug: 'building-blocks/ai/overview' },
                { label: "AI models and tools", slug: 'building-blocks/ai/models-and-tools' },
                { label: "Agents and agent profiles", slug: 'building-blocks/ai/agents-and-profiles' },
                { label: "Conversations and memory", slug: 'building-blocks/ai/conversations-and-memory' },
                { label: "Managed-agent control", slug: 'building-blocks/ai/managed-agent-control' },
                { label: "Code agents and workspaces", slug: 'building-blocks/ai/code-agents-and-workspaces' },
                { label: "Research, web search and retrieval", slug: 'building-blocks/ai/research-search-retrieval' },
                { label: "Knowledge sources and indexing", slug: 'building-blocks/ai/knowledge-sources' },
                { label: "Typed ML models", slug: 'building-blocks/ai/typed-ml-models' },
                { label: "Evaluations", slug: 'building-blocks/ai/evaluations' },
                { label: "Browser actors", slug: 'building-blocks/ai/browser-actors' },
              ],
            },
            {
              label: "Product modules",
              collapsed: true,
              items: [
                { label: "Documents and publication", slug: 'building-blocks/modules/documents-and-publication' },
                { label: "Billing, plans and entitlements", slug: 'building-blocks/modules/billing-plans-entitlements' },
                { label: "Usage, quotas and costs", slug: 'building-blocks/modules/usage-quotas-costs' },
                { label: "Integrations", slug: 'building-blocks/modules/integrations' },
                { label: "Operations console", slug: 'building-blocks/modules/operations-console' },
              ],
            },
            {
              label: "Edge",
              collapsed: true,
              items: [
                { label: "Satellites", slug: 'building-blocks/edge/satellites' },
              ],
            },
          ],
        },
        {
          label: "Runtimes",
          items: [
            { label: "What a runtime is", slug: 'runtimes/overview' },
            { label: "Local runtime", slug: 'runtimes/local' },
            { label: "AWS EKS runtime", slug: 'runtimes/aws-eks' },
            { label: "Satellite runtime", slug: 'runtimes/satellite' },
            { label: "Operator runtimes", slug: 'runtimes/operator' },
            { label: "Environments, profiles and installations", slug: 'runtimes/environments-profiles-installations' },
            { label: "Build your own runtime", slug: 'runtimes/build-your-own' },
          ],
        },
        {
          label: "Deploy & operate",
          items: [
            {
              label: "Deploy",
              items: [
                { label: "Deploy to Kubernetes", slug: 'deploy/kubernetes' },
                { label: "Deploy to AWS EKS", slug: 'runtimes/aws-eks' },
                { label: "Read a deployment plan", slug: 'deploy/read-a-deployment-plan' },
                { label: "Container images", slug: 'deploy/container-images' },
                { label: "Upgrades and state migration", slug: 'deploy/upgrades-and-state-migration' },
              ],
            },
            {
              label: "Operate",
              collapsed: true,
              items: [
                { label: "Observability and causal timelines", slug: 'operate/observability' },
                { label: "Operations console and operator MCP", slug: 'building-blocks/modules/operations-console' },
                { label: "Replay, dead letters and recovery", slug: 'operate/replay-dead-letters-recovery' },
                { label: "Troubleshooting", slug: 'operate/troubleshooting' },
              ],
            },
            {
              label: "Test",
              collapsed: true,
              items: [
                { label: "Journeys", slug: 'test/journeys' },
                { label: "Provider conformance", slug: 'test/provider-conformance' },
                { label: "Test fakes", slug: 'test/test-fakes' },
              ],
            },
            {
              label: "Extend",
              collapsed: true,
              items: [
                { label: "Write a provider", slug: 'extend/write-a-provider' },
                { label: "Write a module", slug: 'extend/write-a-module' },
                { label: "Package and distribute", slug: 'extend/package-and-distribute' },
                { label: "Create and contribute a starter", slug: 'extend/create-and-contribute-a-starter' },
              ],
            },
          ],
        },
        {
          label: "Agents",
          items: [
            { label: "Build with your agent", slug: 'agents/build-with-your-agent' },
            { label: "Install the authoring skill", slug: 'agents/authoring-skill' },
            { label: "llms.txt and markdown pages", slug: 'agents/llms-txt-and-markdown' },
            { label: "Rules agents should follow", slug: 'agents/rules-for-agents' },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "CLI", slug: 'reference/cli' },
            { label: "Provider catalog", slug: 'reference/provider-catalog' },
            { label: "Packages", slug: 'reference/packages' },
            { label: "Public contract", slug: 'reference/public-contracts' },
            { label: "Diagnostics", slug: 'reference/diagnostics' },
            { label: "Configuration and environment variables", slug: 'reference/configuration' },
            { label: "Glossary", slug: 'reference/glossary' },
            {
              label: "Upgrade guides",
              collapsed: true,
              items: [
                { label: "Changelog", slug: 'reference/upgrade/changelog' },
              ],
            },
          ],
        },
        {
          label: "About",
          items: [
            { label: "Built on", slug: 'about/built-on' },
            { label: "Project status and maturity", slug: 'about/project-status' },
            { label: "Contribute to Archimancy", slug: 'about/contribute-to-archimancy' },
            { label: "License and security", slug: 'about/license-and-security' },
          ],
        },
      ],
    }),
  ],
});
