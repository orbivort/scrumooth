import { type Prisma, type IntegrationWebhookSubscription } from '../../generated/prisma/client.js';
import { config } from '../../config/index.js';
import prisma from '../../utils/prisma.js';
import { generateUUIDv7 } from '../../utils/uuid.js';
import { EVENT_READ_SCOPE, SCOPE_MAP, eventTypeToApi } from '../constants.js';
import {
  decodeEncryptionKey,
  decryptSecret,
  hmacSignature,
  newWebhookSecret,
  encryptSecret,
} from '../crypto.js';

import { WebhookDestinationError, sendWebhookHttp } from './ssrf.js';

const RETRY_SECONDS = [60, 300, 1800, 7200, 21600, 86400];

type OutboxWithSubscription = {
  event: {
    id: string;
    teamId: string;
    type: string;
    resourceType: string;
    resourceId: string;
    resourceVersion: number | null;
    actorType: string;
    actorId: string;
    payload: Prisma.JsonValue;
    occurredAt: Date;
  };
  subscription: IntegrationWebhookSubscription;
};

export const buildEventEnvelope = (
  event: OutboxWithSubscription['event'],
): Record<string, unknown> => ({
  id: event.id,
  type: eventTypeToApi(event.type as never),
  version: 1,
  teamId: event.teamId,
  occurredAt: event.occurredAt.toISOString(),
  resource: {
    type: event.resourceType,
    id: event.resourceId,
    version: event.resourceVersion,
  },
  actor: { type: event.actorType, id: event.actorId },
  data: event.payload ?? { changedFields: [] },
});

export const buildSignedHeaders = (
  subscription: Pick<
    IntegrationWebhookSubscription,
    'id' | 'secretCiphertext' | 'previousSecretCiphertext' | 'previousSecretExpiresAt'
  >,
  event: OutboxWithSubscription['event'],
  key: Buffer,
  nowSeconds = Math.floor(Date.now() / 1000),
): { headers: Record<string, string>; body: string } => {
  const body = JSON.stringify(buildEventEnvelope(event));
  const current = decryptSecret(subscription.secretCiphertext, key, subscription.id);
  const signatures = [hmacSignature(current, nowSeconds, body)];
  if (
    subscription.previousSecretCiphertext &&
    subscription.previousSecretExpiresAt &&
    subscription.previousSecretExpiresAt.getTime() > nowSeconds * 1000
  ) {
    signatures.push(
      hmacSignature(
        decryptSecret(subscription.previousSecretCiphertext, key, subscription.id),
        nowSeconds,
        body,
      ),
    );
  }
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Scrumooth-Event-Id': event.id,
      'X-Scrumooth-Event-Type': eventTypeToApi(event.type as never),
      'X-Scrumooth-Timestamp': String(nowSeconds),
      'X-Scrumooth-Signature': signatures.join(','),
    },
  };
};

export const encryptWebhookSecret = (subscriptionId: string, secret: string): string => {
  const key = decodeEncryptionKey(config.integration.encryptionKey);
  if (!key) throw new Error('INTEGRATION_ENCRYPTION_KEY is missing or invalid');
  return encryptSecret(secret, key, subscriptionId);
};

export const generateWebhookSecretMaterial = (subscriptionId: string) => {
  const secret = newWebhookSecret();
  return { secret, ciphertext: encryptWebhookSecret(subscriptionId, secret) };
};

