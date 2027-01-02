import type { NextFunction, Request, Response } from 'express';

import { config } from '../config/index.js';
import prisma from '../utils/prisma.js';

import { IntegrationError } from './errors.js';

type RateKind = 'READ' | 'WRITE';

const limits: Record<RateKind, number> = {
  READ: config.integration.rateLimitReadPerMin,
  WRITE: config.integration.rateLimitWritePerMin,
};

export const credentialRateLimit =
  (kind: RateKind) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const principal = req.integrationPrincipal;
      if (!principal) {
        next(new IntegrationError(401, 'INVALID_CREDENTIAL', 'Invalid integration credential'));
        return;
      }
      const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000);
      const rows = await prisma.$queryRaw<Array<{ count: number }>>`
        INSERT INTO "integration_rate_windows" ("credentialId", "kind", "windowStart", "count")
        VALUES (${principal.credentialId}::uuid, ${kind}::"IntegrationRateKind", ${windowStart}, 1)
        ON CONFLICT ("credentialId", "kind", "windowStart")
        DO UPDATE SET "count" = "integration_rate_windows"."count" + 1
        RETURNING "count"
      `;
      const count = rows[0]?.count ?? 1;
      if (count > limits[kind]) {
        const retryAfter = Math.max(
          1,
          Math.ceil((windowStart.getTime() + 60000 - Date.now()) / 1000),
        );
        next(
          new IntegrationError(429, 'RATE_LIMIT_EXCEEDED', 'Integration rate limit exceeded', {
            retryAfter,
          }),
        );
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
