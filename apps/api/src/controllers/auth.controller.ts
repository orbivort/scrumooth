// Auth Controller
import { type Request, type Response } from 'express';
import { DEFAULT_LOCALE, isSupportedLocale } from '@scrumooth/shared';

import { authService } from '../services/auth.service.js';
import { buildSsoLogoutRedirect } from '../services/sso/sso.service.js';
import {
  asyncHandler,
  createSuccessResponse,
  BadRequestError,
  UnauthorizedError,
} from '../utils/errors.js';
import { getParamValue } from '../utils/validation.js';
import {
  getAccessTokenCookieOptions,
  getRefreshTokenCookieOptions,
  getClearCookieOptions,
  getLocaleCookieOptions,
  COOKIE_NAMES,
} from '../utils/cookieConfig.js';
import config from '../config/index.js';
import {
  auditAuthEvent,
  auditResourceEvent,
  AuditEventTypes,
  AuditActions,
  AuditResults,
} from '../utils/auditLogger.js';
import type {
  RegisterInput,
  LoginInput,
  DeleteAccountInput,
  UpdateProfileInput,
  ChangePasswordInput,
  ScheduleDeletionInput,
  ForceDeleteInput,
  ForgotPasswordInput,
  ResetPasswordInput,
} from '../validations/auth.validation.js';
import prisma from '../utils/prisma.js';

interface SessionInfo {
  userAgent?: string;
  ipAddress?: string;
}

const sanitizeHeaderForLog = (value?: string): string | undefined => {
  if (!value) {
    return undefined;
  }

  return value.replace(/[\r\n]+/g, ' ').trim();
};

const headerValueToString = (value: string | string[] | undefined): string | undefined => {
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  return value;
};

const extractSessionInfo = (req: Request): SessionInfo => ({
  userAgent: sanitizeHeaderForLog(headerValueToString(req.headers['user-agent'])),
  ipAddress: sanitizeHeaderForLog(
    req.ip ?? headerValueToString(req.headers['x-forwarded-for'])?.split(',')[0]?.trim(),
  ),
});

