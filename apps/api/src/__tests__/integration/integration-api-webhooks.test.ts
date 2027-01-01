import crypto from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { IntegrationEventType, PrismaClient } from '../../generated/prisma/client.js';
import type * as CryptoModule from '../../integration/crypto.js';
import {
  WebhookDestinationError,
  isPublicAddress,
  resolveWebhookDestination,
  type Resolver,
} from '../../integration/webhooks/ssrf.js';
import type * as WorkerModule from '../../integration/webhooks/worker.js';

let prisma: PrismaClient;
let tokenModule: typeof CryptoModule;
let worker: typeof WorkerModule;

let teamId: string;
let credentialId: string;
let scopedCredentialId: string;
let subscriptionId: string;
let scopedSubscriptionId: string;
let portSubscriptionId: string;
let impedimentId: string;

const ids: { teams: string[]; credentials: string[] } = { teams: [], credentials: [] };

const resolverFor =
  (addresses: Array<{ address: string; family: number }>): Resolver =>
  async () =>
    addresses;

describe('Integration webhook delivery and SSRF controls', () => {
  beforeAll(async () => {
    process.env.INTEGRATION_API_ENABLED = 'true';
    process.env.INTEGRATION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64url');
    process.env.INTEGRATION_WEBHOOK_ALLOWED_HOSTS = 'hooks.example.com,hooks.example.com:8443';

    const [prismaModule, uuidModule, tokens, workerModule] = await Promise.all([
      import('../../utils/prisma.js'),
      import('../../utils/uuid.js'),
      import('../../integration/crypto.js'),
      import('../../integration/webhooks/worker.js'),
    ]);
    prisma = prismaModule.default;
    tokenModule = tokens;
    worker = workerModule;

    const { generateUUIDv7 } = uuidModule;

    teamId = generateUUIDv7();
    await prisma.team.create({ data: { id: teamId, name: `Webhook team ${Date.now()}` } });
    ids.teams.push(teamId);

    const makeCredential = async (name: string) => {
      const generated = tokenModule.createIntegrationToken();
      const id = generateUUIDv7();
      await prisma.integrationCredential.create({
        data: {
          id,
          teamId,
          name,
          keyId: generated.keyId,
          secretHash: generated.secretHash,
          scopes: ['impediments_read', 'backlog_read'],
          createdBy: 'integration-test',
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      ids.credentials.push(id);
      return id;
    };
    credentialId = await makeCredential('Webhook n8n');
    scopedCredentialId = await makeCredential('Backlog-only n8n');
    await prisma.integrationCredential.update({
      where: { id: scopedCredentialId },
      data: { scopes: ['backlog_read'] },
    });

    const makeSubscription = async (
      credential: string,
      endpointUrl: string,
      eventTypes: IntegrationEventType[],
    ) => {
      const id = generateUUIDv7();
      await prisma.integrationWebhookSubscription.create({
        data: {
          id,
          credentialId: credential,
          teamId,
          endpointUrl,
          eventTypes,
          secretCiphertext: worker.encryptWebhookSecret(id, 'a'.repeat(43)),
        },
      });
      return id;
    };
    subscriptionId = await makeSubscription(credentialId, 'https://hooks.example.com/webhook', [
      'impediment_created',
    ]);
    scopedSubscriptionId = await makeSubscription(
      scopedCredentialId,
      'https://hooks.example.com/webhook',
      ['impediment_created'],
    );
    portSubscriptionId = await makeSubscription(
      credentialId,
      'https://hooks.example.com:8443/webhook',
      ['impediment_created'],
    );

    impedimentId = generateUUIDv7();
    await prisma.impediment.create({
      data: {
        id: impedimentId,
        teamId,
        title: 'Webhook source',
        description: 'Event source impediment',
        reportedByIntegrationId: credentialId,
        createdBy: null,
        updatedBy: null,
      },
    });
  });

  afterAll(async () => {
    await prisma.integrationWebhookDelivery.deleteMany({
      where: { subscription: { teamId: { in: ids.teams } } },
    });
    await prisma.integrationOutboxEvent.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.integrationWebhookSubscription.deleteMany({
      where: { teamId: { in: ids.teams } },
    });
    await prisma.integrationAuditLog.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.impediment.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.integrationCredential.deleteMany({ where: { id: { in: ids.credentials } } });
    await prisma.$disconnect();
  });

  const emitEvent = async (type: 'impediment_created' | 'backlog_item_created') => {
    const { generateUUIDv7 } = await import('../../utils/uuid.js');
    const id = `evt_${generateUUIDv7()}`;
    await prisma.integrationOutboxEvent.create({
      data: {
        id,
        teamId,
        type,
        resourceType: type === 'impediment_created' ? 'impediment' : 'backlog_item',
        resourceId: impedimentId,
        resourceVersion: 1,
        actorType: 'INTEGRATION',
        actorId: credentialId,
        payload: { changedFields: ['created'] },
      },
    });
    await worker.fanOutOutboxEvents(100);
    return id;
  };

  const deliveryFor = async (eventId: string, subscription: string) =>
    prisma.integrationWebhookDelivery.findUniqueOrThrow({
      where: { eventId_subscriptionId: { eventId, subscriptionId: subscription } },
    });

  const makeDue = async (deliveryId: string) => {
    await prisma.integrationWebhookDelivery.update({
      where: { id: deliveryId },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
  };

  it('validates webhook destinations against the allowlist and IP blocklist', async () => {
    await expect(
      resolveWebhookDestination('http://hooks.example.com/webhook', ['hooks.example.com']),
    ).rejects.toThrow(WebhookDestinationError);

    await expect(
      resolveWebhookDestination('https://evil.example.com/webhook', ['hooks.example.com']),
    ).rejects.toThrow(WebhookDestinationError);

    await expect(
      resolveWebhookDestination('https://hooks.example.com:8443/webhook', ['hooks.example.com']),
    ).rejects.toThrow(WebhookDestinationError);

    const withPort = await resolveWebhookDestination(
      'https://hooks.example.com:8443/webhook',
      ['hooks.example.com:8443'],
      resolverFor([{ address: '93.184.216.34', family: 4 }]),
    );
    expect(withPort.url.port).toBe('8443');
    expect(withPort.address).toBe('93.184.216.34');

    await expect(
      resolveWebhookDestination('https://user:pass@hooks.example.com/webhook', [
        'hooks.example.com',
      ]),
    ).rejects.toThrow(WebhookDestinationError);

    await expect(
      resolveWebhookDestination('https://hooks.example.com/webhook#fragment', [
        'hooks.example.com',
      ]),
    ).rejects.toThrow(WebhookDestinationError);

    const blockedAddresses: string[] = [
      '127.0.0.1',
      '10.1.2.3',
      '169.254.169.254',
      '192.168.1.10',
      '::1',
      '::ffff:10.0.0.5',
      '2001:db8::1',
      'fe80::1',
    ];
    for (const address of blockedAddresses) {
      await expect(
        resolveWebhookDestination(
          'https://hooks.example.com/webhook',
          ['hooks.example.com'],
          resolverFor([{ address, family: address.includes(':') ? 6 : 4 }]),
        ),
      ).rejects.toThrow(/blocked address/);
    }

    await expect(
      resolveWebhookDestination(
        'https://hooks.example.com/webhook',
        ['hooks.example.com'],
        resolverFor([
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.9', family: 4 },
        ]),
      ),
    ).rejects.toThrow(/blocked address/);

    const pinned = await resolveWebhookDestination(
      'https://hooks.example.com/webhook',
      ['hooks.example.com'],
      resolverFor([{ address: '93.184.216.34', family: 4 }]),
    );
    expect(pinned.address).toBe('93.184.216.34');
    expect(pinned.family).toBe(4);
    expect(pinned.url.hostname).toBe('hooks.example.com');

    expect(isPublicAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicAddress('::ffff:93.184.216.34')).toBe(true);
    expect(isPublicAddress('100.64.0.5')).toBe(false);
    expect(isPublicAddress('93.184.216.34')).toBe(true);
  });

  it('dead-letters non-retryable responses and scope-mismatched subscriptions', async () => {
    const eventId = await emitEvent('impediment_created');

    const attempted = await worker.deliverPendingWebhooks(100, {
      send: async () => ({ statusCode: 400 }),
    });
    expect(attempted).toBeGreaterThanOrEqual(2);

    const delivered = await deliveryFor(eventId, subscriptionId);
    expect(delivered.status).toBe('DEAD_LETTER');
    expect(delivered.attemptCount).toBe(1);
    expect(delivered.lastStatusCode).toBe(400);

    const scopeMismatched = await deliveryFor(eventId, scopedSubscriptionId);
    expect(scopeMismatched.status).toBe('DEAD_LETTER');
    expect(scopeMismatched.lastError).toContain('scope');
  });

  it('retries retryable responses until attempts are exhausted', async () => {
    const eventId = await emitEvent('impediment_created');
    const delivery = await deliveryFor(eventId, subscriptionId);
    expect(delivery.status).toBe('PENDING');

    let status = delivery.status;
    let guard = 0;
    while (status !== 'DEAD_LETTER' && guard < 10) {
      await makeDue(delivery.id);
      await worker.deliverPendingWebhooks(100, { send: async () => ({ statusCode: 503 }) });
      const after = await prisma.integrationWebhookDelivery.findUniqueOrThrow({
        where: { id: delivery.id },
      });
      status = after.status;
      guard += 1;
    }

    expect(status).toBe('DEAD_LETTER');
    const exhausted = await prisma.integrationWebhookDelivery.findUniqueOrThrow({
      where: { id: delivery.id },
    });
    expect(exhausted.attemptCount).toBe(6);
    expect(exhausted.lastStatusCode).toBe(503);
  });

  it('disables the subscription when the receiver answers 410 Gone', async () => {
    const eventId = await emitEvent('impediment_created');

    await worker.deliverPendingWebhooks(100, {
      send: async (options) =>
        options.headers['X-Scrumooth-Event-Id'] === eventId
          ? { statusCode: 410 }
          : { statusCode: 200 },
    });

    const disabled = await prisma.integrationWebhookSubscription.findUniqueOrThrow({
      where: { id: portSubscriptionId },
    });
    expect(disabled.disabledAt).not.toBeNull();

    const gone = await deliveryFor(eventId, portSubscriptionId);
    expect(gone.status).toBe('DEAD_LETTER');
    expect(gone.lastStatusCode).toBe(410);
  });

  it('does not attempt deliveries whose lease is still held', async () => {
    const eventId = await emitEvent('impediment_created');
    const deliveries = await prisma.integrationWebhookDelivery.findMany({
      where: { eventId },
    });
    expect(deliveries.length).toBeGreaterThanOrEqual(1);

    await prisma.integrationWebhookDelivery.updateMany({
      where: { eventId },
      data: { lockedUntil: new Date(Date.now() + 10 * 60000) },
    });

    let attemptedForEvent = 0;
    await worker.deliverPendingWebhooks(100, {
      send: async (options) => {
        if (options.headers['X-Scrumooth-Event-Id'] === eventId) attemptedForEvent += 1;
        return { statusCode: 200 };
      },
    });

    expect(attemptedForEvent).toBe(0);
    const held = await prisma.integrationWebhookDelivery.findFirstOrThrow({
      where: { eventId },
    });
    expect(held.status).toBe('PENDING');
    expect(held.attemptCount).toBe(0);
  });

  it('cleans up expired idempotency records, stale rate windows, and retained events', async () => {
    const { generateUUIDv7 } = await import('../../utils/uuid.js');
    const now = Date.now();

    const expiredKey = generateUUIDv7();
    const freshKey = generateUUIDv7();
    await prisma.integrationIdempotencyRecord.createMany({
      data: [
        {
          id: expiredKey,
          credentialId,
          key: expiredKey,
          requestHash: 'expired',
          responseStatus: 201,
          responseBody: { success: true, data: {} },
          responseHeaders: {},
          expiresAt: new Date(now - 1000),
        },
        {
          id: freshKey,
          credentialId,
          key: freshKey,
          requestHash: 'fresh',
          responseStatus: 201,
          responseBody: { success: true, data: {} },
          responseHeaders: {},
          expiresAt: new Date(now + 3600000),
        },
      ],
    });

    await prisma.integrationRateWindow.createMany({
      data: [
        { credentialId, kind: 'READ', windowStart: new Date(now - 3 * 60000), count: 5 },
        { credentialId, kind: 'READ', windowStart: new Date(now), count: 1 },
      ],
    });

    const staleEventId = generateUUIDv7();
    await prisma.integrationOutboxEvent.create({
      data: {
        id: staleEventId,
        teamId,
        type: 'impediment_created',
        resourceType: 'impediment',
        resourceId: impedimentId,
        resourceVersion: 1,
        actorType: 'INTEGRATION',
        actorId: credentialId,
        payload: {},
        occurredAt: new Date(now - 40 * 86400000),
        dispatchedAt: new Date(now - 39 * 86400000),
      },
    });

    await worker.cleanupIntegrationRecords();

    const expiredRemaining = await prisma.integrationIdempotencyRecord.findUnique({
      where: { credentialId_key: { credentialId, key: expiredKey } },
    });
    expect(expiredRemaining).toBeNull();
    const freshRemaining = await prisma.integrationIdempotencyRecord.findUnique({
      where: { credentialId_key: { credentialId, key: freshKey } },
    });
    expect(freshRemaining).not.toBeNull();

    const windows = await prisma.integrationRateWindow.findMany({
      where: { credentialId },
    });
    expect(windows).toHaveLength(1);
    expect(windows[0]?.count).toBe(1);

    const staleRemaining = await prisma.integrationOutboxEvent.findUnique({
      where: { id: staleEventId },
    });
    expect(staleRemaining).toBeNull();
  });
});
