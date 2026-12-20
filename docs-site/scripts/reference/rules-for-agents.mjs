// Generates agents/rules-for-agents.mdx from the published authoring skill (`SKILL.md` and `references/rules-learned.md`),
// verifying every rule against the skill source so the documentation page and the skill cannot silently drift.
import { frontmatter, generatedNote, link, readText } from './shared.mjs';

function assertSkillAnchor(source, label, pattern) {
  if (!pattern.test(source)) {
    throw new Error(`Authoring skill drifted: expected ${label} (${pattern}) to exist in the skill source.`);
  }
}

export function renderRulesForAgents() {
  const skill = readText('packages/dev/skills/archimancy-authoring-review/SKILL.md');
  const learned = readText('packages/dev/skills/archimancy-authoring-review/references/rules-learned.md');

  const sections = [
    {
      heading: 'Choosing what to build',
      rules: [
        {
          title: 'Find the building block before writing code',
          source: skill,
          anchor: /references\/building-blocks\.md#which-package-should-i-use/u,
          reason:
            'Look the capability up in the skill\'s `references/building-blocks.md` and use the block it names. Don\'t build a parallel mechanism for something Archimancy provides.',
          doTitle: 'Do: src/application.ts',
          doCode: [
            "const routeTicket = workflow('tickets.route.v1', contract, { retries: 3, idempotencyKey: input => input.ticketId },",
            '  async ({ ticketId, team }) => { /* ... */ });',
          ],
          dontTitle: "Don't: src/application.ts",
          dontCode: [
            'for (let attempt = 0; attempt < 3; attempt++) {',
            '  try { await routeTicket(ticketId, team); break; } catch { await sleep(1000 * 2 ** attempt); }',
            '}',
          ],
        },
        {
          title: 'Use a workflow only when the work must survive a restart',
          source: skill,
          anchor: /Use `workflow\(\.\.\.\)` when execution must survive suspension\/retry\/restart/u,
          reason:
            'Keep ordinary computation as ordinary functions. Use `workflow(...)` when execution must survive suspension, retry or restart, not because a function is `async`.',
          doTitle: 'Do: src/triage.ts',
          doCode: [
            'export function teamFor(body: string) {',
            "  return body.toLowerCase().includes('invoice') ? 'billing' : 'general';",
            '}',
          ],
          dontTitle: "Don't: src/triage.ts",
          dontCode: [
            "export const teamFor = workflow('tickets.team-for.v1', contract, async ({ body }) =>",
            "  ({ team: body.toLowerCase().includes('invoice') ? 'billing' : 'general' }));",
          ],
        },
        {
          title: 'Use only public exports, and never edit installed or generated files',
          source: skill,
          anchor: /Use only documented public package exports in product code; do not patch `node_modules`/u,
          reason:
            'Import from `@archimancy/*` packages and their documented entry points. Never patch `node_modules`, generated output under `.archimancy/`, or framework internals.',
          doTitle: 'Do: src/application.ts',
          doCode: ["import { app, TransactionalDatabase } from '@archimancy/archimancy';"],
          dontTitle: "Don't: src/application.ts",
          dontCode: ["import { app } from '../node_modules/@archimancy/archimancy/dist/application-builder.js';"],
        },
        {
          title: 'Keep infrastructure choices in profiles',
          source: skill,
          anchor: /Compose application requirements through typed capability injection and concrete provider bindings/u,
          reason:
            'The program names the capabilities it needs, and each profile or environment binds a provider. That separation is what lets the same program run on your laptop and in production. Never branch on the environment in a handler, and never reach for an endpoint the profile did not bind.',
          doTitle: 'Do: src/application.ts',
          doCode: ["const provider = application.inject(TransactionalDatabase.named('support'));"],
          dontTitle: "Don't: src/application.ts",
          dontCode: ["const url = process.env.NODE_ENV === 'production' ? process.env.DATABASE_URL : 'postgres://localhost/support';"],
        },
      ],
    },
    {
      heading: 'Writing data',
      rules: [
        {
          title: 'Read, check and write one row inside `Model.edit`',
          source: learned,
          anchor: /Atomic write-and-read belongs inside `Model\.edit`/u,
          reason:
            'Outside an edit, each write commits on its own, and a later throw does not undo it. Inside `Model.edit`, reads see your writes and everything rolls back together. Put one unit of business work in one edit.',
          doTitle: 'Do: src/tickets.ts',
          doCode: [
            'await Ticket.edit(ticketId, async ticket => {',
            "  if (ticket.status === 'closed') return;",
            "  await ticket.update({ status: 'closed' });",
            '});',
          ],
          dontTitle: "Don't: src/tickets.ts",
          dontCode: [
            'const ticket = await Ticket.require(ticketId);',
            "if (ticket.value.status !== 'closed') await Ticket.update({ identity: ticketId, patch: { status: 'closed' } });",
          ],
        },
        {
          title: 'Never call an outside service while an edit holds its row',
          source: learned,
          anchor: /Never hold `FOR UPDATE` across remote cross-process writes or external calls/u,
          reason:
            '`Model.edit` locks the row until the callback returns. A slow call inside it blocks every other writer.',
          doTitle: 'Do: src/tickets.ts',
          doCode: [
            'const verdict = await scoreMessage(message);',
            'await Ticket.edit(ticketId, async ticket => { await ticket.update({ spam: verdict.spam }); });',
          ],
          dontTitle: "Don't: src/tickets.ts",
          dontCode: [
            'await Ticket.edit(ticketId, async ticket => {',
            '  const verdict = await scoreMessage(message);',
            '  await ticket.update({ spam: verdict.spam });',
            '});',
          ],
        },
        {
          title: 'Delete many rows with `deleteMany`, in batches of at most 100',
          source: learned,
          anchor: /Bulk deletes use `Model\.deleteMany\(\{ identities \}\)`/u,
          reason:
            '`Model.deleteMany({ identities })` deletes up to 100 rows as one command in one transaction. For more, delete in bounded batches; a workflow can continue across runs.',
          doTitle: 'Do: src/retention.ts',
          doCode: [
            'const thread = await Message.find({ where: { ticketId }, limit: 100 });',
            'await Message.deleteMany({ identities: thread.map(message => message.identity) });',
          ],
          dontTitle: "Don't: src/retention.ts",
          dontCode: ['for (const message of thread) await Message.delete({ identity: message.identity });'],
        },
        {
          title: 'Write `null` to clear a column; omit it to leave it unchanged',
          source: learned,
          anchor: /`null` is SQL NULL in every nullable column/u,
          reason:
            '`null` is SQL `NULL` in every nullable column. `undefined`, or an omitted property, means "leave unchanged".',
          doTitle: 'Do: src/tickets.ts',
          doCode: ['await Ticket.update({ identity: ticketId, patch: { team: null } });'],
          dontTitle: "Don't: src/tickets.ts",
          dontCode: ['await Ticket.update({ identity: ticketId, patch: { team: undefined } }); // changes nothing'],
        },
        {
          title: 'Pass models to helpers in a plain object',
          source: learned,
          anchor: /APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED/u,
          reason:
            'The compiler infers which models a helper reaches through a plain object, whether the call passes it bare or inside an object or array literal. Arrays, `Map`s, `Set`s, class instances and objects that mix models with other values are refused with `APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED`, which names the expression.',
          doTitle: 'Do: src/tickets.ts',
          doCode: [
            'const models = { Ticket, Message };',
            'await archiveThread(models, ticketId);',
            'await archiveThreads({ threads: models, audit: { Audit } }, ticketIds);',
          ],
          dontTitle: "Don't: src/tickets.ts",
          dontCode: [
            "const models = new Map([['ticket', Ticket], ['message', Message]]);",
            'await archiveThread(models, ticketId);',
          ],
        },
      ],
    },
    {
      heading: 'Compiling and checking authority',
      rules: [
        {
          title: 'Fix a compiler refusal; never hide the call it refused',
          source: skill,
          anchor: /Never bypass a compiler refusal by hiding an effect in a dynamic call, cast or hand-built context/u,
          reason:
            'A refusal means the compiler cannot prove what the code does. Don\'t get past it with a cast, a dynamic call or a hand-built context. Look the code up with `bunx archimancy explain <code>` and change the declaration.',
          doTitle: 'Do: src/application.ts',
          doCode: [
            'const scoreMessage = privateProviderOperation<SpamCheck, [InboundMessage], Promise<SpamVerdict>>(',
            "  application.inject(SpamCheck.named('inbound')), 'score');",
          ],
          dontTitle: "Don't: src/application.ts",
          dontCode: ['const scoreMessage = (globalThis as any)[clientName].score;'],
        },
        {
          title: 'Read configuration at module scope, not inside a workflow callback',
          source: learned,
          anchor: /Avoid optional-chaining env ternaries inside `application\.workflow\(\.\.\.\)` callbacks/u,
          reason:
            'An expression such as `process.env.X?.trim()` inside a workflow callback can run while the compiler discovers the program. Read configuration in a module-scope helper, or pass it in through the input or a typed configuration value.',
          doTitle: 'Do: src/application.ts',
          doCode: [
            "function spamThreshold() { return Number(process.env.SPAM_THRESHOLD ?? '0.9'); }",
            "const screen = workflow('messages.screen.v1', contract, async input => ({ spam: input.score >= spamThreshold() }));",
          ],
          dontTitle: "Don't: src/application.ts",
          dontCode: [
            "const screen = workflow('messages.screen.v1', contract, async input =>",
            '  ({ spam: input.score >= Number(process.env.SPAM_THRESHOLD?.trim()) }));',
          ],
        },
        {
          title: 'Take identity from the admitted principal, never from the payload',
          source: skill,
          anchor: /Payload tenant IDs are not admitted identity/u,
          reason:
            'An id in the request body is data the caller chose. Authorize with the principal Archimancy admitted.',
          doTitle: 'Do: src/application.ts',
          doCode: ["authorize: (_request, context) => context.principal.roles?.includes('support-lead') === true,"],
          dontTitle: "Don't: src/application.ts",
          dontCode: ["authorize: request => request.input.role === 'support-lead',"],
        },
      ],
    },
    {
      heading: 'Testing and framework defects',
      rules: [
        {
          title: 'Test behavior through public operations',
          source: skill,
          anchor: /Use source-owned journeys for user-observable behavior through public operations and normal admission/u,
          reason:
            `Exercise what a user can do through the application's own functions, routes and ${link('journeys', 'test/journeys')}. Seed starting state as fixtures, then call the real operation. Writing the result rows yourself skips admission and proves nothing about the real write path.`,
          doTitle: 'Do: test/tickets.test.ts',
          doCode: [
            "const result = await runtime.execute({ commandId: 'route-t-1', now, operation: () => routeTicket('t-1', 'billing') });",
            "expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ team: 'billing' });",
          ],
          dontTitle: "Don't: test/tickets.test.ts",
          dontCode: [
            "await db.update(tickets).set({ team: 'billing' }).where(eq(tickets.id, 't-1'));",
            "expect(await Ticket.get('t-1')).toMatchObject({ value: { team: 'billing' } });",
          ],
          after: `The complete example is on ${link('Test fakes', 'test/test-fakes')}.`,
        },
        {
          title: "When Archimancy is wrong, reproduce it; don't route around it",
          source: skill,
          anchor: /build a minimal neutral reproduction from public calls only/u,
          reason:
            "If a public API used as documented still refuses, write the smallest reproduction from public calls, with one passing and one failing case, and report it. Don't patch installed packages or add a parallel mechanism to the product.",
        },
      ],
    },
    {
      heading: 'Production scaling and cost pitfalls',
      rules: [
        {
          title: 'Use bounded time-first keyset sweeps instead of full scans or correlated NOT EXISTS',
          source: learned,
          anchor: /bounded time-first keyset-cursor sweeps/u,
          reason:
            'On large tables, scanning by `(pk, timestamp)` or running correlated `NOT EXISTS` across archival/retention windows pegs PostgreSQL CPU at 100%. Pair a `(timestamp, pk...)` B-tree index with a time-first keyset cursor and bounded `LIMIT` batches.',
        },
        {
          title: 'Batch durable workflows instead of per-item child-workflow fan-out loops',
          source: learned,
          anchor: /Batch durable workflows instead of per-item child-workflow fan-out/u,
          reason:
            'Spawning one child workflow per item inside a loop multiplies queue writes, WAL volume, and storage API churn by the item count. Process bounded chunks inside one durable step and reserve child workflows for genuine isolation boundaries.',
        },
        {
          title: 'Set explicit schedule overlap and maxRunAge, and keep feed handlers ingest-only',
          source: learned,
          anchor: /explicit schedule `overlap` and `maxRunAge`/u,
          reason:
            'Declare an explicit `overlap` policy (such as `skip`) and bounded `maxRunAge` on every schedule so slow runs never stampede. Keep feed handlers limited to idempotent ingest and cursor advancement; offload enrichment to durable workflows.',
        },
        {
          title: 'Precompute read-heavy rollups and separate authoritative 404s from transient outages',
          source: learned,
          anchor: /Strictly separate authoritative `404` not-found responses from transient outage/u,
          reason:
            'Serve unfiltered summary views and rollups from precomputed tables instead of live multi-CTE joins, and never collapse `503`/timeout failures into `null`/`404` inside SSR loaders.',
        },
      ],
    },
  ];

  let ruleNumber = 0;
  const body = [];
  for (const section of sections) {
    body.push(`## ${section.heading}`, '');
    for (const rule of section.rules) {
      assertSkillAnchor(rule.source, rule.title, rule.anchor);
      ruleNumber += 1;
      body.push(`### ${ruleNumber}. ${rule.title}`, '', rule.reason, '');
      if (rule.doCode && rule.dontCode) {
        body.push(`\`\`\`ts title="${rule.doTitle}"`, ...rule.doCode, '```', '');
        body.push(`\`\`\`ts title="${rule.dontTitle}"`, ...rule.dontCode, '```', '');
      }
      if (rule.after) {
        body.push(rule.after, '');
      }
    }
  }

  return [
    frontmatter(
      'Rules agents should follow',
      "Use this page for the rules a coding agent must follow when writing or reviewing Archimancy code, each with a do and a don't example.",
    ),
    "import { CardGrid, LinkCard } from '@astrojs/starlight/components';",
    '',
    'This page lists the rules a coding agent follows when it writes or reviews Archimancy code, each with a do and',
    "a don't example. Every rule keeps code that compiles, or nearly compiles, from failing later at run time. An",
    'agent working in an Archimancy repository follows all of them.',
    '',
    `They come directly from the ${link('authoring skill', 'agents/authoring-skill')} (\`SKILL.md\` and`,
    '`references/rules-learned.md`). Use this page when you review an agent\'s change, or when you write',
    'instructions for your own agent.',
    '',
    generatedNote('the published authoring skill (`SKILL.md` and `references/rules-learned.md`)'),
    '',
    'The rules are grouped by when they come up: choosing what to build, writing data, getting past the compiler',
    'and checking authority, and testing. Each rule pairs a short reason with what to do and what not to do, using',
    `the support inbox's \`Ticket\` and \`Message\` models from ${link('Models and migrations', 'building-blocks/data/models-and-migrations')}.`,
    '',
    ...body,
    '## Next',
    '',
    '<CardGrid>',
    '  <LinkCard title="Install the authoring skill" description="Put these rules where your agent reads them." href="/agents/authoring-skill/" />',
    '  <LinkCard title="Build with your agent" description="The prompt, and how to check the agent\'s work." href="/agents/build-with-your-agent/" />',
    '  <LinkCard title="Diagnostics" description="Every diagnostic code, its cause and its fix." href="/reference/diagnostics/" />',
    '</CardGrid>',
  ].join('\n');
}