export const fanOutOutboxEvents = async (limit = 50): Promise<number> => {
  const now = new Date();
  const pending = await prisma.integrationOutboxEvent.findMany({
    where: { dispatchedAt: null },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, teamId: true, type: true, occurredAt: true },
  });
  let processed = 0;
  for (const candidate of pending) {
    const result = await prisma.$transaction(async (tx) => {
      const claim = await tx.integrationOutboxEvent.updateMany({
        where: { id: candidate.id, dispatchedAt: null },
        data: { dispatchedAt: new Date() },
      });
      if (claim.count === 0) return 0;
      const subscriptions = await tx.integrationWebhookSubscription.findMany({
        where: {
          teamId: candidate.teamId,
          disabledAt: null,
          createdAt: { lte: candidate.occurredAt },
          eventTypes: { has: candidate.type },
          credential: {
            is: {
              teamId: candidate.teamId,
              revokedAt: null,
              disabledAt: null,
              expiresAt: { gt: now },
            },
          },
        },
        select: { id: true },
      });
      if (subscriptions.length > 0) {
        await tx.integrationWebhookDelivery.createMany({
          data: subscriptions.map((subscription) => ({
            id: generateUUIDv7(),
            eventId: candidate.id,
            subscriptionId: subscription.id,
            status: 'PENDING' as const,
            nextAttemptAt: now,
          })),
          skipDuplicates: true,
        });
      }
      return subscriptions.length;
    });
    processed += 1;
    void result;
  }
  return processed;
};

const retryDelaySeconds = (attempt: number): number => {
  const base = RETRY_SECONDS[Math.min(attempt - 1, RETRY_SECONDS.length - 1)] ?? 86400;
  return base + Math.floor(base * 0.1 * Math.random());
};

export const deliverPendingWebhooks = async (
  limit = 20,
  deps: {
    send?: typeof sendWebhookHttp;
    now?: () => Date;
  } = {},
): Promise<number> => {
  if (!config.integration.encryptionKey) return 0;
  const key = decodeEncryptionKey(config.integration.encryptionKey);
  if (!key) return 0;
  const send = deps.send ?? sendWebhookHttp;
  const clock = deps.now ?? (() => new Date());
  const now = clock();
  const candidates = await prisma.integrationWebhookDelivery.findMany({
    where: {
      status: { in: ['PENDING', 'RETRY'] },
      nextAttemptAt: { lte: now },
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true },
  });
  let attempted = 0;
  for (const candidate of candidates) {
    const lease = new Date(clock().getTime() + config.integration.webhookTimeoutMs + 30_000);
    const claim = await prisma.integrationWebhookDelivery.updateMany({
      where: {
        id: candidate.id,
        status: { in: ['PENDING', 'RETRY'] },
        nextAttemptAt: { lte: now },
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      },
      data: { lockedUntil: lease },
    });
    if (claim.count === 0) continue;
    const delivery = await prisma.integrationWebhookDelivery.findUnique({
      where: { id: candidate.id },
      include: { event: true, subscription: { include: { credential: true } } },
    });
    if (!delivery) continue;
    attempted += 1;
    const attempt = delivery.attemptCount + 1;

    const requiredScope = SCOPE_MAP[EVENT_READ_SCOPE[delivery.event.type]];
    if (
      delivery.subscription.disabledAt ||
      delivery.subscription.credential.revokedAt ||
      delivery.subscription.credential.disabledAt ||
      delivery.subscription.credential.expiresAt.getTime() <= clock().getTime() ||
      !delivery.subscription.credential.scopes.includes(requiredScope)
    ) {
      await prisma.integrationWebhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: 'DEAD_LETTER',
          attemptCount: attempt,
          lockedUntil: null,
          lastError: 'Subscription or credential is inactive or lacks the event read scope',
        },
      });
      continue;
    }

    let outcome:
      | { ok: true; statusCode: number }
      | { ok: false; statusCode?: number; retryable: boolean; error: string };
    try {
      const signed = buildSignedHeaders(delivery.subscription, delivery.event, key);
      const response = await send({
        rawUrl: delivery.subscription.endpointUrl,
        allowedHosts: config.integration.webhookAllowedHosts,
        body: signed.body,
        headers: signed.headers,
        timeoutMs: config.integration.webhookTimeoutMs,
      });
      const code = response.statusCode;
      if (code >= 200 && code < 300) outcome = { ok: true, statusCode: code };
      else
        outcome = {
          ok: false,
          statusCode: code,
          retryable: code === 408 || code === 429 || code >= 500,
          error: `Webhook receiver returned HTTP ${code}`,
        };
    } catch (error) {
      outcome = {
        ok: false,
        retryable: !(error instanceof WebhookDestinationError),
        error: error instanceof Error ? error.message : 'Webhook delivery failed',
      };
    }

    const nowAfter = clock();
    if (outcome.ok) {
      await prisma.integrationWebhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: 'DELIVERED',
          attemptCount: attempt,
          deliveredAt: nowAfter,
          lastAttemptAt: nowAfter,
          lastStatusCode: outcome.statusCode,
          lastError: null,
          lockedUntil: null,
        },
      });
    } else {
      if (outcome.statusCode === 410) {
        await prisma.integrationWebhookSubscription.updateMany({
          where: { id: delivery.subscriptionId, disabledAt: null },
          data: { disabledAt: nowAfter },
        });
      }
      const exhausted = attempt >= config.integration.webhookMaxAttempts;
      await prisma.integrationWebhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: !outcome.retryable || exhausted ? 'DEAD_LETTER' : 'RETRY',
          attemptCount: attempt,
          lastAttemptAt: nowAfter,
          lastStatusCode: outcome.statusCode ?? null,
          lastError: outcome.error.slice(0, 500),
          lockedUntil: null,
          nextAttemptAt: new Date(nowAfter.getTime() + retryDelaySeconds(attempt) * 1000),
        },
      });
    }
  }
  return attempted;
};

