import {
  app,
  applicationGraphFor,
  type ApplicationModelSnapshot,
  defineApplicationCapabilityImplementation,
  postgres,
  trustedContext,
} from '@archimancy/archimancy';
import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationNotificationDeliveryInput,
  type ApplicationNotificationDeliveryReceipt,
  ApplicationNotificationDeliveryError,
  type ApplicationNotificationDeliveryProvider,
  createApplicationNotificationDeliveryHandler,
  createApplicationNotificationRequestCallable,
  createApplicationNotificationStatusCallable,
  LocalNotificationDelivery,
  NotificationDelivery,
  notifications,
  normalizeApplicationNotification,
} from '../src/index';
import { type } from 'arktype';
import { applicationNotificationRequests } from '../src/schema';

type NotificationRequestValue =
  typeof applicationNotificationRequests.$inferSelect;
type NotificationRequestInput =
  typeof applicationNotificationRequests.$inferInsert;

describe('application notification delivery', () => {
  it('keeps notification requests behind required trusted-scope access', () => {
    expect(applicationRelationalModelOptionsFor(applicationNotificationRequests)).toMatchObject({
      access: 'required',
      revision: false,
    });
    expect(applicationNotificationRequests.principalScope).toMatchObject({
      notNull: true,
      hasDefault: true,
    });
  });

  it('compiles private delivery recovery through the selected typed provider and scoped model', () => {
    const application = app('private-notification-delivery');
    const PrincipalScope = trustedContext('principalScope', {
      schema: type('string'),
    });
    application.database.postgres('application', {
      schema: {},
      access: postgres.rls({
        context: PrincipalScope,
        column: 'principalScope',
        default: 'global',
      }),
    });
    const localDelivery = defineApplicationCapabilityImplementation(
      NotificationDelivery,
      {
        provider: {
          package: '@archimancy/notifications',
          export: 'LocalNotificationDelivery.inspectable',
          version: '0.1.0',
        },
        runtimeAdapter: '@archimancy/notifications/runtime',
        readiness: 'archimancy.notifications.local.readiness/v1alpha1',
        lifecycle: 'application',
        migration: 'archimancy.notifications.local.migration/v1alpha1',
        evidence: ['LocalNotificationDelivery.inspectable.conformance'],
        maturity: 'stable',
        configuration: {
          provider: 'local',
          kind: 'local-inspectable',
          mode: 'inspectable',
        },
        value: LocalNotificationDelivery.inspectable(),
      },
    );
    application.profile('starter', (profile) => profile.provide(
      NotificationDelivery.named('transactional'),
      localDelivery,
    ));
    const Notifications = application.include(notifications);
    expect(Notifications).not.toHaveProperty('NotificationRequest');
    expect(Notifications.request).toBeTypeOf('function');
    expect(Notifications.status).toBeTypeOf('function');

    const graph = applicationGraphFor(application.composition);
    const model = graph?.nodes.find(
      (node) => node.kind === 'model' && node.name === 'NotificationRequest',
    );
    expect(model).toMatchObject({
      kind: 'model',
      runtime: {
        nativeRelational: {
          access: {
            context: 'principalScope',
            column: 'principal_scope',
          },
        },
      },
    });
    const delivery = graph?.nodes.find(
      (node) => node.kind === 'streamProcessor'
        && node.name === 'deliver-requested-notification-create',
    );
    expect(delivery?.kind === 'streamProcessor'
      ? delivery.operationBindings
      : undefined).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identifier: 'requests.update',
        operation: expect.objectContaining({
          model: 'NotificationRequest',
          operation: 'update',
        }),
      }),
    ]));
    expect(delivery?.kind === 'streamProcessor'
      ? delivery.functionNativeTransaction?.modelBindings
      : undefined).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identifier: 'requests.require',
        model: { nodeId: 'model.notification-request' },
        access: 'read',
      }),
    ]));
  });

  it('captures a deterministic idempotent Starter notification', async () => {
    const delivery = LocalNotificationDelivery.inspectable({
      clock: () => new Date('2026-08-08T12:00:00.000Z'),
    });
    // typecast: retain literal fixture values so idempotent delivery is checked with one immutable input contract.
    const input = {
      id: 'invite-1',
      idempotencyKey: 'invite-1:created',
      recipient: { email: ' Builder@Example.COM ' },
      content: { subject: 'You are invited', text: 'Open the invitation.' },
      template: { id: 'workspace-invitation', version: 'v1' },
    } as const;

    const first = await delivery.deliver(input);
    const repeated = await delivery.deliver(input);

    expect(repeated).toEqual(first);
    expect(first).toMatchObject({
      provider: 'local',
      state: 'queued',
      observedAt: '2026-08-08T12:00:00.000Z',
    });
    expect(delivery.inspect()).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          recipient: { email: 'builder@example.com' },
        }),
      }),
    ]);
  });

  it('coalesces concurrent idempotent attempts and enforces bounded recipient rates', async () => {
    let now = new Date('2026-08-08T12:00:00.000Z');
    const delivery = LocalNotificationDelivery.inspectable({
      clock: () => now,
      rateLimits: { windowMs: 60_000, maxDeliveries: 2, maxPerRecipient: 1 },
    });
    const first: ApplicationNotificationDeliveryInput = {
      id: 'notice-1',
      idempotencyKey: 'notice-1',
      recipient: { email: 'builder@example.com' },
      content: { subject: 'Hello', text: 'One' },
    };
    const [left, right] = await Promise.all([
      delivery.deliver(first),
      delivery.deliver(first),
    ]);
    expect(left).toEqual(right);
    expect(delivery.inspect()).toHaveLength(1);
    await expect(delivery.deliver({
      ...first,
      id: 'notice-2',
      idempotencyKey: 'notice-2',
      content: { subject: 'Hello', text: 'Two' },
    })).rejects.toThrow(/recipient .* rate limit/);
    now = new Date('2026-08-08T12:01:01.000Z');
    await expect(delivery.deliver({
      ...first,
      id: 'notice-3',
      idempotencyKey: 'notice-3',
      content: { subject: 'Hello', text: 'Three' },
    })).resolves.toMatchObject({ state: 'queued' });
  });

  it('fails closed when an idempotency key is reused with different content', async () => {
    const delivery = LocalNotificationDelivery.inspectable();
    // typecast: retain literal fixture values while deriving the conflicting notification below.
    const base = {
      id: 'invite-1',
      idempotencyKey: 'invite-1:created',
      recipient: { email: 'builder@example.com' },
      content: { subject: 'You are invited', text: 'Open the invitation.' },
    } as const;
    await delivery.deliver(base);
    await expect(delivery.deliver({
      ...base,
      content: { ...base.content, text: 'Different content.' },
    })).rejects.toThrow(/reused with different content/);
  });

  it('rejects header injection, invalid addresses, oversized tags, and empty bodies', () => {
    expect(() => normalizeApplicationNotification({
      id: 'notice',
      idempotencyKey: 'notice-1',
      recipient: { email: 'builder@example.com' },
      content: { subject: 'Hello\r\nBcc: attacker@example.com', text: 'Safe' },
    })).toThrow(/header-safe/);
    expect(() => normalizeApplicationNotification({
      id: 'notice',
      idempotencyKey: 'notice-1',
      recipient: { email: 'not-an-address' },
      content: { subject: 'Hello', text: 'Safe' },
    })).toThrow(/email is invalid/);
    expect(() => normalizeApplicationNotification({
      id: 'notice',
      idempotencyKey: 'notice-1',
      recipient: { email: 'builder@example.com' },
      content: { subject: 'Hello', text: '' },
    })).toThrow(/non-empty/);
    expect(() => normalizeApplicationNotification({
      id: 'notice',
      idempotencyKey: 'notice-1',
      recipient: { email: 'builder@example.com' },
      content: { subject: 'Hello', text: 'Safe' },
      tags: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`tag-${index}`, 'value'])),
    })).toThrow(/at most 32 tags/);
  });

  it('hydrates the maintained request callable across find, create, and idempotent replay', async () => {
    const stored: Array<ApplicationModelSnapshot<NotificationRequestValue>> = [];
    let createInput: NotificationRequestInput | undefined;
    const request = createApplicationNotificationRequestCallable({
      NotificationRequest: {
        async find(options) {
          return stored.filter(
            row => row.value.idempotencyKey === options.where?.idempotencyKey,
          );
        },
        async create(input) {
          createInput = input;
          const value: NotificationRequestValue = {
            ...input,
            principalScope: 'workspace:one',
            state: 'pending',
            attempts: 0,
            acceptedAt: null,
            createdAt: '2026-08-08T12:00:00.000Z',
            html: input.html ?? null,
            thread: input.thread ?? null,
            lastError: null,
            provider: null,
            providerMessageId: null,
            recipientName: input.recipientName ?? null,
            replyToEmail: input.replyToEmail ?? null,
            replyToName: input.replyToName ?? null,
            senderEmail: input.senderEmail ?? null,
            senderName: input.senderName ?? null,
            tags: input.tags ?? {},
            templateId: input.templateId ?? null,
            templateVersion: input.templateVersion ?? null,
            updatedAt: '2026-08-08T12:00:00.000Z',
          };
          const created = { identity: input.id, value };
          stored.push(created);
          return created;
        },
      },
    });
    const input: ApplicationNotificationDeliveryInput = {
      id: 'workspace-invitation:invite-1',
      idempotencyKey: 'workspace-invitation:invite-1:created',
      recipient: { email: 'Builder@Example.com' },
      content: { subject: 'You are invited', text: 'Open the invitation.' },
      thread: { inReplyTo: '<reply@example.test>', references: ['<root@example.test>', '<reply@example.test>'] },
      template: { id: 'workspace-invitation', version: 'v1' },
    };

    const first = await request(input);
    const replay = await request(input);

    expect(first).toEqual(replay);
    expect(first.value.thread).toEqual(input.thread);
    expect(stored).toHaveLength(1);
    expect(createInput).toBeDefined();
    expect(
      Object.entries(createInput ?? {}).filter(([, value]) => value === undefined),
    ).toEqual([]);
    expect(first).toMatchObject({
      identity: input.id,
      value: {
        idempotencyKey: input.idempotencyKey,
        recipientEmail: 'builder@example.com',
        state: 'pending',
      },
    });
    await expect(request({
      ...input,
      content: { ...input.content, text: 'Conflicting content.' },
    })).rejects.toThrow(/reused with different content/);
  });

  it('keeps idempotency local to the admitted scope and returns only redacted scoped status', async () => {
    const stored: Array<ApplicationModelSnapshot<NotificationRequestValue>> = [];
    let activeScope = 'workspace:one';
    const find = async (options: {
      readonly where?: Partial<NotificationRequestValue>;
      readonly limit: number;
    }) => stored.filter((row) =>
      row.value.principalScope === activeScope
      && Object.entries(options.where ?? {}).every(
        ([key, value]) => Reflect.get(row.value, key) === value,
      )
    ).slice(0, options.limit);
    const request = createApplicationNotificationRequestCallable({
      NotificationRequest: {
        find,
        async create(input) {
          const value = notificationRequestValue({
            ...input,
            principalScope: activeScope,
          });
          const created = { identity: value.id, value };
          stored.push(created);
          return created;
        },
      },
    });
    const status = createApplicationNotificationStatusCallable({
      NotificationRequest: { find },
    });
    const common: Omit<ApplicationNotificationDeliveryInput, 'id'> = {
      idempotencyKey: 'need:camera:match:revision-2',
      recipient: { email: 'private@example.test', name: 'Private Builder' },
      content: { subject: 'A match', text: 'Private notification body.' },
    };

    const first = await request({ id: 'notice-workspace-one', ...common });
    activeScope = 'workspace:two';
    const second = await request({ id: 'notice-workspace-two', ...common });
    expect(stored).toHaveLength(2);
    expect(first.value.principalScope).toBe('workspace:one');
    expect(second.value.principalScope).toBe('workspace:two');
    await expect(status('notice-workspace-one')).resolves.toBeUndefined();
    await expect(status('notice-workspace-two')).resolves.toEqual({
      id: 'notice-workspace-two',
      state: 'pending',
      attempts: 0,
      updatedAt: '2026-09-29T12:00:00.000Z',
    });
    const visible = await status('notice-workspace-two');
    expect(visible).not.toHaveProperty('principalScope');
    expect(visible).not.toHaveProperty('recipientEmail');
    expect(visible).not.toHaveProperty('subject');
    expect(visible).not.toHaveProperty('text');
    expect(visible).not.toHaveProperty('providerMessageId');
  });

  it('recovers an unretained provider receipt after process restart without repeating the effect', async () => {
    let value = notificationRequestValue({
      id: 'notice-recovery-1',
      principalScope: 'workspace:one',
      idempotencyKey: 'need:one:revision:two',
      recipientEmail: 'builder@example.test',
      subject: 'A qualifying match',
      text: 'Revision two now meets the recorded need.',
    });
    let failReceiptPersistence = true;
    const updatedStates: Array<NotificationRequestInput['state']> = [];
    const requestApi = {
      async require(identity: string) {
        if (identity !== value.id) throw new Error('missing notification request');
        return { identity, value };
      },
      async update(input: {
        readonly identity: string;
        readonly patch: Partial<NotificationRequestInput>;
      }) {
        if (failReceiptPersistence && input.patch.providerMessageId) {
          failReceiptPersistence = false;
          throw new Error('simulated receipt commit failure');
        }
        updatedStates.push(input.patch.state);
        value = notificationRequestValue({
          ...value,
          ...input.patch,
          updatedAt: '2026-09-29T12:00:01.000Z',
        });
        return { identity: value.id, value };
      },
    };
    const providerReceipts = new Map<
      string,
      ApplicationNotificationDeliveryReceipt
    >();
    const deliveredInputs: ApplicationNotificationDeliveryInput[] = [];
    let effects = 0;
    const provider = (): ApplicationNotificationDeliveryProvider => ({
      provider: 'durable-fixture',
      kind: 'durable-fixture',
      mode: 'inspectable',
      async deliver(input) {
        deliveredInputs.push(input);
        const retained = providerReceipts.get(input.idempotencyKey);
        if (retained) return retained;
        effects += 1;
        const receipt: ApplicationNotificationDeliveryReceipt = {
          provider: 'durable-fixture',
          messageId: 'provider-message-1',
          idempotencyKey: input.idempotencyKey,
          state: 'queued',
          observedAt: '2026-09-29T12:00:00.500Z',
        };
        providerReceipts.set(input.idempotencyKey, receipt);
        return receipt;
      },
    });
    const created = { value: { ...value } };
    const firstProcess = createApplicationNotificationDeliveryHandler({
      NotificationRequest: requestApi,
      delivery: provider(),
    });

    await expect(firstProcess(created)).rejects.toMatchObject({
      name: 'ApplicationNotificationDeliveryError',
      outcome: 'unknown',
    });
    expect(value).toMatchObject({ state: 'unknown', attempts: 1 });
    expect(effects).toBe(1);

    const restartedProcess = createApplicationNotificationDeliveryHandler({
      NotificationRequest: requestApi,
      delivery: provider(),
    });
    await expect(restartedProcess(created)).resolves.toBeUndefined();

    expect(value).toMatchObject({
      state: 'queued',
      attempts: 2,
      provider: 'durable-fixture',
      providerMessageId: 'provider-message-1',
      acceptedAt: '2026-09-29T12:00:00.500Z',
    });
    expect(effects).toBe(1);
    expect(deliveredInputs).toHaveLength(2);
    // The recovery attempt carries the same notification and says it is recovering, so a provider without
    // idempotent acceptance (SES) can refuse a duplicate send.
    expect(deliveredInputs[1]).toEqual({ ...deliveredInputs[0], deliveryAttempt: 'recovering' });
    expect(deliveredInputs[0]).toMatchObject({
      id: 'notice-recovery-1',
      idempotencyKey: 'need:one:revision:two',
      recipient: { email: 'builder@example.test' },
      content: {
        subject: 'A qualifying match',
        text: 'Revision two now meets the recorded need.',
      },
    });
    expect(updatedStates).toEqual([
      'delivering',
      'unknown',
      'unknown',
      'queued',
    ]);
  });

  it('does not call the provider when the durable delivery fence cannot commit', async () => {
    const value = notificationRequestValue({
      id: 'notice-rollback-1',
      principalScope: 'workspace:one',
      idempotencyKey: 'notice-rollback-1',
      recipientEmail: 'builder@example.test',
      subject: 'Subject',
      text: 'Body',
    });
    let providerCalls = 0;
    const deliver = createApplicationNotificationDeliveryHandler({
      NotificationRequest: {
        async require() {
          return { identity: value.id, value };
        },
        async update() {
          throw new Error('transaction rolled back');
        },
      },
      delivery: {
        provider: 'fixture',
        kind: 'fixture',
        mode: 'inspectable',
        async deliver() {
          providerCalls += 1;
          throw new ApplicationNotificationDeliveryError('unknown', 'not reached');
        },
      },
    });

    await expect(deliver({ value })).rejects.toThrow(/transaction rolled back/);
    expect(providerCalls).toBe(0);
  });

  it('persists an unclassified provider failure as unknown and retries only nonterminal state', async () => {
    let value = notificationRequestValue({
      id: 'notice-provider-unknown',
      principalScope: 'workspace:one',
      idempotencyKey: 'notice-provider-unknown',
      recipientEmail: 'builder@example.test',
      subject: 'Subject',
      text: 'Body',
    });
    let providerCalls = 0;
    const requestApi = {
      async require() {
        return { identity: value.id, value };
      },
      async update(input: {
        readonly identity: string;
        readonly patch: Partial<NotificationRequestInput>;
      }) {
        value = notificationRequestValue({ ...value, ...input.patch });
        return { identity: value.id, value };
      },
    };
    const deliver = createApplicationNotificationDeliveryHandler({
      NotificationRequest: requestApi,
      delivery: {
        provider: 'fixture',
        kind: 'fixture',
        mode: 'inspectable',
        async deliver() {
          providerCalls += 1;
          throw new Error('connection reset after request bytes were written');
        },
      },
    });

    await expect(deliver({ value: { ...value } })).rejects.toMatchObject({
      name: 'ApplicationNotificationDeliveryError',
      outcome: 'unknown',
    });
    expect(value).toMatchObject({ state: 'unknown', attempts: 1 });
    expect(providerCalls).toBe(1);

    value = notificationRequestValue({ ...value, state: 'queued' });
    await expect(deliver({ value: { ...value } })).resolves.toBeUndefined();
    expect(providerCalls).toBe(1);
  });
});

function notificationRequestValue(
  input: NotificationRequestInput,
): NotificationRequestValue {
  return {
    id: input.id,
    principalScope: input.principalScope ?? '',
    idempotencyKey: input.idempotencyKey,
    recipientEmail: input.recipientEmail,
    recipientName: input.recipientName ?? null,
    senderEmail: input.senderEmail ?? null,
    senderName: input.senderName ?? null,
    replyToEmail: input.replyToEmail ?? null,
    replyToName: input.replyToName ?? null,
    subject: input.subject,
    text: input.text,
    html: input.html ?? null,
    thread: input.thread ?? null,
    templateId: input.templateId ?? null,
    templateVersion: input.templateVersion ?? null,
    tags: input.tags ?? {},
    state: input.state ?? 'pending',
    attempts: input.attempts ?? 0,
    provider: input.provider ?? null,
    providerMessageId: input.providerMessageId ?? null,
    acceptedAt: input.acceptedAt ?? null,
    lastError: input.lastError ?? null,
    createdAt: input.createdAt ?? '2026-09-29T12:00:00.000Z',
    updatedAt: input.updatedAt ?? '2026-09-29T12:00:00.000Z',
  };
}
