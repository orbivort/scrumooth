import type { Request, Response, NextFunction } from 'express';

import config from '../config/index.js';

const MAX_BACKCHANNEL_BODY_BYTES = 64 * 1024;
const MAX_LOGOUT_TOKEN_BYTES = 16 * 1024;

/**
 * Exact-match predicate for the OIDC back-channel logout route. It intentionally
 * compares the raw URL so encoded slashes, dot segments, trailing slashes, and
 * query strings never qualify for the CSRF exemption.
 */
export const isExactBackchannelLogoutRequest = (req: Request): boolean => {
  if (req.method !== 'POST') return false;
  const expected = `/api/v1/auth/sso/${config.sso.providerId}/backchannel-logout`;
  return req.originalUrl === expected && req.path === expected;
};

/**
 * Parses the back-channel form body before the global 10 MB parsers run, so the
 * route's 64 KB body cap and 16 KB token cap are effective.
 */
export const backchannelLogoutBodyGuard = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  if (!isExactBackchannelLogoutRequest(req)) {
    next();
    return;
  }

  // The endpoint is only discoverable when SSO and back-channel logout are enabled.
  if (!config.sso.enabled || !config.sso.backchannelLogoutEnabled) {
    res.status(404).end();
    return;
  }

  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    res.status(400).end();
    return;
  }

  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const declared = Number(contentLength);
    if (!Number.isFinite(declared) || declared < 0) {
      res.status(400).end();
      return;
    }
    if (declared > MAX_BACKCHANNEL_BODY_BYTES) {
      res.status(413).end();
      return;
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > MAX_BACKCHANNEL_BODY_BYTES) {
        res.status(413).end();
        return;
      }
      chunks.push(buffer);
    }
  } catch {
    res.status(400).end();
    return;
  }

  const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const tokens = params.getAll('logout_token');
  if (tokens.length !== 1) {
    res.status(400).end();
    return;
  }
  const logoutToken = tokens[0];
  const tokenBytes = logoutToken ? Buffer.byteLength(logoutToken, 'utf8') : 0;
  if (!logoutToken || tokenBytes > MAX_LOGOUT_TOKEN_BYTES) {
    res.status(tokenBytes > MAX_LOGOUT_TOKEN_BYTES ? 413 : 400).end();
    return;
  }

  req.body = { logout_token: logoutToken };
  (req as Request & { _body?: boolean })._body = true;
  next();
};
