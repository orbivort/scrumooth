import type { NextFunction, Request, Response } from 'express';

import { AppError } from '../utils/errors.js';

export class IntegrationError extends AppError {
  readonly retryAfter?: number;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    options: { details?: Array<{ field: string; message: string }>; retryAfter?: number } = {},
  ) {
    super(message, statusCode, code, options.details);
    this.retryAfter = options.retryAfter;
  }
}

export const validationError = (details: Array<{ field: string; message: string }>) =>
  new IntegrationError(400, 'VALIDATION_ERROR', 'Validation failed', { details });

export const scopeRequired = (scope: string) =>
  new IntegrationError(403, 'SCOPE_REQUIRED', `This operation requires the ${scope} scope`);

export const resourceNotFound = () =>
  new IntegrationError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');

export const domainViolation = (code: string, message: string) =>
  new IntegrationError(422, code, message);

export const sendIntegrationData = (
  res: Response,
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): void => {
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.status(status).json({ success: true, data });
};

export const integrationErrorHandler = (
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  const integrationError =
    error instanceof IntegrationError
      ? error
      : error instanceof SyntaxError && 'status' in error
        ? new IntegrationError(400, 'VALIDATION_ERROR', 'Malformed JSON body')
        : error instanceof AppError
          ? new IntegrationError(
              error.statusCode,
              error.code === 'NOT_FOUND' ? 'RESOURCE_NOT_FOUND' : error.code,
              error.message,
              { details: error.details },
            )
          : new IntegrationError(500, 'INTERNAL_ERROR', 'Internal server error');

  if (integrationError.statusCode >= 500) {
    console.error('Integration request failed', {
      requestId: req.id,
      code: integrationError.code,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (integrationError.retryAfter !== undefined) {
    res.setHeader('Retry-After', String(integrationError.retryAfter));
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(integrationError.statusCode).json({
    success: false,
    error: {
      code: integrationError.code,
      message: integrationError.message,
      ...(integrationError.details ? { details: integrationError.details } : {}),
      requestId: req.id ?? null,
    },
  });
};
