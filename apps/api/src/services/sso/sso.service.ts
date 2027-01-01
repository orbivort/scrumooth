import config from '../../config/index.js';
import prisma from '../../utils/prisma.js';
import { logger } from '../../utils/logger.js';
import { generateUUIDv7 } from '../../utils/uuid.js';
import { withSerializableTransaction } from '../../utils/serializableTransaction.js';
import { authService } from '../auth.service.js';

import {
  buildEndSessionUrl,
  exchangeAuthorizationCode,
  getOidcDiscovery,
  validateIdToken,
  validateLogoutToken,
  type ValidatedIdTokenClaims,
} from './oidcClient.js';
import { SsoError, createSsoError } from './sso.errors.js';
import {
  buildSsoErrorRedirectUrl,
  buildSsoRedirectUrl,
  normalizeSsoRedirect,
} from './ssoRedirect.js';
import { consumeSsoLoginState, constantTimeEqual, createSsoLoginState } from './ssoState.js';

const ALLOWED_LOCALES = new Set(['en', 'de', 'es', 'fr', 'it']);
const SUPPORTED_ROLES = new Set(['PRODUCT_OWNER', 'SCRUM_MASTER', 'DEVELOPERS']);

export interface SsoProviderInfo {
  id: string;
  displayName: string;
  loginUrl: string;
}

export interface SsoCallbackResult {
  redirectPath: string;
  userId: string;
  tokens: { accessToken: string; refreshToken: string };
}

const getProviderId = (): string => config.sso.providerId;

export const assertSsoProvider = (providerId: string): string => {
  if (!config.sso.enabled || providerId !== getProviderId()) {
    throw createSsoError('SSO_PROVIDER_UNKNOWN', 404);
  }
  return providerId;
};

export const getSsoProviderInfo = (): SsoProviderInfo[] => {
  if (!config.sso.enabled) return [];
  return [
    {
      id: getProviderId(),
      displayName: config.sso.displayName,
      loginUrl: `/api/v1/auth/sso/${getProviderId()}/start`,
    },
  ];
};

const sanitizeName = (value: string | undefined, fallback: string): string => {
  const cleaned = (value ?? '')
    // eslint-disable-next-line no-control-regex -- strip control characters from IdP display names
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 50);
  return cleaned.length > 0 ? cleaned : fallback.slice(0, 50);
};

const localPart = (email: string): string => {
  const local = email.split('@')[0] ?? '';
  return local.length > 0 ? local : 'SSO';
};

const buildNewUserNames = (
  claims: ValidatedIdTokenClaims,
): { firstName: string; lastName: string } => {
  const preferred =
    claims.preferredUsername && claims.preferredUsername.length > 0
      ? claims.preferredUsername
      : undefined;
  const firstFallback = preferred ?? localPart(claims.email);
  const lastFallback = preferred ?? '-';
  return {
    firstName: sanitizeName(claims.givenName, firstFallback),
    lastName: sanitizeName(claims.familyName, lastFallback),
  };
};

const buildExistingProfileUpdate = (
  claims: ValidatedIdTokenClaims,
): { firstName?: string; lastName?: string; locale?: string } => {
  const update: { firstName?: string; lastName?: string; locale?: string } = {};
  if (claims.givenName !== undefined || claims.preferredUsername !== undefined) {
    update.firstName = buildNewUserNames(claims).firstName;
  }
  if (claims.familyName !== undefined || claims.preferredUsername !== undefined) {
    update.lastName = buildNewUserNames(claims).lastName;
  }
  if (claims.locale && ALLOWED_LOCALES.has(claims.locale)) {
    update.locale = claims.locale;
  }
  return update;
};

const isDomainAllowed = (email: string): boolean => {
  const domains = config.sso.allowedEmailDomains;
  if (domains.length === 0) return true;
  const at = email.lastIndexOf('@');
  if (at === -1) return false;
  return domains.includes(email.slice(at + 1).toLowerCase());
};

const assertDomainAllowed = (email: string): void => {
  if (!isDomainAllowed(email)) {
    throw createSsoError('SSO_DOMAIN_NOT_ALLOWED', 403);
  }
};

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';