export const register = asyncHandler(async (req: Request, res: Response) => {
  const data = req.body as RegisterInput;
  const sessionInfo = extractSessionInfo(req);
  const result = await authService.register(data, sessionInfo);

  // Audit log: successful registration
  auditAuthEvent('REGISTER', 'SUCCESS', {
    userId: result.user.id,
    email: result.user.email,
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  // Set httpOnly cookies
  res.cookie(COOKIE_NAMES.ACCESS_TOKEN, result.tokens.accessToken, getAccessTokenCookieOptions());
  res.cookie(
    COOKIE_NAMES.REFRESH_TOKEN,
    result.tokens.refreshToken,
    getRefreshTokenCookieOptions(),
  );

  // Set locale cookie for SSR/refresh (validated against supported locales)
  res.cookie(
    COOKIE_NAMES.LOCALE,
    isSupportedLocale(result.user.locale) ? result.user.locale : DEFAULT_LOCALE,
    getLocaleCookieOptions('node', config.nodeEnv === 'production'),
  );

  // Return user and session info, but NOT tokens
  res.status(201).json(
    createSuccessResponse({
      user: result.user,
      sessionInfo: result.sessionInfo,
    }),
  );
});

export const getRegistrationPolicy = asyncHandler(async (_req: Request, res: Response) => {
  // Public, unauthenticated endpoint reflecting the current registration policy.
  // The allowed-domain list is not secret; enforcement remains server-side regardless.
  res.json(
    createSuccessResponse({
      restricted: config.registration.isRestricted,
      allowedDomains: config.registration.allowedEmailDomains,
    }),
  );
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = req.body as LoginInput;
  const sessionInfo = extractSessionInfo(req);

  try {
    const result = await authService.login(email, password, sessionInfo);

    // Audit log: successful login
    auditAuthEvent('LOGIN', 'SUCCESS', {
      userId: result.user.id,
      email: result.user.email,
      ipAddress: sessionInfo.ipAddress,
      userAgent: sessionInfo.userAgent,
    });

    // Set httpOnly cookies
    res.cookie(COOKIE_NAMES.ACCESS_TOKEN, result.tokens.accessToken, getAccessTokenCookieOptions());
    res.cookie(
      COOKIE_NAMES.REFRESH_TOKEN,
      result.tokens.refreshToken,
      getRefreshTokenCookieOptions(),
    );

    // Set locale cookie for SSR/refresh (validated against supported locales)
    res.cookie(
      COOKIE_NAMES.LOCALE,
      isSupportedLocale(result.user.locale) ? result.user.locale : DEFAULT_LOCALE,
      getLocaleCookieOptions('node', config.nodeEnv === 'production'),
    );

    // Return user and session info, but NOT tokens
    res.json(
      createSuccessResponse({
        user: result.user,
        sessionInfo: result.sessionInfo,
      }),
    );
  } catch (error) {
    // Audit log: failed login
    auditAuthEvent('LOGIN', 'FAILURE', {
      email,
      ipAddress: sessionInfo.ipAddress,
      userAgent: sessionInfo.userAgent,
      reason: error instanceof Error ? error.message : 'Authentication failed',
    });
    throw error;
  }
});

export const logout = asyncHandler(async (req: Request, res: Response) => {
  const refreshToken = req.cookies[COOKIE_NAMES.REFRESH_TOKEN];
  const sessionInfo = extractSessionInfo(req);

  if (refreshToken) {
    const logoutResult = await authService.logout(refreshToken);
    const redirectUrl = await buildSsoLogoutRedirect(logoutResult.authMethod);

    // Audit log: logout
    auditAuthEvent('LOGOUT', 'SUCCESS', {
      userId: req.userId,
      ipAddress: sessionInfo.ipAddress,
      userAgent: sessionInfo.userAgent,
    });

    // Clear httpOnly cookies
    res.clearCookie(COOKIE_NAMES.ACCESS_TOKEN, getClearCookieOptions());
    res.clearCookie(COOKIE_NAMES.REFRESH_TOKEN, getClearCookieOptions());

    res.json(
      createSuccessResponse({
        message: 'Logged out successfully',
        ...(redirectUrl ? { redirectUrl } : {}),
      }),
    );
    return;
  }

  // Audit log: logout
  auditAuthEvent('LOGOUT', 'SUCCESS', {
    userId: req.userId,
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  // Clear httpOnly cookies
  res.clearCookie(COOKIE_NAMES.ACCESS_TOKEN, getClearCookieOptions());
  res.clearCookie(COOKIE_NAMES.REFRESH_TOKEN, getClearCookieOptions());

  res.json(createSuccessResponse({ message: 'Logged out successfully' }));
});

export const logoutAllSessions = asyncHandler(async (req: Request, res: Response) => {
  const sessionInfo = extractSessionInfo(req);

  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  await authService.logoutAllSessions(userId);

  // Audit log: logout all sessions
  auditAuthEvent('LOGOUT_ALL', 'SUCCESS', {
    userId: req.userId,
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  // Clear httpOnly cookies
  res.clearCookie(COOKIE_NAMES.ACCESS_TOKEN, getClearCookieOptions());
  res.clearCookie(COOKIE_NAMES.REFRESH_TOKEN, getClearCookieOptions());

  res.json(
    createSuccessResponse({
      message: 'All sessions logged out successfully',
    }),
  );
});

export const refreshToken = asyncHandler(async (req: Request, res: Response) => {
  const refreshToken = req.cookies[COOKIE_NAMES.REFRESH_TOKEN];

  if (!refreshToken) {
    throw new BadRequestError('Refresh token not found');
  }

  const sessionInfo = extractSessionInfo(req);
  const result = await authService.refreshAccessToken(refreshToken, sessionInfo);

  // Audit log: token refresh
  auditAuthEvent('TOKEN_REFRESH', 'SUCCESS', {
    userId: result.sessionInfo.userId,
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  // Set new httpOnly cookies
  res.cookie(COOKIE_NAMES.ACCESS_TOKEN, result.accessToken, getAccessTokenCookieOptions());
  res.cookie(COOKIE_NAMES.REFRESH_TOKEN, result.refreshToken, getRefreshTokenCookieOptions());

  // Return session info, but NOT tokens
  res.json(
    createSuccessResponse({
      sessionInfo: result.sessionInfo,
    }),
  );
});

export const updateActivity = asyncHandler(async (req: Request, res: Response) => {
  const refreshToken = req.cookies[COOKIE_NAMES.REFRESH_TOKEN];

  if (refreshToken) {
    await authService.updateActivity(refreshToken);
  }

  res.json(createSuccessResponse({ message: 'Activity updated' }));
});

export const getCurrentUser = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  const user = await authService.getCurrentUser(userId);
  res.json(createSuccessResponse(user));
});

export const getActiveSessions = asyncHandler(async (req: Request, res: Response) => {
  if (!req.userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  const sessions = await authService.getActiveSessions(req.userId);
  const sanitizedSessions = sessions.map((session) => ({
    id: session.id,
    createdAt: session.createdAt,
    lastActivityAt: session.lastActivityAt,
    expiresAt: session.expiresAt,
    userAgent: session.userAgent,
    ipAddress: session.ipAddress,
    authMethod: session.authMethod,
  }));

  res.json(createSuccessResponse(sanitizedSessions));
});

export const revokeSession = asyncHandler(async (req: Request, res: Response) => {
  const tokenId = getParamValue(req.params.tokenId);
  if (!tokenId) {
    throw new BadRequestError('Token ID is required');
  }
  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  await authService.revokeSession(tokenId, userId);

  res.json(createSuccessResponse({ message: 'Session revoked successfully' }));
});

export const checkDeletionEligibility = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  const result = await authService.checkDeletionEligibility(userId);
  res.json(createSuccessResponse(result));
});

export const deleteAccount = asyncHandler(async (req: Request, res: Response) => {
  const { confirmation } = req.body as DeleteAccountInput;
  const sessionInfo = extractSessionInfo(req);

  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  await authService.deleteAccount(userId, confirmation);

  // Audit log: account deletion
  auditAuthEvent('ACCOUNT_DELETE', 'SUCCESS', {
    userId: req.userId,
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  // Clear httpOnly cookies
  res.clearCookie(COOKIE_NAMES.ACCESS_TOKEN, getClearCookieOptions());
  res.clearCookie(COOKIE_NAMES.REFRESH_TOKEN, getClearCookieOptions());

  res.json(
    createSuccessResponse({
      message: 'Account deleted successfully',
    }),
  );
});

export const scheduleDeletion = asyncHandler(async (req: Request, res: Response) => {
  const { confirmation } = req.body as ScheduleDeletionInput;

  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  const result = await authService.scheduleDeletion(userId, confirmation);

  res.status(201).json(
    createSuccessResponse({
      id: result.id,
      requestedAt: result.requestedAt.toISOString(),
      scheduledDeletionAt: result.scheduledDeletionAt.toISOString(),
      gracePeriodDays: result.gracePeriodDays,
      status: result.status,
      blockedTeamIds: result.blockedTeamIds,
    }),
  );
});

export const cancelScheduledDeletion = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  await authService.cancelScheduledDeletion(userId);

  res.json(createSuccessResponse({ message: 'Scheduled deletion cancelled successfully' }));
});

export const forceDeleteAccount = asyncHandler(async (req: Request, res: Response) => {
  const { confirmation } = req.body as ForceDeleteInput;

  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  await authService.forceDeleteAccount(userId, confirmation);

  res.clearCookie(COOKIE_NAMES.ACCESS_TOKEN, getClearCookieOptions());
  res.clearCookie(COOKIE_NAMES.REFRESH_TOKEN, getClearCookieOptions());

  res.json(createSuccessResponse({ message: 'Account deleted successfully' }));
});

export const getDeletionStatus = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  const result = await authService.getDeletionStatus(userId);

  res.json(createSuccessResponse(result));
});

export const updateProfile = asyncHandler(async (req: Request, res: Response) => {
  const data = req.body as UpdateProfileInput;
  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }

  // Fetch previous locale before the update for audit comparison
  const previous = await prisma.user.findUnique({
    where: { id: userId },
    select: { locale: true },
  });

  const user = await authService.updateProfile(userId, data);

  // Audit-log locale change if it changed
  if (data.locale && data.locale !== previous?.locale) {
    auditResourceEvent(
      AuditEventTypes.USER,
      AuditActions.UPDATE,
      AuditResults.SUCCESS,
      { type: 'user', id: userId, name: user.email },
      { field: 'locale', from: previous?.locale ?? DEFAULT_LOCALE, to: data.locale },
    );
  }

  // Keep the locale cookie in sync for SSR/refresh (validated against supported locales)
  res.cookie(
    COOKIE_NAMES.LOCALE,
    isSupportedLocale(user.locale) ? user.locale : DEFAULT_LOCALE,
    getLocaleCookieOptions('node', config.nodeEnv === 'production'),
  );

  res.json(createSuccessResponse(user));
});

export const changePassword = asyncHandler(async (req: Request, res: Response) => {
  const data = req.body as ChangePasswordInput;
  const sessionInfo = extractSessionInfo(req);

  const userId = req.userId;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  await authService.changePassword(userId, data.currentPassword, data.newPassword, sessionInfo);

  // Audit log: password change
  auditAuthEvent('PASSWORD_CHANGE', 'SUCCESS', {
    userId: req.userId,
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  res.json(
    createSuccessResponse({
      message: 'Password changed successfully',
    }),
  );
});

export const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
  const { email } = req.body as ForgotPasswordInput;
  const sessionInfo = extractSessionInfo(req);

  await authService.requestPasswordReset(email, sessionInfo);

  res.json(
    createSuccessResponse({
      message: 'If an account with that email exists, a password reset link has been sent.',
    }),
  );
});

export const validateResetToken = asyncHandler(async (req: Request, res: Response) => {
  const token = getParamValue(req.params.token);

  if (!token) {
    throw new BadRequestError('Reset token is required');
  }

  const result = await authService.validateResetToken(token);

  res.json(createSuccessResponse(result));
});

export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  const { token, newPassword } = req.body as ResetPasswordInput;
  const sessionInfo = extractSessionInfo(req);

  await authService.resetPassword(token, newPassword, sessionInfo);

  // Audit log: password reset
  auditAuthEvent('PASSWORD_RESET', 'SUCCESS', {
    ipAddress: sessionInfo.ipAddress,
    userAgent: sessionInfo.userAgent,
  });

  res.json(
    createSuccessResponse({
      message: 'Password reset successfully',
    }),
  );
});
