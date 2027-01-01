import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  backchannelLogout,
  callback,
  getProviders,
  start,
} from '../../../controllers/sso.controller.js';
import { SsoError } from '../../../services/sso/sso.errors.js';
import * as ssoService from '../../../services/sso/sso.service.js';
import { createMockNext, createMockRequest, createMockResponse } from '../../setup/testSetup.js';

vi.mock('../../../services/sso/sso.service.js', () => ({
  assertSsoProvider: vi.fn((providerId: string) => providerId),
  completeSsoCallback: vi.fn(),
  getSsoCallbackErrorRedirect: vi.fn(() => '/login?sso_error=SSO_IDP_ERROR'),
  getSsoProviderInfo: vi.fn(() => []),
  handleBackchannelLogout: vi.fn(),
  startSsoLogin: vi.fn(),
}));

vi.mock('../../../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

const createResponse = () => {
  const res = createMockResponse() as ReturnType<typeof createMockResponse> & {
    end: ReturnType<typeof vi.fn>;
  };
  res.end = vi.fn(() => res);
  return res;
};

const mockedService = vi.mocked(ssoService);

describe('SSO controller', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedService.getSsoProviderInfo.mockReturnValue([
      { id: 'keycloak', displayName: 'Keycloak', loginUrl: '/api/v1/auth/sso/keycloak/start' },
    ]);
    mockedService.assertSsoProvider.mockImplementation((providerId: string) => providerId);
  });

  describe('getProviders', () => {
    it('returns the configured providers', async () => {
      const res = createResponse();
      getProviders(createMockRequest(), res as never, createMockNext());
      await flush();

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: {
          providers: [
            {
              id: 'keycloak',
              displayName: 'Keycloak',
              loginUrl: '/api/v1/auth/sso/keycloak/start',
            },
          ],
        },
      });
    });
  });

  describe('start', () => {
    it('starts login for a string provider and string redirect', async () => {
      mockedService.startSsoLogin.mockResolvedValue({
        authorizationUrl: 'https://idp.example/authorize?state=abc',
        state: 'state-1',
      });
      const req = createMockRequest({
        params: { provider: 'keycloak' },
        query: { redirect: '/backlog' },
      });
      const res = createResponse();

      start(req as never, res as never, createMockNext());
      await flush();

      expect(mockedService.startSsoLogin).toHaveBeenCalledWith('keycloak', '/backlog');
      expect(res.cookie).toHaveBeenCalledWith(
        expect.any(String),
        'state-1',
        expect.objectContaining({ httpOnly: true, path: '/' }),
      );
      expect(res.redirect).toHaveBeenCalledWith(302, 'https://idp.example/authorize?state=abc');
    });

    it('coerces non-string provider and empty redirect values', async () => {
      mockedService.startSsoLogin.mockResolvedValue({
        authorizationUrl: 'https://idp.example/authorize',
        state: 'state-2',
      });
      const req = createMockRequest({
        params: { provider: 123 },
        query: { redirect: '' },
      });
      const res = createResponse();

      start(req as never, res as never, createMockNext());
      await flush();

      expect(mockedService.startSsoLogin).toHaveBeenCalledWith('', undefined);
      expect(res.redirect).toHaveBeenCalledWith(302, 'https://idp.example/authorize');
    });

    it('forwards errors to next', async () => {
      const error = new SsoError('SSO_PROVIDER_UNKNOWN', 404);
      mockedService.startSsoLogin.mockRejectedValue(error);
      const next = createMockNext();
      const res = createResponse();

      start(createMockRequest({ params: { provider: 'keycloak' } }) as never, res as never, next);
      await flush();

      expect(next).toHaveBeenCalledWith(error);
    });
  });

  describe('callback', () => {
    it('sets tokens and redirects on success', async () => {
      mockedService.completeSsoCallback.mockResolvedValue({
        redirectPath: '/backlog',
        userId: 'user-1',
        tokens: { accessToken: 'access-1', refreshToken: 'refresh-1' },
      });
      const req = createMockRequest({
        params: { provider: 'keycloak' },
        query: { code: 'code-1', state: 'state-1', iss: 'https://issuer', error: undefined },
        headers: {
          cookie: 'sso_state=state-1; __Host-sso_state=state-1',
          'user-agent': 'vitest',
        },
      });
      const res = createResponse();

      callback(req as never, res as never, createMockNext());
      await flush();

      expect(mockedService.completeSsoCallback).toHaveBeenCalledWith({
        providerId: 'keycloak',
        code: 'code-1',
        state: 'state-1',
        iss: 'https://issuer',
        error: undefined,
        cookieState: 'state-1',
        sessionInfo: { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      });
      expect(res.clearCookie).toHaveBeenCalled();
      expect(res.cookie).toHaveBeenCalledWith('accessToken', 'access-1', expect.any(Object));
      expect(res.cookie).toHaveBeenCalledWith('refreshToken', 'refresh-1', expect.any(Object));
      expect(res.redirect).toHaveBeenCalledWith(302, '/backlog');
    });

    it('ignores non-string and empty query values and provider param', async () => {
      mockedService.completeSsoCallback.mockResolvedValue({
        redirectPath: '/dashboard',
        userId: 'user-1',
        tokens: { accessToken: 'a', refreshToken: 'r' },
      });
      const req = createMockRequest({
        params: { provider: 42 },
        query: { code: 7, state: '', iss: null, error: 'denied' },
      });
      const res = createResponse();

      callback(req as never, res as never, createMockNext());
      await flush();

      expect(mockedService.completeSsoCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: '',
          code: undefined,
          state: undefined,
          iss: undefined,
          error: 'denied',
        }),
      );
    });

    it('rethrows unknown provider errors', async () => {
      const error = new SsoError('SSO_PROVIDER_UNKNOWN', 404);
      mockedService.completeSsoCallback.mockRejectedValue(error);
      const next = createMockNext();
      const res = createResponse();

      callback(createMockRequest({ params: { provider: 'nope' } }) as never, res as never, next);
      await flush();

      expect(next).toHaveBeenCalledWith(error);
      expect(res.clearCookie).toHaveBeenCalled();
      expect(res.redirect).not.toHaveBeenCalled();
    });

    it('redirects with the error code for other SSO errors', async () => {
      const error = new SsoError('SSO_STATE_INVALID', 400);
      mockedService.completeSsoCallback.mockRejectedValue(error);
      mockedService.getSsoCallbackErrorRedirect.mockReturnValue(
        '/login?sso_error=SSO_STATE_INVALID',
      );
      const next = createMockNext();
      const res = createResponse();

      callback(
        createMockRequest({ params: { provider: 'keycloak' } }) as never,
        res as never,
        next,
      );
      await flush();

      expect(next).not.toHaveBeenCalled();
      expect(mockedService.getSsoCallbackErrorRedirect).toHaveBeenCalledWith(error);
      expect(res.redirect).toHaveBeenCalledWith(302, '/login?sso_error=SSO_STATE_INVALID');
    });

    it('redirects with a generic code for non-SSO errors', async () => {
      const error = new Error('unexpected');
      mockedService.completeSsoCallback.mockRejectedValue(error);
      mockedService.getSsoCallbackErrorRedirect.mockReturnValue('/login?sso_error=SSO_IDP_ERROR');
      const next = createMockNext();
      const res = createResponse();

      callback(
        createMockRequest({ params: { provider: 'keycloak' } }) as never,
        res as never,
        next,
      );
      await flush();

      expect(next).not.toHaveBeenCalled();
      expect(mockedService.getSsoCallbackErrorRedirect).toHaveBeenCalledWith(error);
      expect(res.redirect).toHaveBeenCalledWith(302, '/login?sso_error=SSO_IDP_ERROR');
    });
  });

  describe('backchannelLogout', () => {
    it('returns 400 when the body or token is missing or invalid', async () => {
      for (const req of [
        createMockRequest({ params: { provider: 'keycloak' }, body: undefined }),
        createMockRequest({ params: { provider: 'keycloak' }, body: null }),
        createMockRequest({ params: { provider: 'keycloak' }, body: { logout_token: 123 } }),
        createMockRequest({ params: { provider: 'keycloak' }, body: {} }),
      ]) {
        const res = createResponse();
        backchannelLogout(req as never, res as never, createMockNext());
        await flush();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.end).toHaveBeenCalled();
      }
      expect(mockedService.handleBackchannelLogout).not.toHaveBeenCalled();
    });

    it('accepts a valid logout token and coerces provider param', async () => {
      mockedService.handleBackchannelLogout.mockResolvedValue(undefined);
      const req = createMockRequest({
        params: { provider: 99 },
        body: { logout_token: 'token-1' },
      });
      const res = createResponse();

      backchannelLogout(req as never, res as never, createMockNext());
      await flush();

      expect(mockedService.assertSsoProvider).toHaveBeenCalledWith('');
      expect(mockedService.handleBackchannelLogout).toHaveBeenCalledWith({
        providerId: '',
        logoutToken: 'token-1',
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.end).toHaveBeenCalled();
    });

    it('maps 404 SsoErrors to 404 and other SsoErrors to 400', async () => {
      mockedService.handleBackchannelLogout.mockRejectedValueOnce(
        new SsoError('SSO_PROVIDER_UNKNOWN', 404),
      );
      const notFound = createResponse();
      backchannelLogout(
        createMockRequest({
          params: { provider: 'keycloak' },
          body: { logout_token: 'token-1' },
        }) as never,
        notFound as never,
        createMockNext(),
      );
      await flush();
      expect(notFound.status).toHaveBeenCalledWith(404);

      mockedService.handleBackchannelLogout.mockRejectedValueOnce(
        new SsoError('SSO_LOGOUT_TOKEN_INVALID', 400),
      );
      const badRequest = createResponse();
      backchannelLogout(
        createMockRequest({
          params: { provider: 'keycloak' },
          body: { logout_token: 'token-1' },
        }) as never,
        badRequest as never,
        createMockNext(),
      );
      await flush();
      expect(badRequest.status).toHaveBeenCalledWith(400);
    });

    it('returns 400 for unexpected errors', async () => {
      mockedService.handleBackchannelLogout.mockRejectedValue(new Error('boom'));
      const res = createResponse();

      backchannelLogout(
        createMockRequest({
          params: { provider: 'keycloak' },
          body: { logout_token: 'token-1' },
        }) as never,
        res as never,
        createMockNext(),
      );
      await flush();

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.end).toHaveBeenCalled();
    });
  });
});
