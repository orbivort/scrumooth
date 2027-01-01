import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IntegrationError } from '../../../integration/errors.js';
import {
  requestFingerprint,
  requireIdempotencyKey,
  withIdempotency,
} from '../../../integration/idempotency.js';

const mocks = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  recordFindUnique: vi.fn(),
  recordCreate: vi.fn(),
  recordDelete: vi.fn(),
  auditCreate: vi.fn(),
}));

vi.mock('../../../utils/prisma.js', () => ({ default: { $transaction: mocks.$transaction } }));

const tx = {
  $queryRaw: mocks.$queryRaw,
  $executeRawUnsafe: mocks.$executeRawUnsafe,
  integrationIdempotencyRecord: {
    findUnique: mocks.recordFindUnique,
    create: mocks.recordCreate,
    delete: mocks.recordDelete,
  },
  integrationAuditLog: { create: mocks.auditCreate },
};

const CREDENTIAL_ID = '018f0000-0000-7000-8000-000000000001';
const TEAM_ID = '018f0000-0000-7000-8000-000000000002';

const makeRequest = (key?: string): Request =>
  ({
    method: 'POST',
    originalUrl: '/api/v1/integration/backlog-items',
    headers: key ? { 'idempotency-key': key } : {},
    header: (name: string) =>
      name.toLowerCase() === 'idempotency-key'
        ? key
        : name.toLowerCase() === 'if-match'
          ? '"v1"'
          : undefined,
    id: 'req-1',
    integrationPrincipal: {
      credentialId: CREDENTIAL_ID,
      teamId: TEAM_ID,
      scopes: ['backlog:write'],
    },
    integrationIdempotencyKey: key,
    integrationRawBody: '{"title":"x"}',
  }) as unknown as Request;

