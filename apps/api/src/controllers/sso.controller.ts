import type { Request, Response } from 'express';

import config from '../config/index.js';
import { logger } from '../utils/logger.js';
import { asyncHandler, createSuccessResponse } from '../utils/errors.js';
import {
  getAccessTokenCookieOptions,
  getRefreshTokenCookieOptions,
  COOKIE_NAMES,
} from '../utils/cookieConfig.js';
import {
  getClearSsoStateCookieOptions,
  getSsoStateCookieName,
  getSsoStateCookieOptions,
  readSsoStateCookie,
} from '../services/sso/ssoState.js';
import {
  assertSsoProvider,
  completeSsoCallback,
  getSsoCallbackErrorRedirect,
  getSsoProviderInfo,
  handleBackchannelLogout,
  startSsoLogin,
} from '../services/sso/sso.service.js';
import { SsoError } from '../services/sso/sso.errors.js';

const queryString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

export const getProviders = asyncHandler(async (_req: Request, res: Response) => {
  res.json(createSuccessResponse({ providers: getSsoProviderInfo() }));
});

export const start = asyncHandler(async (req: Request, res: Response) => {
  const providerId = typeof req.params.provider === 'string' ? req.params.provider : '';
  const redirect = queryString(req.query.redirect);
  const { authorizationUrl, state } = await startSsoLogin(providerId, redirect);

  res.cookie(getSsoStateCookieName(), state, getSsoStateCookieOptions(config.sso.stateTtlSeconds));
  res.redirect(302, authorizationUrl);
});

export const callback = asyncHandler(async (req: Request, res: Response) => {
  const providerId = typeof req.params.provider === 'string' ? req.params.provider : '';
  const code = queryString(req.query.code);
  const state = queryString(req.query.state);
  const iss = queryString(req.query.iss);
  const error = queryString(req.query.error);
  const cookieState = readSsoStateCookie(req);

  try {
    const result = await completeSsoCallback({
      providerId,
      code,
      state,
      iss,
      error,
      cookieState,
      sessionInfo: {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.clearCookie(getSsoStateCookieName(), getClearSsoStateCookieOptions());
    res.cookie(COOKIE_NAMES.ACCESS_TOKEN, result.tokens.accessToken, getAccessTokenCookieOptions());
    res.cookie(
      COOKIE_NAMES.REFRESH_TOKEN,
      result.tokens.refreshToken,
      getRefreshTokenCookieOptions(),
    );
    res.redirect(302, result.redirectPath);
  } catch (err) {
    res.clearCookie(getSsoStateCookieName(), getClearSsoStateCookieOptions());

    if (err instanceof SsoError && err.code === 'SSO_PROVIDER_UNKNOWN') {
      throw err;
    }

    const codeValue = err instanceof SsoError ? err.code : 'SSO_IDP_ERROR';
    logger.warn('sso.login.failure', {
      provider: providerId,
      errorCode: codeValue,
    });
    res.redirect(302, getSsoCallbackErrorRedirect(err));
  }
});

export const backchannelLogout = asyncHandler(async (req: Request, res: Response) => {
  const providerId = typeof req.params.provider === 'string' ? req.params.provider : '';
  const logoutToken =
    req.body && typeof req.body === 'object' && typeof req.body.logout_token === 'string'
      ? req.body.logout_token
      : '';

  if (!logoutToken) {
    res.status(400).end();
    return;
  }

  try {
    assertSsoProvider(providerId);
    await handleBackchannelLogout({ providerId, logoutToken });
    res.status(200).end();
  } catch (err) {
    if (err instanceof SsoError) {
      logger.warn('sso.backchannel.rejected', {
        provider: providerId,
        errorCode: err.code,
      });
      res.status(err.statusCode === 404 ? 404 : 400).end();
      return;
    }
    logger.warn('sso.backchannel.rejected', { provider: providerId, errorCode: 'UNKNOWN' });
    res.status(400).end();
  }
});