const profileFromExistingIdentity = async (
  provider: string,
  claims: ValidatedIdTokenClaims,
): Promise<{ userId: string; email: string }> => {
  return withSerializableTransaction(async (tx) => {
    const existing = await tx.ssoIdentity.findUnique({
      where: { provider_subject: { provider, subject: claims.sub } },
      include: { user: { select: { id: true, email: true } } },
    });
    if (!existing) {
      throw createSsoError('SSO_PROVISIONING_FAILED', 500);
    }

    const update = buildExistingProfileUpdate(claims);
    if (Object.keys(update).length > 0) {
      await tx.user.update({
        where: { id: existing.userId },
        data: update,
      });
    }

    return { userId: existing.userId, email: existing.user.email };
  });
};

const linkExistingAccount = async (
  provider: string,
  claims: ValidatedIdTokenClaims,
): Promise<{ userId: string; email: string } | null> => {
  const now = new Date();

  return withSerializableTransaction(async (tx) => {
    const existingIdentity = await tx.ssoIdentity.findUnique({
      where: { provider_subject: { provider, subject: claims.sub } },
      include: { user: { select: { id: true, email: true } } },
    });
    if (existingIdentity) {
      return { userId: existingIdentity.userId, email: existingIdentity.user.email };
    }

    const user = await tx.user.findUnique({
      where: { email: claims.email },
      select: { id: true, email: true },
    });
    if (!user) return null;

    const providerLink = await tx.ssoIdentity.findUnique({
      where: { userId_provider: { userId: user.id, provider } },
    });
    if (providerLink) {
      throw createSsoError('SSO_ACCOUNT_CONFLICT', 409);
    }

    await tx.ssoIdentity.create({
      data: {
        id: generateUUIDv7(),
        provider,
        subject: claims.sub,
        userId: user.id,
        emailAtLink: claims.email,
      },
    });

    if (config.sso.disableLocalPasswordOnLink) {
      await tx.user.update({
        where: { id: user.id },
        data: { password: null, updatedBy: user.id },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, authMethod: 'LOCAL', revokedAt: null },
        data: { revokedAt: now },
      });
    }

    return { userId: user.id, email: user.email };
  });
};

const provisionUser = async (
  provider: string,
  claims: ValidatedIdTokenClaims,
  sessionInfo?: { ipAddress?: string; userAgent?: string },
): Promise<{ userId: string; email: string }> => {
  assertDomainAllowed(claims.email);
  const names = buildNewUserNames(claims);
  const locale = claims.locale && ALLOWED_LOCALES.has(claims.locale) ? claims.locale : 'en';
  const now = new Date();

  try {
    return await withSerializableTransaction(async (tx) => {
      const existingIdentity = await tx.ssoIdentity.findUnique({
        where: { provider_subject: { provider, subject: claims.sub } },
        include: { user: { select: { id: true, email: true } } },
      });
      if (existingIdentity) {
        return { userId: existingIdentity.userId, email: existingIdentity.user.email };
      }

      const existingUser = await tx.user.findUnique({
        where: { email: claims.email },
        select: { id: true },
      });
      if (existingUser) {
        throw createSsoError('SSO_ACCOUNT_CONFLICT', 409);
      }

      const userId = generateUUIDv7();
      await tx.user.create({
        data: {
          id: userId,
          email: claims.email,
          password: null,
          firstName: names.firstName,
          lastName: names.lastName,
          locale,
          termsAcceptedAt: now,
          marketingOptIn: false,
          marketingOptInAt: null,
        },
      });
      await tx.ssoIdentity.create({
        data: {
          id: generateUUIDv7(),
          provider,
          subject: claims.sub,
          userId,
          emailAtLink: claims.email,
        },
      });
      await tx.consentRecord.create({
        data: {
          id: generateUUIDv7(),
          userId,
          consentType: 'terms_of_service',
          action: 'granted',
          version: now.toISOString().split('T')[0] ?? 'unknown',
          ipAddress: sessionInfo?.ipAddress ?? null,
          userAgent: sessionInfo?.userAgent ?? null,
        },
      });

      return { userId, email: claims.email };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const existing = await prisma.ssoIdentity.findUnique({
        where: { provider_subject: { provider, subject: claims.sub } },
        include: { user: { select: { id: true, email: true } } },
      });
      if (existing) {
        return { userId: existing.userId, email: existing.user.email };
      }
      throw createSsoError('SSO_ACCOUNT_CONFLICT', 409);
    }
    throw error;
  }
};

const resolveOrProvisionUser = async (
  provider: string,
  claims: ValidatedIdTokenClaims,
  sessionInfo?: { ipAddress?: string; userAgent?: string },
): Promise<{ userId: string; email: string }> => {
  const existing = await prisma.ssoIdentity.findUnique({
    where: { provider_subject: { provider, subject: claims.sub } },
    select: { userId: true, user: { select: { email: true } } },
  });
  if (existing) {
    return profileFromExistingIdentity(provider, claims);
  }

  assertDomainAllowed(claims.email);

  if (config.sso.linkExistingAccounts && claims.emailVerified) {
    try {
      const linked = await linkExistingAccount(provider, claims);
      if (linked) {
        logger.info('sso.account.linked', { provider, userId: linked.userId });
        return linked;
      }
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await prisma.ssoIdentity.findUnique({
          where: { provider_subject: { provider, subject: claims.sub } },
          include: { user: { select: { id: true, email: true } } },
        });
        if (raced) {
          return { userId: raced.userId, email: raced.user.email };
        }
      }
      throw error;
    }
  }

  if (config.sso.autoProvision) {
    const created = await provisionUser(provider, claims, sessionInfo);
    logger.info('sso.account.provisioned', { provider, userId: created.userId });
    return created;
  }

  throw createSsoError('SSO_ACCOUNT_NOT_PROVISIONED', 403);
};

