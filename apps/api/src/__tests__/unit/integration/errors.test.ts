import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { AppError, NotFoundError } from '../../../utils/errors.js';
import {
  IntegrationError,
  domainViolation,
  integrationErrorHandler,
  resourceNotFound,
  scopeRequired,
  sendIntegrationData,
  validationError,
} from '../../../integration/errors.js';

type ResponseBody = {
  success?: boolean;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string | null;
  };
};

const mockResponse = () => {
  const res = {
    headers: {} as Record<string, string>,
    statusCode: 200,
    body: {} as ResponseBody,
    setHeader: vi.fn((key: string, value: string) => {
      res.headers[key] = value;
      return res;
    }),
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((payload: ResponseBody) => {
      res.body = payload;
      return res;
    }),
  };
  return res as unknown as Response & {
    headers: Record<string, string>;
    statusCode: number;
    body: ResponseBody;
    setHeader: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
};

const mockRequest = (id?: string) => ({ id }) as unknown as Request;

describe('integration errors', () => {
  it('constructs typed errors with details and retryAfter', () => {
    const details = [{ field: 'title', message: 'Required' }];
    const validation = validationError(details);
    expect(validation).toBeInstanceOf(IntegrationError);
    expect(validation).toBeInstanceOf(AppError);
    expect(validation.statusCode).toBe(400);
    expect(validation.code).toBe('VALIDATION_ERROR');
    expect(validation.message).toBe('Validation failed');
    expect(validation.details).toEqual(details);
    expect(validation.retryAfter).toBeUndefined();

    const scoped = scopeRequired('backlog:write');
    expect(scoped.statusCode).toBe(403);
    expect(scoped.code).toBe('SCOPE_REQUIRED');
    expect(scoped.message).toContain('backlog:write');
    expect(scoped.retryAfter).toBeUndefined();

    expect(resourceNotFound().statusCode).toBe(404);
    expect(resourceNotFound().code).toBe('RESOURCE_NOT_FOUND');

    const violation = domainViolation('INVALID_TRANSITION', 'Cannot start sprint');
    expect(violation.statusCode).toBe(422);
    expect(violation.code).toBe('INVALID_TRANSITION');
    expect(violation.message).toBe('Cannot start sprint');

    const throttled = new IntegrationError(429, 'RATE_LIMITED', 'Too many requests', {
      retryAfter: 12,
    });
    expect(throttled.retryAfter).toBe(12);
  });

  it('sends successful data with custom status and headers', () => {
    const res = mockResponse();
    sendIntegrationData(res, { id: '1' }, 201, { ETag: '"v1"' });
    expect(res.setHeader).toHaveBeenCalledWith('ETag', '"v1"');
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { id: '1' } });
  });

  it('serializes IntegrationError with details, requestId, Retry-After and no-store', () => {
    const res = mockResponse();
    integrationErrorHandler(
      validationError([{ field: 'title', message: 'Required' }]),
      mockRequest('req-1'),
      res,
      vi.fn(),
    );
    expect(res.headers).toEqual({ 'Cache-Control': 'no-store' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: [{ field: 'title', message: 'Required' }],
        requestId: 'req-1',
      },
    });

    const throttledRes = mockResponse();
    integrationErrorHandler(
      new IntegrationError(429, 'RATE_LIMITED', 'Slow down', { retryAfter: 30 }),
      mockRequest(),
      throttledRes,
      vi.fn(),
    );
    expect(throttledRes.headers['Retry-After']).toBe('30');
    expect(throttledRes.headers['Cache-Control']).toBe('no-store');
    expect(throttledRes.body.error.requestId).toBeNull();
  });

  it('maps malformed JSON SyntaxError to a validation error', () => {
    const res = mockResponse();
    const syntaxError = Object.assign(new SyntaxError('Unexpected token'), { status: 400 });
    integrationErrorHandler(syntaxError, mockRequest('req-2'), res, vi.fn());
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Malformed JSON body',
      requestId: 'req-2',
    });
  });

  it('translates AppError codes and preserves details', () => {
    const details = [{ field: 'teamId', message: 'Invalid' }];
    const notFoundRes = mockResponse();
    integrationErrorHandler(new NotFoundError('Team'), mockRequest('req-3'), notFoundRes, vi.fn());
    expect(notFoundRes.statusCode).toBe(404);
    expect(notFoundRes.body.error.code).toBe('RESOURCE_NOT_FOUND');

    const appErrorRes = mockResponse();
    integrationErrorHandler(
      new AppError('Conflict', 409, 'CONFLICT', details),
      mockRequest('req-4'),
      appErrorRes,
      vi.fn(),
    );
    expect(appErrorRes.statusCode).toBe(409);
    expect(appErrorRes.body.error).toEqual({
      code: 'CONFLICT',
      message: 'Conflict',
      details,
      requestId: 'req-4',
    });
  });

  it('hides unexpected failures behind a generic 500 and logs server-side', () => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = mockResponse();
    integrationErrorHandler(new Error('db password secret'), mockRequest('req-5'), res, vi.fn());
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      requestId: 'req-5',
    });
    expect(logSpy).toHaveBeenCalledWith('Integration request failed', {
      requestId: 'req-5',
      code: 'INTERNAL_ERROR',
      error: 'db password secret',
    });

    const stringRes = mockResponse();
    integrationErrorHandler('boom', mockRequest('req-6'), stringRes, vi.fn());
    expect(stringRes.statusCode).toBe(500);
    expect(logSpy).toHaveBeenLastCalledWith('Integration request failed', {
      requestId: 'req-6',
      code: 'INTERNAL_ERROR',
      error: 'boom',
    });
  });
});
