import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../../config/index.js';
import { IntegrationScope, type Prisma } from '../../../generated/prisma/client.js';
import { WebhookDestinationError } from '../../../integration/webhooks/ssrf.js';
import type { sendWebhookHttp } from '../../../integration/webhooks/ssrf.js';
import {
  assertIntegrationWorkerConfig,
  buildEventEnvelope,
  buildSignedHeaders,
  cleanupIntegrationRecords,
  deliverPendingWebhooks,
  encryptWebhookSecret,
  fanOutOutboxEvents,
  generateWebhookSecretMaterial,
  startIntegrationWorker,
} from '../../../integration/webhooks/worker.js';
import {
  decodeEncryptionKey,
  decryptSecret,
  verifyHmacSignature,
} from '../../../integration/crypto.js';

const mocks = vi.hoisted(() => ({
  $transaction: vi.fn(),
  outboxFindMany: vi.fn(),
  outboxUpdateMany: vi.fn(),
  subscriptionFindMany: vi.fn(),
  deliveryCreateMany: vi.fn(),
  deliveryFindMany: vi.fn(),
  deliveryUpdateMany: vi.fn(),
  deliveryFindUnique: vi.fn(),
  deliveryUpdate: vi.fn(),
  subscriptionUpdateMany: vi.fn(),
  subscriptionCount: vi.fn(),
  idempotencyDeleteMany: vi.fn(),
  rateWindowDeleteMany: vi.fn(),
  outboxDeleteMany: vi.fn(),
  auditDeleteMany: vi.fn(),
}));

vi.mock('../../../utils/prisma.js', () => ({
  default: {
    $transaction: mocks.$transaction,
    integrationOutboxEvent: {
      findMany: mocks.outboxFindMany,
      updateMany: mocks.outboxUpdateMany,
      deleteMany: mocks.outboxDeleteMany,
    },
    integrationWebhookSubscription: {
      findMany: mocks.subscriptionFindMany,
      updateMany: mocks.subscriptionUpdateMany,
      count: mocks.subscriptionCount,
    },
    integrationWebhookDelivery: {
      createMany: mocks.deliveryCreateMany,
      findMany: mocks.deliveryFindMany,
      updateMany: mocks.deliveryUpdateMany,
      findUnique: mocks.deliveryFindUnique,
      update: mocks.deliveryUpdate,
    },
    integrationIdempotencyRecord: { deleteMany: mocks.idempotencyDeleteMany },
    integrationRateWindow: { deleteMany: mocks.rateWindowDeleteMany },
    integrationAuditLog: { deleteMany: mocks.auditDeleteMany },
  },
}));

const SUBSCRIPTION_ID = '018f0000-0000-7000-8000-000000000010';
const EVENT_ID = '018f0000-0000-7000-8000-000000000011';
const DELIVERY_ID = '018f0000-0000-7000-8000-000000000012';
const TEAM_ID = '018f0000-0000-7000-8000-000000000013';
const KEY_HEX = 'a'.repeat(64);

const event = {
  id: EVENT_ID,
  teamId: TEAM_ID,
  type: 'backlog_item_created',
  resourceType: 'PBI',
  resourceId: 'pbi-1',
  resourceVersion: 3,
  actorType: 'INTEGRATION',
  actorId: 'cred-1',
  payload: { title: 'New item' } as Prisma.JsonValue,
  occurredAt: new Date('2027-01-01T00:00:00.000Z'),
};

const baseSubscription = {
  id: SUBSCRIPTION_ID,
  teamId: TEAM_ID,
  credentialId: 'cred-1',
  endpointUrl: 'https://hooks.example.com/hook',
  secretCiphertext: '',
  previousSecretCiphertext: null,
  previousSecretExpiresAt: null,
  disabledAt: null,
};

const baseCredential = {
  id: 'cred-1',
  teamId: TEAM_ID,
  revokedAt: null,
  disabledAt: null,
  expiresAt: new Date('2028-01-01T00:00:00.000Z'),
  scopes: [IntegrationScope.backlog_read],
};

const buildDelivery = (overrides: Record<string, unknown> = {}) => ({
  id: DELIVERY_ID,
  subscriptionId: SUBSCRIPTION_ID,
  attemptCount: 0,
  status: 'PENDING',
  lockedUntil: null,
  event,
  subscription: { ...baseSubscription, credential: { ...baseCredential } },
  ...overrides,
});