export const cleanupIntegrationRecords = async (): Promise<void> => {
  const now = new Date();
  const eventCutoff = new Date(now.getTime() - config.integration.eventRetentionDays * 86400000);
  const auditCutoff = new Date(now.getTime() - config.integration.auditRetentionDays * 86400000);
  const minuteCutoff = new Date(now.getTime() - 2 * 60000);
  await prisma.$transaction([
    prisma.integrationIdempotencyRecord.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.integrationRateWindow.deleteMany({ where: { windowStart: { lt: minuteCutoff } } }),
    prisma.integrationOutboxEvent.deleteMany({
      where: { occurredAt: { lt: eventCutoff }, dispatchedAt: { not: null } },
    }),
    prisma.integrationAuditLog.deleteMany({ where: { createdAt: { lt: auditCutoff } } }),
  ]);
};

export const assertIntegrationWorkerConfig = async (): Promise<void> => {
  if (!config.integration.enabled) return;
  if (config.integration.encryptionKey) {
    if (!decodeEncryptionKey(config.integration.encryptionKey)) {
      throw new Error('INTEGRATION_ENCRYPTION_KEY must decode to exactly 32 bytes');
    }
  }
  const active = await prisma.integrationWebhookSubscription.count({
    where: { disabledAt: null },
  });
  if (active > 0) {
    if (!decodeEncryptionKey(config.integration.encryptionKey)) {
      throw new Error('INTEGRATION_ENCRYPTION_KEY is required for active webhook subscriptions');
    }
    if (config.integration.webhookAllowedHosts.length === 0) {
      throw new Error(
        'INTEGRATION_WEBHOOK_ALLOWED_HOSTS is required for active webhook subscriptions',
      );
    }
  }
};

let workerTimer: NodeJS.Timeout | undefined;
let workerRunning = false;

const tick = async (): Promise<void> => {
  if (workerRunning) return;
  workerRunning = true;
  try {
    await fanOutOutboxEvents();
    await deliverPendingWebhooks();
  } catch (error) {
    console.error('Integration worker tick failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    workerRunning = false;
  }
};

export const startIntegrationWorker = (): (() => void) => {
  if (workerTimer) return () => undefined;
  workerTimer = setInterval(() => void tick(), 5000);
  workerTimer.unref();
  const cleanup = setInterval(
    () => {
      void cleanupIntegrationRecords().catch(() => undefined);
    },
    60 * 60 * 1000,
  );
  cleanup.unref();
  void tick();
  return () => {
    if (workerTimer) clearInterval(workerTimer);
    clearInterval(cleanup);
    workerTimer = undefined;
  };
};
