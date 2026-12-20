import { app, applicationGraphFor, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import type {
  ApplicationCommandHandlerNode,
  ApplicationCommandNode,
  ApplicationGatewayNode,
  ApplicationModelNode,
  ApplicationProviderNode,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { generatedGatewaySource } from '../src/application-reactive/index.js';

describe('compiler gateway command receipt contract emission', () => {
  it('emits outputSchema and idempotencyKey for app.command(...) and Model.operation(...) in generated command gateways', () => {
    const ordersTable = model('neutral_orders', {
      id: field.text('id').primaryKey(),
      status: field.text('status').notNull(),
      totalCents: field.integer('total_cents').notNull(),
      generation: field.integer('generation').notNull().default(0),
    }, { name: 'Order' });
    const adjustmentsTable = model('neutral_order_adjustments', {
      id: field.uuid('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      requestDigest: field.text('request_digest').notNull().default(''),
      generation: field.integer('generation').notNull().default(0),
      outcome: field.text('outcome').notNull().default('rejected'),
      rejectionCode: field.text('rejection_code').notNull().default(''),
      operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
      operatedAt: field.timestamp('operated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    }, { name: 'OrderAdjustment' });

    const application = app('neutral-gateway-receipts');
    const database = application.database.postgres('orders', { schema: { ordersTable, adjustmentsTable } });
    const Order = application.model(ordersTable, { name: 'Order', database });
    const OrderAdjustment = application.model(adjustmentsTable, { name: 'OrderAdjustment', database });

    const submitOrder = application.command(
      'orders.submit.v1',
      {
        model: Order,
        input: type({ orderId: 'string > 0', amountCents: 'number.integer > 0', '+': 'reject' }),
        output: type({ orderId: 'string', status: '"submitted"', totalCents: 'number.integer', '+': 'reject' }),
        key: (input) => input.orderId,
        idempotencyKey: (input) => `submit:${input.orderId}`,
      },
      async (target, input) => {
        target.patch({ spec: { status: 'submitted', totalCents: input.amountCents } });
        return { orderId: input.orderId, status: 'submitted', totalCents: input.amountCents };
      },
    );

    const adjustOrder = Order.operation(
      'adjust',
      {
        input: type({ request: { orderId: 'string > 0', deltaCents: 'number.integer' }, '+': 'reject' }),
        record: OrderAdjustment,
      },
      async ({ request }, context) => {
        const current = await context.target(request.orderId);
        current.update({ totalCents: (current.value?.totalCents ?? 0) + request.deltaCents });
        return { outcome: 'adjusted' };
      },
    );

    const operator = application.role('operator');
    operator.can(submitOrder);
    operator.can(adjustOrder);

    application.gateway('public', {
      commands: [submitOrder, adjustOrder],
      authorizeCommand: () => true,
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected compiled application graph.');
    const gateway = graph.nodes.find((node): node is ApplicationGatewayNode => node.kind === 'gateway' && node.name === 'public');
    if (!gateway) throw new Error('Expected public gateway node.');
    const eventLog = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.interface === 'EventLog');
    if (!eventLog) throw new Error('Expected EventLog provider node.');

    const handlers = graph.nodes.filter((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler');
    const commands = gateway.commands.map((ref) => {
      const handler = handlers.find((candidate) => candidate.id === ref.handler.nodeId);
      if (!handler) throw new Error(`Missing command handler ${ref.handler.nodeId}`);
      const command = graph.nodes.find((node): node is ApplicationCommandNode => node.kind === 'command' && node.id === handler.command.nodeId);
      const modelNode = graph.nodes.find((node): node is ApplicationModelNode => node.kind === 'model' && node.id === handler.model.nodeId);
      if (!command || !modelNode?.runtime) throw new Error(`Missing command or runtime model for ${handler.id}`);
      return { handler, command, model: { ...modelNode, runtime: modelNode.runtime } };
    });

    const catalog = compileApplicationOperationCatalog(graph);
    const source = generatedGatewaySource(
      graph,
      gateway,
      [],
      commands,
      [],
      catalog,
      eventLog,
      [],
      'local',
      createApplicationRequiredNativeEnvironment(),
    );

    expect(source).toContain('id: "orders.submit.v1"');
    expect(source).toContain('outputSchema: ');
    expect(source).toContain('"totalCents"');
    expect(source).toContain('idempotencyKey: ');
    expect(source).toContain('id: "models.OrderAdjustment.create.v1"');
    expect(source).toContain('input["id"]');
  });
});