const upsertSsoSession = async (
  userId: string,
  sid: string | undefined,
): Promise<string | null> => {
  if (!sid) return null;
  const provider = getProviderId();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.sso.sessionTtlSeconds * 1000);

  const session = await prisma.ssoSession.upsert({
    where: { provider_sid: { provider, sid } },
    create: {
      id: generateUUIDv7(),
      provider,
      sid,
      userId,
      expiresAt,
    },
    update: {
      userId,
      revokedAt: null,
      expiresAt,
    },
  });

  return session.id;
};

export const startSsoLogin = async (
  providerId: string,
  redirectRaw: string | undefined,
): Promise<{ authorizationUrl: string; state: string }> => {
  const provider = assertSsoProvider(providerId);
  const discovery = await getOidcDiscovery();
  const redirectPath = normalizeSsoRedirect(redirectRaw);
  const start = await createSsoLoginState(provider, redirectPath);

  const authorizationUrl = new URL(discovery.authorization_endpoint);
  authorizationUrl.searchParams.set('response_type', 'code');
  authorizationUrl.searchParams.set('client_id', config.sso.clientId);
  authorizationUrl.searchParams.set('redirect_uri', config.sso.redirectUri);
  authorizationUrl.searchParams.set('scope', config.sso.scopes.join(' '));
  authorizationUrl.searchParams.set('state', start.state);
  authorizationUrl.searchParams.set('nonce', start.nonce);
  authorizationUrl.searchParams.set('code_challenge', start.codeChallenge);
  authorizationUrl.searchParams.set('code_challenge_method', 'S256');

  return { authorizationUrl: authorizationUrl.toString(), state: start.state };
};

