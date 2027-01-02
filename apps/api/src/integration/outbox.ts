import { type Prisma, type IntegrationEventType } from '../generated/prisma/client.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import prisma from '../utils/prisma.js';
import { generateUUIDv7 } from '../utils/uuid.js';

import { actorTypeForDb } from './constants.js';

export type OutboxActor =
  { kind: 'user'; userId: string } | { kind: 'integration'; credentialId: string };

export interface OutboxEventInput {
  teamId: string;
  type: IntegrationEventType;
  resourceType: string;
  resourceId: string;
  resourceVersion?: number | null;
  actor: OutboxActor;
  changedFields?: string[];
}

export const createOutboxEvent = async (
  tx: Prisma.TransactionClient,
  input: OutboxEventInput,
): Promise<void> => {
  await tx.integrationOutboxEvent.create({
    data: {
      id: `evt_${generateUUIDv7()}`,
      teamId: input.teamId,
      type: input.type,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      resourceVersion: input.resourceVersion ?? null,
      actorType: actorTypeForDb(input.actor.kind),
      actorId: input.actor.kind === 'user' ? input.actor.userId : input.actor.credentialId,
      payload: { changedFields: input.changedFields ?? [] },
    },
  });
};

export interface UserOutboxEventInput {
  teamId: string;
  type: IntegrationEventType;
  resourceType: string;
  resourceId: string;
  resourceVersion?: number | null;
  userId: string;
  changedFields?: string[];
}

export const recordUserEvent = async (
  input: UserOutboxEventInput,
  tx?: Prisma.TransactionClient,
): Promise<void> => {
  if (!config.integration.enabled) {
    return;
  }

  const data = {
    id: `evt_${generateUUIDv7()}`,
    teamId: input.teamId,
    type: input.type,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    resourceVersion: input.resourceVersion ?? null,
    actorType: actorTypeForDb('user'),
    actorId: input.userId,
    payload: { changedFields: input.changedFields ?? [] },
  };

  try {
    if (tx) {
      await tx.integrationOutboxEvent.create({ data });
    } else {
      await prisma.integrationOutboxEvent.create({ data });
    }
  } catch (error) {
    logger.error('Failed to record integration outbox event', {
      error: error instanceof Error ? error.message : String(error),
      type: input.type,
      resourceId: input.resourceId,
    });
  }
};

export interface AuditInput {
  credentialId?: string | null;
  teamId?: string | null;
  operation: string;
  resourceType?: string | null;
  resourceId?: string | null;
  outcome: string;
  statusCode?: number | null;
  requestId?: string | null;
  idempotencyKey?: string | null;
}

export const auditData = (input: AuditInput) => ({
  id: generateUUIDv7(),
  credentialId: input.credentialId ?? null,
  teamId: input.teamId ?? null,
  operation: input.operation,
  resourceType: input.resourceType ?? null,
  resourceId: input.resourceId ?? null,
  outcome: input.outcome,
  statusCode: input.statusCode ?? null,
  requestId: input.requestId ?? null,
  idempotencyKey: input.idempotencyKey ?? null,
});