describe('integration idempotency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.$transaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) =>
      fn(tx),
    );
    mocks.$queryRaw.mockResolvedValue([{ locked: true }]);
    mocks.$executeRawUnsafe.mockResolvedValue(undefined);
    mocks.recordFindUnique.mockResolvedValue(null);
    mocks.recordCreate.mockResolvedValue({});
    mocks.recordDelete.mockResolvedValue({});
    mocks.auditCreate.mockResolvedValue({});
  });

  it('validates the Idempotency-Key header and computes a stable request fingerprint', () => {
    const next = vi.fn() as unknown as NextFunction;
    requireIdempotencyKey(makeRequest(), {} as Response, next);
    expect(next).toHaveBeenCalledWith(expect.any(IntegrationError));
    expect((next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0].code).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );

    const invalid = makeRequest('bad key!');
    const invalidNext = vi.fn() as unknown as NextFunction;
    requireIdempotencyKey(invalid, {} as Response, invalidNext);
    expect((invalidNext as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0].code).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );

    const valid = makeRequest('key-12345');
    const validNext = vi.fn() as unknown as NextFunction;
    requireIdempotencyKey(valid, {} as Response, validNext);
    expect(valid.integrationIdempotencyKey).toBe('key-12345');
    expect(validNext).toHaveBeenCalledWith();

    const hash = requestFingerprint(valid);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(requestFingerprint({ ...valid, integrationRawBody: '{}' } as Request)).not.toBe(hash);
  });

  it('rejects missing principal/key and advisory lock contention', async () => {
    await expect(
      withIdempotency(
        { ...makeRequest(), integrationPrincipal: undefined } as unknown as Request,
        'op',
        'res',
        async () => ({ status: 200 }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIAL' });

    await expect(
      withIdempotency(
        { ...makeRequest(), integrationIdempotencyKey: undefined } as unknown as Request,
        'op',
        'res',
        async () => ({ status: 200 }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIAL' });

    mocks.$queryRaw.mockResolvedValueOnce([{ locked: false }]);
    await expect(
      withIdempotency(makeRequest('key-12345'), 'op', 'res', async () => ({ status: 200 })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS', retryAfter: 1 });
  });

  it('replays stored successful and failed envelopes and detects key reuse', async () => {
    const hash = requestFingerprint(makeRequest('key-12345'));
    mocks.recordFindUnique.mockResolvedValueOnce({
      id: 'record-1',
      requestHash: hash,
      responseStatus: 201,
      responseHeaders: { ETag: '"v1"' },
      responseBody: { success: true, data: { id: 'pbi-1' } },
      expiresAt: new Date('2028-01-01T00:00:00.000Z'),
    });
    const execute = vi.fn();
    const replay = await withIdempotency(
      makeRequest('key-12345'),
      'create_pbi',
      'backlog_item',
      execute,
    );
    expect(replay).toEqual({
      status: 201,
      data: { id: 'pbi-1' },
      headers: { ETag: '"v1"' },
      replayed: true,
    });
    expect(execute).not.toHaveBeenCalled();

    mocks.recordFindUnique.mockResolvedValueOnce({
      id: 'record-2',
      requestHash: hash,
      responseStatus: 422,
      responseHeaders: null,
      responseBody: { success: false, error: { code: 'INVALID', message: 'Nope' } },
      expiresAt: new Date('2028-01-01T00:00:00.000Z'),
    });
    expect(
      await withIdempotency(makeRequest('key-12345'), 'create_pbi', 'backlog_item', execute),
    ).toEqual({
      status: 422,
      data: undefined,
      headers: {},
      replayed: true,
      error: { code: 'INVALID', message: 'Nope' },
    });

    mocks.recordFindUnique.mockResolvedValueOnce({
      id: 'record-3',
      requestHash: 'different',
      expiresAt: new Date('2028-01-01T00:00:00.000Z'),
    });
    await expect(
      withIdempotency(makeRequest('key-12345'), 'create_pbi', 'backlog_item', execute),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', statusCode: 409 });
  });

  it('deletes an expired record and persists a successful execution with an audit entry', async () => {
    mocks.recordFindUnique.mockResolvedValueOnce({
      id: 'expired-1',
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    const result = await withIdempotency(
      makeRequest('key-12345'),
      'create_pbi',
      'backlog_item',
      async () => ({
        status: 201,
        data: { id: 'pbi-2' },
        resourceId: 'pbi-2',
      }),
    );
    expect(result.status).toBe(201);
    expect(mocks.recordDelete).toHaveBeenCalledWith({ where: { id: 'expired-1' } });
    expect(mocks.$executeRawUnsafe).toHaveBeenCalledWith('SAVEPOINT integration_write');
    expect(mocks.$executeRawUnsafe).toHaveBeenCalledWith('RELEASE SAVEPOINT integration_write');
    expect(mocks.recordCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        credentialId: CREDENTIAL_ID,
        key: 'key-12345',
        responseStatus: 201,
        responseBody: { success: true, data: { id: 'pbi-2' } },
      }),
    });
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        operation: 'create_pbi',
        outcome: 'SUCCESS',
        statusCode: 201,
        idempotencyKey: 'key-12345',
      }),
    });
  });

  it('rolls back and stores deterministic 4xx failures while rethrowing 5xx and unknown errors', async () => {
    const result = await withIdempotency(
      makeRequest('key-12345'),
      'create_pbi',
      'backlog_item',
      async () => {
        throw new IntegrationError(422, 'INVALID_TRANSITION', 'Not allowed', {
          details: [{ field: 'status', message: 'Invalid' }],
        });
      },
    );
    expect(result).toEqual({
      status: 422,
      data: undefined,
      headers: {},
      error: {
        code: 'INVALID_TRANSITION',
        message: 'Not allowed',
        details: [{ field: 'status', message: 'Invalid' }],
      },
    });
    expect(mocks.$executeRawUnsafe).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT integration_write');
    expect(mocks.recordCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        responseStatus: 422,
        responseBody: {
          success: false,
          error: {
            code: 'INVALID_TRANSITION',
            message: 'Not allowed',
            details: [{ field: 'status', message: 'Invalid' }],
          },
        },
      }),
    });
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ outcome: 'DENIED', statusCode: 422, resourceId: null }),
    });

    await expect(
      withIdempotency(makeRequest('key-2'), 'op', 'res', async () => {
        throw new IntegrationError(500, 'INTERNAL_ERROR', 'Database failed');
      }),
    ).rejects.toThrow('Database failed');
    await expect(
      withIdempotency(makeRequest('key-3'), 'op', 'res', async () => {
        throw new Error('unexpected');
      }),
    ).rejects.toThrow('unexpected');
    expect(
      mocks.$executeRawUnsafe.mock.calls.filter(
        ([sql]) => sql === 'ROLLBACK TO SAVEPOINT integration_write',
      ),
    ).toHaveLength(1);
  });
});