export const completeSsoCallback = async (params: {
  providerId: string;
  code: string | undefined;
  state: string | undefined;
  iss: string | undefined;
  error: string | undefined;
  cookieState: string | null;
  sessionInfo?: { ipAddress?: string; userAgent?: string };
}): Promise<SsoCallbackResult> => {
  const provider = assertSsoProvider(params.providerId);

  if (params.error) {
    if (params.state) {
      await consumeSsoLoginState(params.state, provider).catch(() => undefined);
    }
    throw createSsoError('SSO_IDP_ERROR', 400);
  }

  if (!params.state) {
    throw createSsoError('SSO_STATE_MISSING', 400);
  }
  if (!params.code || params.code.length > 4096) {
    throw createSsoError('SSO_STATE_INVALID', 400);
  }
  if (!params.cookieState || !constantTimeEqual(params.state, params.cookieState)) {
    await consumeSsoLoginState(params.state, provider).catch(() => undefined);
    throw createSsoError('SSO_STATE_INVALID', 400);
  }

  const statePayload = await consumeSsoLoginState(params.state, provider);

  if (params.iss !== undefined && params.iss !== config.sso.issuerUrl) {
    throw createSsoError('SSO_IDP_ERROR', 400);
  }

  const idToken = await exchangeAuthorizationCode({
    code: params.code,
    codeVerifier: statePayload.codeVerifier,
    redirectUri: config.sso.redirectUri,
  });
  const claims = await validateIdToken(idToken, statePayload.nonce);

  const user = await resolveOrProvisionUser(provider, claims, params.sessionInfo);
  try {
    await applyTeamRoleMappings(user.userId, claims.groups);
  } catch (error) {
    logger.warn('sso_role_mapping_failed', {
      error: error instanceof Error ? error.name : 'UNKNOWN',
    });
  }
  const ssoSessionId = await upsertSsoSession(user.userId, claims.sid);
  const tokens = await authService.issueSsoTokens(
    user.userId,
    user.email,
    ssoSessionId,
    params.sessionInfo,
  );

  logger.info('sso.login.success', {
    provider,
    userId: user.userId,
    ssoSessionId,
  });

  return {
    redirectPath: buildSsoRedirectUrl(statePayload.redirectPath),
    userId: user.userId,
    tokens,
  };
};

export const getSsoCallbackErrorRedirect = (error: unknown): string => {
  const code = error instanceof SsoError ? error.code : 'SSO_IDP_ERROR';
  return buildSsoErrorRedirectUrl(code);
};

export const getPostLogoutRedirectUri = (): string | null => {
  if (!config.app.publicUrl) return null;
  const basePath = config.app.basePath.endsWith('/')
    ? config.app.basePath
    : `${config.app.basePath}/`;
  return `${config.app.publicUrl}${basePath}login`;
};

export const buildSsoLogoutRedirect = async (authMethod: string | null): Promise<string | null> => {
  if (!config.sso.enabled || !config.sso.rpInitiatedLogout || authMethod !== 'SSO') {
    return null;
  }
  const postLogout = getPostLogoutRedirectUri();
  if (!postLogout) return null;
  try {
    return await buildEndSessionUrl(postLogout);
  } catch (error) {
    logger.warn('sso.logout.redirect_unavailable', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }
};

const revokeBySid = async (
  provider: string,
  sid: string,
  sub: string | undefined,
): Promise<boolean> => {
  const session = await prisma.ssoSession.findUnique({
    where: { provider_sid: { provider, sid } },
  });
  if (!session) return false;

  if (sub !== undefined) {
    const identity = await prisma.ssoIdentity.findUnique({
      where: { provider_subject: { provider, subject: sub } },
    });
    if (identity?.userId !== session.userId) {
      throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
    }
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.ssoSession.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.refreshToken.updateMany({
      where: { ssoSessionId: session.id, revokedAt: null },
      data: { revokedAt: now },
    });
  });
  return true;
};

