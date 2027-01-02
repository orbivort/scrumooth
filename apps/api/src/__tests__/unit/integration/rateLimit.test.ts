import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { credentialRateLimit } from '../../../integration/rateLimit.js';
import { IntegrationError } from '../../../integration/errors.js';

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock('../../../utils/prisma.js', () => ({ default: { $queryRaw: mocks.queryRaw } }));

const call = async (req: Request): Promise<unknown> => {
  let result: unknown = 'next-called';
  await credentialRateLimit('READ')(
    req,
    {} as Response,
    ((error?: unknown) => {
      result = error ?? 'next-called';
    }) as NextFunction,
  );
  return result;
};

describe('integration credential rate limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects requests without a principal', async () => {
    const error = await call({} as Request);
    expect(error).toBeInstanceOf(IntegrationError);
    expect((error as IntegrationError).code).toBe('INVALID_CREDENTIAL');
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it('allows requests under the limit and uses count 1 when the query returns no rows', async () => {
    mocks.queryRaw.mockResolvedValueOnce([{ count: 12 }]);
    const req = { integrationPrincipal: { credentialId: 'cred-1' } } as unknown as Request;
    expect(await call(req)).toBe('next-called');
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);

    mocks.queryRaw.mockResolvedValueOnce([]);
    expect(await call(req)).toBe('next-called');
  });

  it('returns 429 with Retry-After when the limit is exceeded', async () => {
    mocks.queryRaw.mockResolvedValue([{ count: 301 }]);
    const error = (await call({
      integrationPrincipal: { credentialId: 'cred-1' },
    } as unknown as Request)) as IntegrationError;
    expect(error.statusCode).toBe(429);
    expect(error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(error.retryAfter).toBeGreaterThanOrEqual(1);
    expect(error.retryAfter).toBeLessThanOrEqual(60);
  });

  it('forwards unexpected database errors to next', async () => {
    mocks.queryRaw.mockRejectedValueOnce(new Error('connection lost'));
    const error = await call({
      integrationPrincipal: { credentialId: 'cred-1' },
    } as unknown as Request);
    expect((error as Error).message).toBe('connection lost');
  });
});
