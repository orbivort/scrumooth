import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import config from '../../../config/index.js';
import {
  backchannelLogoutBodyGuard,
  isExactBackchannelLogoutRequest,
} from '../../../middleware/ssoBackchannel.middleware.js';
import { createMockNext, createMockRequest, createMockResponse } from '../../setup/testSetup.js';

interface MutableSsoConfig {
  enabled: boolean;
  providerId: string;
  backchannelLogoutEnabled: boolean;
}

const runtimeConfig = config as unknown as { sso: MutableSsoConfig };
const originalSso = { ...runtimeConfig.sso };

const EXPECTED_PATH = `/api/v1/auth/sso/${originalSso.providerId}/backchannel-logout`;

const createStreamRequest = (
  chunks: Array<string | Buffer>,
  options: {
    headers?: Record<string, string | undefined>;
    method?: string;
    originalUrl?: string;
    path?: string;
  } = {},
) => {
  const stream = Readable.from(chunks);
  return Object.assign(stream, createMockRequest(), {
    method: options.method ?? 'POST',
    originalUrl: options.originalUrl ?? EXPECTED_PATH,
    path: options.path ?? EXPECTED_PATH,
    headers: options.headers ?? {},
  }) as unknown as ReturnType<typeof createMockRequest> & Readable;
};

const createResponse = () => {
  const res = createMockResponse() as ReturnType<typeof createMockResponse> & {
    end: ReturnType<typeof vi.fn>;
  };
  res.end = vi.fn(() => res);
  return res;
};

describe('ssoBackchannel middleware', () => {
  beforeEach(() => {
    runtimeConfig.sso.enabled = true;
    runtimeConfig.sso.providerId = 'keycloak';
    runtimeConfig.sso.backchannelLogoutEnabled = true;
  });

  afterEach(() => {
    Object.assign(runtimeConfig.sso, originalSso);
  });

  describe('isExactBackchannelLogoutRequest', () => {
    it('matches only the exact POST route', () => {
      expect(
        isExactBackchannelLogoutRequest(
          createMockRequest({
            method: 'POST',
            originalUrl: EXPECTED_PATH,
            path: EXPECTED_PATH,
          }) as never,
        ),
      ).toBe(true);

      expect(
        isExactBackchannelLogoutRequest(
          createMockRequest({
            method: 'GET',
            originalUrl: EXPECTED_PATH,
            path: EXPECTED_PATH,
          }) as never,
        ),
      ).toBe(false);

      expect(
        isExactBackchannelLogoutRequest(
          createMockRequest({
            method: 'POST',
            originalUrl: `${EXPECTED_PATH}?x=1`,
            path: EXPECTED_PATH,
          }) as never,
        ),
      ).toBe(false);

      expect(
        isExactBackchannelLogoutRequest(
          createMockRequest({
            method: 'POST',
            originalUrl: EXPECTED_PATH,
            path: `/api/v1/auth/sso/keycloak/${'x'}`,
          }) as never,
        ),
      ).toBe(false);
    });
  });

  describe('backchannelLogoutBodyGuard', () => {
    it('passes through non-matching requests', async () => {
      const req = createStreamRequest([], {
        method: 'POST',
        originalUrl: '/api/v1/auth/login',
        path: '/api/v1/auth/login',
      });
      const res = createResponse();
      const next = createMockNext();

      await backchannelLogoutBodyGuard(req as never, res as never, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.end).not.toHaveBeenCalled();
    });

    it('returns 404 when SSO or back-channel logout is disabled', async () => {
      runtimeConfig.sso.enabled = false;
      let res = createResponse();
      let next = createMockNext();
      await backchannelLogoutBodyGuard(
        createStreamRequest(['logout_token=x'], {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }) as never,
        res as never,
        next,
      );
      expect(res.status).toHaveBeenCalledWith(404);
      expect(next).not.toHaveBeenCalled();

      runtimeConfig.sso.enabled = true;
      runtimeConfig.sso.backchannelLogoutEnabled = false;
      res = createResponse();
      next = createMockNext();
      await backchannelLogoutBodyGuard(
        createStreamRequest(['logout_token=x'], {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }) as never,
        res as never,
        next,
      );
      expect(res.status).toHaveBeenCalledWith(404);
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects missing or non-form content types', async () => {
      const missing = createResponse();
      await backchannelLogoutBodyGuard(
        createStreamRequest(['logout_token=x'], { headers: {} }) as never,
        missing as never,
        createMockNext(),
      );
      expect(missing.status).toHaveBeenCalledWith(400);

      const wrong = createResponse();
      await backchannelLogoutBodyGuard(
        createStreamRequest(['logout_token=x'], {
          headers: { 'content-type': 'application/json' },
        }) as never,
        wrong as never,
        createMockNext(),
      );
      expect(wrong.status).toHaveBeenCalledWith(400);
    });

    it('rejects invalid and oversized content-length headers', async () => {
      for (const contentLength of ['abc', '-1', 'NaN']) {
        const res = createResponse();
        await backchannelLogoutBodyGuard(
          createStreamRequest(['logout_token=x'], {
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              'content-length': contentLength,
            },
          }) as never,
          res as never,
          createMockNext(),
        );
        expect(res.status).toHaveBeenCalledWith(400);
      }

      const oversized = createResponse();
      await backchannelLogoutBodyGuard(
        createStreamRequest(['logout_token=x'], {
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'content-length': String(64 * 1024 + 1),
          },
        }) as never,
        oversized as never,
        createMockNext(),
      );
      expect(oversized.status).toHaveBeenCalledWith(413);
    });

    it('rejects streamed bodies that exceed the cap', async () => {
      const res = createResponse();
      const next = createMockNext();
      await backchannelLogoutBodyGuard(
        createStreamRequest(['a'.repeat(40_000), 'b'.repeat(30_000)], {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }) as never,
        res as never,
        next,
      );

      expect(res.status).toHaveBeenCalledWith(413);
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 400 when reading the request stream fails', async () => {
      const stream = new Readable({
        read() {
          this.destroy(new Error('stream failure'));
        },
      });
      const req = Object.assign(stream, createMockRequest(), {
        method: 'POST',
        originalUrl: EXPECTED_PATH,
        path: EXPECTED_PATH,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      const res = createResponse();
      const next = createMockNext();

      await backchannelLogoutBodyGuard(req as never, res as never, next);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
    });

    it('accepts string chunks and parses exactly one logout token', async () => {
      const req = createStreamRequest(['logout_token=token-1'], {
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
      });
      const res = createResponse();
      const next = createMockNext();

      await backchannelLogoutBodyGuard(req as never, res as never, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(req.body).toEqual({ logout_token: 'token-1' });
      expect((req as unknown as { _body?: boolean })._body).toBe(true);
    });

    it('rejects missing, duplicated, empty, and oversized logout tokens', async () => {
      for (const body of ['', 'logout_token=', 'logout_token=a&logout_token=b']) {
        const res = createResponse();
        await backchannelLogoutBodyGuard(
          createStreamRequest([body], {
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
          }) as never,
          res as never,
          createMockNext(),
        );
        expect(res.status).toHaveBeenCalledWith(400);
      }

      const oversized = createResponse();
      await backchannelLogoutBodyGuard(
        createStreamRequest([`logout_token=${'a'.repeat(16 * 1024 + 1)}`], {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }) as never,
        oversized as never,
        createMockNext(),
      );
      expect(oversized.status).toHaveBeenCalledWith(413);
    });
  });
});
