import type { ApplicationModelViewContext } from '@archimancy/archimancy';
import { type } from 'arktype';
import { eq } from 'drizzle-orm';
import { application } from './app';
import { database } from './providers';
import { Item, Retention } from './schema';

const Input = type({ id: 'string' });
const Output = type({ id: 'string' }).array();
const StatusOutput = type({ value: 'string' });
const budgets = { timeoutMs: 2000, maxRows: 101, maxResultBytes: 1000000 };

export function installReadSurfaces() {
  const ReadItems = Item.view(
    {
      input: Input,
      output: Output,
      database,
      reads: [Retention],
      authorize: ({ principal }) => principal.id.length > 0,
      budgets,
    },
    listItems,
  );
  const Dashboard = Item.view(
    {
      input: Input,
      output: StatusOutput,
      database,
      authorize: ({ principal }) => principal.id.length > 0,
    },
    async function loadDashboard(input) {
      return { value: `baseline:${input.id}` };
    },
  );
  const Status = Retention.view(
    {
      input: Input,
      output: StatusOutput,
      database,
      authorize: ({ principal }) => principal.id.length > 0,
    },
    async function loadStatus(input) {
      return { value: input.id };
    },
  );
  application.role('authenticated').can(ReadItems, Dashboard, Status);
  return { ReadItems, Dashboard, Status };
}

async function listItems(input: typeof Input.infer, context: ApplicationModelViewContext) {
  return Output.assert(await readPage(input, context));
}

async function readPage(input: typeof Input.infer, context: ApplicationModelViewContext) {
  const client = context.database(database);
  return client.select({ id: Item.id }).from(Item)
    .innerJoin(Retention, eq(Retention.id, Item.id))
    .where(eq(Item.id, input.id))
    .limit(1);
}
