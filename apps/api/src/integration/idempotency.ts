import crypto from 'node:crypto';

import type { NextFunction, Request, Response } from 'express';

import { config } from '../config/index.js';
import type { Prisma } from '../generated/prisma/client.js';
import { withDomainTransaction } from '../domain/transaction.js';
import { generateUUIDv7 } from '../utils/uuid.js';

import { IntegrationError } from './errors.js';
import { auditData } from './outbox.js';

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export const requireIdempotencyKey = (req: Request, _res: Response, next: NextFunction): void => {
  const key = req.header('Idempotency-Key');
  if (!key || !KEY_PATTERN.test(key)) {
    next(
      new IntegrationError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'A valid Idempotency-Key header is required',
      ),
    );
    return;
  }
  req.integrationIdempotencyKey = key;
  next();
};

export interface IdempotentResponse {
  status: number;
  data?: unknown;
  headers?: Record<string, string>;
  resourceId?: string;
}

export interface IdempotentResult extends IdempotentResponse {
  data?: unknown;
  replayed?: boolean;
  error?: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
  };
}

interface StoredEnvelope {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string; details?: Array<{ field: string; message: string }> };
}

export const requestFingerprint = (req: Request): string =>
  crypto
    .createHash('sha256')
    .update(
      [
        req.method.toUpperCase(),
        req.originalUrl.split('?')[0],
        req.header('If-Match') ?? '',
        req.integrationRawBody ?? '',
      ].join('\n'),
    )
    .digest('hex');

export const withIdempotency = async (
  req: Request,
  operation: string,
  resourceType: string,
  execute: (tx: Prisma.TransactionClient) => Promise<IdempotentResponse>,
): Promise<IdempotentResult> => {
  const principal = req.integrationPrincipal;
  const key = req.integrationIdempotencyKey;
  if (!principal || !key) {
    throw new IntegrationError(401, 'INVALID_CREDENTIAL', 'Invalid integration credential');
  }
  const hash = requestFingerprint(req);
  const ttlMs = config.integration.idempotencyTtlHours * 60 * 60 * 1000;

  return withDomainTransaction(async (tx) => {
    const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${`${principal.credentialId}:${key}`})) AS locked
    `;
    if (!lockRows[0]?.locked) {
      throw new IntegrationError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Request is still processing', {
        retryAfter: 1,
      });
    }

    const existing = await tx.integrationIdempotencyRecord.findUnique({
      where: { credentialId_key: { credentialId: principal.credentialId, key } },
    });
    if (existing && existing.expiresAt.getTime() > Date.now()) {
      if (existing.requestHash !== hash) {
        throw new IntegrationError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key was already used for a different request',
        );
      }
      const envelope = existing.responseBody as StoredEnvelope | null;
      return {
        status: existing.responseStatus,
        data: envelope?.success ? envelope.data : undefined,
        headers: (existing.responseHeaders as Record<string, string> | null) ?? {},
        replayed: true,
        ...(envelope?.success === false && envelope.error ? { error: envelope.error } : {}),
      };
    }
    if (existing) {
      await tx.integrationIdempotencyRecord.delete({ where: { id: existing.id } });
    }

    await tx.$executeRawUnsafe('SAVEPOINT integration_write');
    try {
      const result = await execute(tx);
      const envelope = { success: true, data: result.data };
      await tx.integrationIdempotencyRecord.create({
        data: {
          id: generateUUIDv7(),
          credentialId: principal.credentialId,
          key,
          requestHash: hash,
          responseStatus: result.status,
          responseHeaders: result.headers ?? {},
          responseBody: envelope as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + ttlMs),
        },
      });
      await tx.integrationAuditLog.create({
        data: auditData({
          credentialId: principal.credentialId,
          teamId: principal.teamId,
          operation,
          resourceType,
          resourceId: result.resourceId ?? null,
          outcome: 'SUCCESS',
          statusCode: result.status,
          requestId: req.id ?? null,
          idempotencyKey: key,
        }),
      });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT integration_write');
      return result;
    } catch (error) {
      if (!(error instanceof IntegrationError) || error.statusCode >= 500) {
        throw error;
      }
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT integration_write');
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT integration_write');
      const envelope: StoredEnvelope = {
        success: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      };
      await tx.integrationIdempotencyRecord.create({
        data: {
          id: generateUUIDv7(),
          credentialId: principal.credentialId,
          key,
          requestHash: hash,
          responseStatus: error.statusCode,
          responseHeaders: {},
          responseBody: envelope as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + ttlMs),
        },
      });
      await tx.integrationAuditLog.create({
        data: auditData({
          credentialId: principal.credentialId,
          teamId: principal.teamId,
          operation,
          resourceType,
          outcome: 'DENIED',
          statusCode: error.statusCode,
          requestId: req.id ?? null,
          idempotencyKey: key,
        }),
      });
      return {
        status: error.statusCode,
        data: undefined,
        headers: {},
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      };
    }
  });
};