describe('integration webhook worker', () => {
  const originalConfig = { ...config.integration };

  beforeEach(() => {
    vi.clearAllMocks();
    config.integration.enabled = true;
    config.integration.encryptionKey = KEY_HEX;
    config.integration.webhookAllowedHosts = ['hooks.example.com'];
    config.integration.webhookTimeoutMs = 1000;
    config.integration.webhookMaxAttempts = 3;
    config.integration.eventRetentionDays = 30;
    config.integration.auditRetentionDays = 90;
    baseSubscription.secretCiphertext = encryptWebhookSecret(SUBSCRIPTION_ID, 'current-secret');
    const tx = {
      integrationOutboxEvent: { updateMany: mocks.outboxUpdateMany },
      integrationWebhookSubscription: { findMany: mocks.subscriptionFindMany },
      integrationWebhookDelivery: { createMany: mocks.deliveryCreateMany },
    };
    mocks.$transaction.mockImplementation(async (argument: unknown) =>
      typeof argument === 'function'
        ? (argument as (client: unknown) => Promise<unknown>)(tx)
        : argument,
    );
    mocks.idempotencyDeleteMany.mockResolvedValue({ count: 0 });
    mocks.rateWindowDeleteMany.mockResolvedValue({ count: 0 });
    mocks.outboxDeleteMany.mockResolvedValue({ count: 0 });
    mocks.auditDeleteMany.mockResolvedValue({ count: 0 });
    mocks.deliveryUpdate.mockResolvedValue({});
    mocks.subscriptionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.deliveryUpdateMany.mockResolvedValue({ count: 1 });
    mocks.subscriptionFindMany.mockResolvedValue([{ id: SUBSCRIPTION_ID }]);
    mocks.deliveryCreateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.assign(config.integration, originalConfig);
  });

  it('builds the event envelope and signed headers with rotating secrets', () => {
    const envelope = buildEventEnvelope(event);
    expect(envelope).toEqual({
      id: EVENT_ID,
      type: 'backlog.item.created',
      version: 1,
      teamId: TEAM_ID,
      occurredAt: event.occurredAt.toISOString(),
      resource: { type: 'PBI', id: 'pbi-1', version: 3 },
      actor: { type: 'INTEGRATION', id: 'cred-1' },
      data: { title: 'New item' },
    });
    expect(buildEventEnvelope({ ...event, payload: null }).data).toEqual({ changedFields: [] });

    const now = 1_700_000_000;
    const key = decodeEncryptionKey(KEY_HEX)!;
    const current = buildSignedHeaders(baseSubscription, event, key, now);
    expect(current.headers['X-Scrumooth-Timestamp']).toBe(String(now));
    expect(current.headers['X-Scrumooth-Event-Type']).toBe('backlog.item.created');
    expect(current.headers['X-Scrumooth-Signature'].split(',')).toHaveLength(1);
    expect(
      verifyHmacSignature(
        'current-secret',
        now,
        current.body,
        current.headers['X-Scrumooth-Signature'],
      ),
    ).toBe(true);

    const rotating = {
      ...baseSubscription,
      previousSecretCiphertext: encryptWebhookSecret(SUBSCRIPTION_ID, 'previous-secret'),
      previousSecretExpiresAt: new Date((now + 60) * 1000),
    };
    const signed = buildSignedHeaders(rotating, event, key, now);
    const signatures = signed.headers['X-Scrumooth-Signature'].split(',');
    expect(signatures).toHaveLength(2);
    expect(verifyHmacSignature('current-secret', now, signed.body, signatures[0]!)).toBe(true);
    expect(verifyHmacSignature('previous-secret', now, signed.body, signatures[1]!)).toBe(true);

    const expired = buildSignedHeaders(
      { ...rotating, previousSecretExpiresAt: new Date((now - 60) * 1000) },
      event,
      key,
      now,
    );
    expect(expired.headers['X-Scrumooth-Signature'].split(',')).toHaveLength(1);
  });

  it('encrypts and generates webhook secrets with a strong key', () => {
    const material = generateWebhookSecretMaterial(SUBSCRIPTION_ID);
    expect(material.secret).toHaveLength(43);
    expect(decryptSecret(material.ciphertext, decodeEncryptionKey(KEY_HEX)!, SUBSCRIPTION_ID)).toBe(
      material.secret,
    );

    config.integration.encryptionKey = 'too-short';
    expect(() => encryptWebhookSecret(SUBSCRIPTION_ID, 'secret')).toThrow(
      'INTEGRATION_ENCRYPTION_KEY is missing or invalid',
    );
  });

  it('asserts worker configuration against active subscriptions', async () => {
    config.integration.enabled = false;
    await expect(assertIntegrationWorkerConfig()).resolves.toBeUndefined();
    expect(mocks.subscriptionCount).not.toHaveBeenCalled();

    config.integration.enabled = true;
    config.integration.encryptionKey = 'invalid';
    await expect(assertIntegrationWorkerConfig()).rejects.toThrow('decode to exactly 32 bytes');

    config.integration.encryptionKey = KEY_HEX;
    mocks.subscriptionCount.mockResolvedValue(0);
    await expect(assertIntegrationWorkerConfig()).resolves.toBeUndefined();

    mocks.subscriptionCount.mockResolvedValue(1);
    config.integration.webhookAllowedHosts = [];
    await expect(assertIntegrationWorkerConfig()).rejects.toThrow(
      'INTEGRATION_WEBHOOK_ALLOWED_HOSTS is required',
    );
    config.integration.encryptionKey = '';
    config.integration.webhookAllowedHosts = ['hooks.example.com'];
    await expect(assertIntegrationWorkerConfig()).rejects.toThrow(
      'INTEGRATION_ENCRYPTION_KEY is required for active webhook subscriptions',
    );
    config.integration.encryptionKey = KEY_HEX;
    await expect(assertIntegrationWorkerConfig()).resolves.toBeUndefined();
  });

  it('cleans up expired operational records', async () => {
    await cleanupIntegrationRecords();
    expect(mocks.$transaction).toHaveBeenCalledWith([
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    ]);
    expect(mocks.idempotencyDeleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: expect.any(Date) } },
    });
    expect(mocks.rateWindowDeleteMany).toHaveBeenCalledWith({
      where: { windowStart: { lt: expect.any(Date) } },
    });
    expect(mocks.outboxDeleteMany).toHaveBeenCalledWith({
      where: { occurredAt: { lt: expect.any(Date) }, dispatchedAt: { not: null } },
    });
    expect(mocks.auditDeleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: expect.any(Date) } },
    });
  });

  it('fans out outbox events while tolerating claim conflicts and empty subscriptions', async () => {
    mocks.outboxFindMany.mockResolvedValue([
      { id: EVENT_ID, teamId: TEAM_ID, type: 'backlog_item_created', occurredAt: event.occurredAt },
      { id: 'other', teamId: TEAM_ID, type: 'sprint_created', occurredAt: event.occurredAt },
    ]);
    mocks.outboxUpdateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mocks.subscriptionFindMany
      .mockResolvedValueOnce([{ id: SUBSCRIPTION_ID }])
      .mockResolvedValueOnce([]);

    expect(await fanOutOutboxEvents(2)).toBe(2);
    expect(mocks.outboxFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2, where: { dispatchedAt: null } }),
    );
    expect(mocks.deliveryCreateMany).toHaveBeenCalledTimes(1);
    expect(mocks.deliveryCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          eventId: EVENT_ID,
          subscriptionId: SUBSCRIPTION_ID,
          status: 'PENDING',
        }),
      ],
      skipDuplicates: true,
    });
    expect(mocks.subscriptionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          teamId: TEAM_ID,
          disabledAt: null,
          eventTypes: { has: 'backlog_item_created' },
        }),
      }),
    );
  });

  it('short-circuits delivery when encryption is missing or invalid', async () => {
    config.integration.encryptionKey = '';
    expect(await deliverPendingWebhooks()).toBe(0);
    expect(mocks.deliveryFindMany).not.toHaveBeenCalled();

    config.integration.encryptionKey = 'invalid-key';
    expect(await deliverPendingWebhooks()).toBe(0);
    expect(mocks.deliveryFindMany).not.toHaveBeenCalled();
  });

  it('delivers signed payloads and records success', async () => {
    const send = vi.fn<typeof sendWebhookHttp>().mockResolvedValue({ statusCode: 204 });
    mocks.deliveryFindMany.mockResolvedValue([{ id: DELIVERY_ID }]);
    mocks.deliveryFindUnique.mockResolvedValue(buildDelivery());

    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        rawUrl: baseSubscription.endpointUrl,
        allowedHosts: ['hooks.example.com'],
        timeoutMs: 1000,
      }),
    );
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith({
      where: { id: DELIVERY_ID },
      data: expect.objectContaining({ status: 'DELIVERED', attemptCount: 1, lastStatusCode: 204 }),
    });
  });

  it('dead-letters inactive subscriptions, scope mismatches and permanent errors', async () => {
    const send = vi.fn<typeof sendWebhookHttp>();
    mocks.deliveryFindMany.mockResolvedValue([{ id: DELIVERY_ID }]);
    mocks.deliveryFindUnique.mockResolvedValueOnce(
      buildDelivery({ subscription: { ...baseSubscription, disabledAt: new Date() } }),
    );
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith({
      where: { id: DELIVERY_ID },
      data: expect.objectContaining({
        status: 'DEAD_LETTER',
        lastError: 'Subscription or credential is inactive or lacks the event read scope',
      }),
    });
    expect(send).not.toHaveBeenCalled();

    mocks.deliveryUpdate.mockClear();
    mocks.deliveryFindUnique.mockResolvedValueOnce(
      buildDelivery({
        subscription: {
          ...baseSubscription,
          credential: { ...baseCredential, scopes: [IntegrationScope.sprints_read] },
        },
      }),
    );
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'DEAD_LETTER' }) }),
    );

    mocks.deliveryUpdate.mockClear();
    mocks.deliveryFindUnique.mockResolvedValueOnce(buildDelivery());
    send.mockResolvedValueOnce({ statusCode: 410 });
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.subscriptionUpdateMany).toHaveBeenCalledWith({
      where: { id: SUBSCRIPTION_ID, disabledAt: null },
      data: { disabledAt: expect.any(Date) },
    });
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'DEAD_LETTER', lastStatusCode: 410 }),
      }),
    );

    mocks.deliveryUpdate.mockClear();
    mocks.deliveryFindUnique.mockResolvedValueOnce(buildDelivery());
    send.mockRejectedValueOnce(new WebhookDestinationError('Webhook host is not allowlisted'));
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'DEAD_LETTER' }) }),
    );
  });

  it('retries retryable responses until attempts are exhausted', async () => {
    const send = vi.fn<typeof sendWebhookHttp>().mockResolvedValue({ statusCode: 503 });
    mocks.deliveryFindMany.mockResolvedValue([{ id: DELIVERY_ID }]);
    mocks.deliveryFindUnique.mockResolvedValue(buildDelivery({ attemptCount: 0 }));

    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenLastCalledWith({
      where: { id: DELIVERY_ID },
      data: expect.objectContaining({
        status: 'RETRY',
        attemptCount: 1,
        lastStatusCode: 503,
        nextAttemptAt: expect.any(Date),
        lockedUntil: null,
      }),
    });

    mocks.deliveryUpdate.mockClear();
    mocks.deliveryFindUnique.mockResolvedValue(buildDelivery({ attemptCount: 2 }));
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'DEAD_LETTER', attemptCount: 3 }),
      }),
    );

    mocks.deliveryUpdate.mockClear();
    mocks.deliveryFindUnique.mockResolvedValue(buildDelivery({ attemptCount: 1 }));
    send.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'RETRY', lastError: 'socket hang up' }),
      }),
    );

    mocks.deliveryUpdate.mockClear();
    mocks.deliveryFindUnique.mockResolvedValue(buildDelivery({ attemptCount: 1 }));
    send.mockRejectedValueOnce('unexpected');
    expect(await deliverPendingWebhooks(5, { send })).toBe(1);
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'RETRY', lastError: 'Webhook delivery failed' }),
      }),
    );
  });

  it('skips leased or vanished deliveries', async () => {
    const send = vi.fn<typeof sendWebhookHttp>();
    mocks.deliveryFindMany.mockResolvedValue([{ id: DELIVERY_ID }, { id: 'missing' }]);
    mocks.deliveryUpdateMany.mockResolvedValue({ count: 0 });
    expect(await deliverPendingWebhooks(5, { send })).toBe(0);
    expect(send).not.toHaveBeenCalled();

    mocks.deliveryUpdateMany.mockResolvedValue({ count: 1 });
    mocks.deliveryFindUnique.mockResolvedValue(null);
    expect(await deliverPendingWebhooks(5, { send })).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('starts a cancellable worker timer and handles tick failures', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.outboxFindMany.mockRejectedValue(new Error('database unavailable'));
    const stop = startIntegrationWorker();
    await vi.advanceTimersByTimeAsync(5000);
    expect(errorSpy).toHaveBeenCalledWith(
      'Integration worker tick failed',
      expect.objectContaining({ error: 'database unavailable' }),
    );
    expect(startIntegrationWorker()).toBeInstanceOf(Function);
    stop();
    errorSpy.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
