import type { NextFunction, Request, Response } from 'express';

import prisma from '../utils/prisma.js';

import { TOKEN_PREFIX } from './constants.js';
import { API_SCOPE_BY_ENUM, hasScopeClassConflict, type ApiScope } from './constants.js';
import { parseIntegrationToken, verifyIntegrationSecret } from './crypto.js';
import { IntegrationError } from './errors.js';
import type { IntegrationPrincipal } from './types.js';

const invalidCredential = (): IntegrationError =>
  new IntegrationError(401, 'INVALID_CREDENTIAL', 'Invalid integration credential');

const bearerToken = (req: Request): string | null => {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match?.[1] ?? null;
};

export const rejectIntegrationCookies = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  if (req.headers.cookie) {
    next(
      new IntegrationError(
        400,
        'INVALID_AUTH_CONTEXT',
        'Integration requests must not carry cookies',
      ),
    );
    return;
  }
  next();
};

export const authenticateIntegration = async (
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const token = bearerToken(req);
    if (!token || token.startsWith('eyJ') || !token.startsWith(TOKEN_PREFIX)) {
      throw invalidCredential();
    }
    const parsed = parseIntegrationToken(token);
    if (!parsed) throw invalidCredential();

    const credential = await prisma.integrationCredential.findUnique({
      where: { keyId: parsed.keyId },
      select: {
        id: true,
        teamId: true,
        name: true,
        keyId: true,
        secretHash: true,
        scopes: true,
        expiresAt: true,
        revokedAt: true,
        disabledAt: true,
        lastUsedAt: true,
      },
    });
    if (!credential || !verifyIntegrationSecret(parsed.secret, credential.secretHash)) {
      throw invalidCredential();
    }

    if (credential.disabledAt || !credential.teamId) {
      throw new IntegrationError(403, 'TEAM_UNAVAILABLE', 'The bound team is unavailable');
    }
    if (credential.revokedAt || credential.expiresAt.getTime() <= Date.now()) {
      throw invalidCredential();
    }

    const scopes = credential.scopes
      .map((scope) => API_SCOPE_BY_ENUM[scope])
      .filter((scope): scope is ApiScope => Boolean(scope));
    if (hasScopeClassConflict(scopes)) {
      throw new IntegrationError(
        403,
        'CREDENTIAL_SCOPE_CONFLICT',
        'Credential scope classes cannot be combined',
      );
    }

    const principal: IntegrationPrincipal = {
      credentialId: credential.id,
      teamId: credential.teamId,
      name: credential.name,
      keyId: credential.keyId,
      scopes,
    };
    req.integrationPrincipal = principal;

    const lastUsedAge = credential.lastUsedAt
      ? Date.now() - credential.lastUsedAt.getTime()
      : Infinity;
    if (lastUsedAge > 5 * 60 * 1000) {
      void prisma.integrationCredential
        .update({ where: { id: credential.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }
    next();
  } catch (error) {
    next(error);
  }
};

export const requireScope =
  (...required: ApiScope[]) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    const principal = req.integrationPrincipal;
    if (!principal) {
      next(invalidCredential());
      return;
    }
    const missing = required.find((scope) => !principal.scopes.includes(scope));
    if (missing) {
      next(
        new IntegrationError(403, 'SCOPE_REQUIRED', `This operation requires the ${missing} scope`),
      );
      return;
    }
    next();
  };

export const requireAnyScope =
  (...required: ApiScope[]) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    const principal = req.integrationPrincipal;
    if (!principal) {
      next(invalidCredential());
      return;
    }
    if (!required.some((scope) => principal.scopes.includes(scope))) {
      next(
        new IntegrationError(
          403,
          'SCOPE_REQUIRED',
          `This operation requires one of: ${required.join(', ')}`,
        ),
      );
      return;
    }
    next();
  };

export const requireTeamFixed = (req: Request, _res: Response, next: NextFunction): void => {
  if ('teamId' in req.query || (req.body && typeof req.body === 'object' && 'teamId' in req.body)) {
    next(
      new IntegrationError(
        400,
        'TEAM_FIXED_BY_CREDENTIAL',
        'teamId is fixed by the integration credential',
      ),
    );
    return;
  }
  next();
};
