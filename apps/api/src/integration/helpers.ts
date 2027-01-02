import { IntegrationError } from './errors.js';

const ETAG_PATTERN = /^"v([1-9][0-9]{0,8})"$/;

export const etagFor = (version: number): string => `"v${version}"`;

export const requireIfMatch = (header: string | undefined): number => {
  if (!header) {
    throw new IntegrationError(428, 'PRECONDITION_REQUIRED', 'If-Match header is required');
  }
  const match = ETAG_PATTERN.exec(header.trim());
  if (!match) {
    throw new IntegrationError(412, 'PRECONDITION_FAILED', 'If-Match does not match the resource');
  }
  return Number(match[1]);
};

export const assertVersion = (expected: number, actual: number): void => {
  if (expected !== actual) {
    throw new IntegrationError(412, 'PRECONDITION_FAILED', 'Resource has changed; re-read it');
  }
};

export interface SyncCursor {
  updatedAt: Date;
  id: string;
}

export const encodeCursor = (cursor: SyncCursor): string =>
  Buffer.from(
    JSON.stringify({ v: 1, t: cursor.updatedAt.toISOString(), id: cursor.id }),
    'utf8',
  ).toString('base64url');

export const decodeCursor = (value: string | undefined): SyncCursor | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as {
      v?: unknown;
      t?: unknown;
      id?: unknown;
    };
    if (
      parsed.v !== 1 ||
      typeof parsed.t !== 'string' ||
      typeof parsed.id !== 'string' ||
      Number.isNaN(new Date(parsed.t).getTime()) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.id)
    ) {
      throw new Error('Invalid cursor');
    }
    return { updatedAt: new Date(parsed.t), id: parsed.id };
  } catch {
    throw new IntegrationError(400, 'VALIDATION_ERROR', 'Invalid cursor', {
      details: [{ field: 'cursor', message: 'Invalid cursor' }],
    });
  }
};

export const parseUpdatedSince = (value: unknown): Date | null => {
  if (value === undefined) return null;
  if (typeof value !== 'string') {
    throw new IntegrationError(400, 'VALIDATION_ERROR', 'Invalid updatedSince', {
      details: [{ field: 'updatedSince', message: 'Must be an ISO-8601 timestamp' }],
    });
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new IntegrationError(400, 'VALIDATION_ERROR', 'Invalid updatedSince', {
      details: [{ field: 'updatedSince', message: 'Must be an ISO-8601 timestamp' }],
    });
  }
  return parsed;
};

export const parseLimit = (value: unknown): number => {
  if (value === undefined) return 50;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new IntegrationError(400, 'VALIDATION_ERROR', 'Invalid limit', {
      details: [{ field: 'limit', message: 'Must be an integer from 1 to 100' }],
    });
  }
  return parsed;
};

export const keysetWhere = (
  cursor: SyncCursor | null,
  updatedSince: Date | null,
): Record<string, unknown> => {
  if (cursor) {
    return {
      OR: [
        { updatedAt: { gt: cursor.updatedAt } },
        { updatedAt: cursor.updatedAt, id: { gt: cursor.id } },
      ],
    };
  }
  return updatedSince ? { updatedAt: { gt: updatedSince } } : {};
};