const revokeBySub = async (provider: string, sub: string): Promise<boolean> => {
  const identity = await prisma.ssoIdentity.findUnique({
    where: { provider_subject: { provider, subject: sub } },
  });
  if (!identity) return false;

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.ssoSession.updateMany({
      where: { userId: identity.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.refreshToken.updateMany({
      where: { userId: identity.userId, revokedAt: null },
      data: { revokedAt: now },
    });
  });
  return true;
};

export const handleBackchannelLogout = async (params: {
  providerId: string;
  logoutToken: string;
}): Promise<void> => {
  const provider = assertSsoProvider(params.providerId);
  if (!config.sso.backchannelLogoutEnabled) {
    throw createSsoError('SSO_PROVIDER_UNKNOWN', 404);
  }

  const token = await validateLogoutToken(params.logoutToken);

  let revoked = false;
  if (token.sid) {
    revoked = await revokeBySid(provider, token.sid, token.sub);
  } else if (token.sub) {
    revoked = await revokeBySub(provider, token.sub);
  }

  if (revoked) {
    logger.info('sso.backchannel.revoked', {
      provider,
      hasSid: Boolean(token.sid),
      hasSub: Boolean(token.sub),
    });
  }
};

export const parseTeamRoleMappings = (): Array<{
  groupId: string;
  teamId: string;
  role: 'PRODUCT_OWNER' | 'SCRUM_MASTER' | 'DEVELOPERS';
}> => {
  if (!config.sso.teamRoleMappingEnabled) return [];
  try {
    const parsed = JSON.parse(config.sso.teamRoleMappingRaw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => entry as Record<string, unknown>)
      .filter(
        (entry) =>
          typeof entry.groupId === 'string' &&
          typeof entry.teamId === 'string' &&
          typeof entry.role === 'string' &&
          SUPPORTED_ROLES.has(entry.role),
      )
      .map((entry) => ({
        groupId: entry.groupId as string,
        teamId: entry.teamId as string,
        role: entry.role as 'PRODUCT_OWNER' | 'SCRUM_MASTER' | 'DEVELOPERS',
      }));
  } catch {
    return [];
  }
};

export const validateSsoTeamRoleMappingTeams = async (): Promise<void> => {
  const mappings = parseTeamRoleMappings();
  if (mappings.length === 0) return;
  const teamIds = [...new Set(mappings.map((mapping) => mapping.teamId))];
  const existing = await prisma.team.findMany({
    where: { id: { in: teamIds } },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((team) => team.id));
  const missing = teamIds.filter((teamId) => !existingIds.has(teamId));
  if (missing.length > 0) {
    throw new Error(`SSO_TEAM_ROLE_MAPPING references unknown team IDs: ${missing.join(', ')}`);
  }
};

const applyTeamRoleMappings = async (userId: string, groups: string[]): Promise<void> => {
  const mappings = parseTeamRoleMappings().filter((mapping) => groups.includes(mapping.groupId));

  for (const mapping of mappings) {
    try {
      const applied = await withSerializableTransaction(async (tx) => {
        const existing = await tx.teamMember.findUnique({
          where: { teamId_userId: { teamId: mapping.teamId, userId } },
          select: { id: true },
        });
        if (existing) return false;

        const team = await tx.team.findUnique({
          where: { id: mapping.teamId },
          select: { id: true },
        });
        if (!team) {
          logger.warn('sso_role_mapping_conflict', {
            teamId: mapping.teamId,
            role: mapping.role,
            reason: 'TEAM_NOT_FOUND',
          });
          return false;
        }

        if (mapping.role === 'PRODUCT_OWNER' || mapping.role === 'SCRUM_MASTER') {
          const occupied = await tx.teamMember.count({
            where: { teamId: mapping.teamId, role: mapping.role },
          });
          if (occupied > 0) {
            logger.warn('sso_role_mapping_conflict', {
              teamId: mapping.teamId,
              role: mapping.role,
              reason: 'ROLE_OCCUPIED',
            });
            return false;
          }
        }

        const memberCount = await tx.teamMember.count({ where: { teamId: mapping.teamId } });
        if (memberCount >= config.team.maxSize) {
          logger.warn('sso_role_mapping_conflict', {
            teamId: mapping.teamId,
            role: mapping.role,
            reason: 'TEAM_FULL',
          });
          return false;
        }

        await tx.teamMember.create({
          data: {
            id: generateUUIDv7(),
            teamId: mapping.teamId,
            userId,
            role: mapping.role,
          },
        });
        return true;
      });

      if (applied) {
        logger.info('sso.role_mapping.applied', {
          teamId: mapping.teamId,
          role: mapping.role,
        });
      }
    } catch (error) {
      logger.warn('sso_role_mapping_conflict', {
        teamId: mapping.teamId,
        role: mapping.role,
        reason: error instanceof Error ? error.name : 'UNKNOWN',
      });
    }
  }
};
