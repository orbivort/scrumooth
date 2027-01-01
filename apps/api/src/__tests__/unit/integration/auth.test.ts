import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IntegrationScope } from '../../../generated/prisma/client.js';
import {
  authenticateIntegration,
  rejectIntegrationCookies,
  requireAnyScope,
  requireScope,
  requireTeamFixed,
} from '../../../integration/auth.js';
import { createIntegrationToken } from '../../../integration/crypto.js';
import { IntegrationError } from '../../../integration/errors.js';

const mocks = vi.hoisted(() => ({ credentialFindUnique: vi.fn(), credentialUpdate: vi.fn() }));

vi.mock('../../../utils/prisma.js', () => ({
  default: {
    integrationCredential: {
      findUnique: mocks.credentialFindUnique,
      update: mocks.credentialUpdate,
    },
  },
}));

const TEAM_ID = '018f0000-0000-7000-8000-000000000001';
const CREDENTIAL_ID = '018f0000-0000-7000-8000-000000000002';

const request = (headers: Record<string, string> = {}, body?: unknown) =>
  ({ headers, body, query: {} }) as unknown as Request;

const callMiddleware = async (
  fn: (req: Request, res: Response, next: NextFunction) => void | Promise<void>,
  req: Request,
): Promise<unknown> => {
  let result: unknown = 'next-called';
  await fn(
    req,
    {} as Response,
    ((error?: unknown) => {
      result = error ?? 'next-called';
    }) as NextFunction,
  );
  return result;
};

describe('integration auth middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.credentialUpdate.mockResolvedValue({});
  });

  it('rejects cookies and requires fixed team identity', async () => {
    const cookieError = await callMiddleware(rejectIntegrationCookies, request({ cookie: 'a=b' }));
    expect(cookieError).toBeInstanceOf(IntegrationError);
    expect((cookieError as IntegrationError).code).toBe('INVALID_AUTH_CONTEXT');
    expect(await callMiddleware(rejectIntegrationCookies, request())).toBe('next-called');

    const queryError = await callMiddleware(requireTeamFixed, {
      ...request({}, {}),
      query: { teamId: TEAM_ID },
    } as Request);
    expect((queryError as IntegrationError).code).toBe('TEAM_FIXED_BY_CREDENTIAL');
    const bodyError = await callMiddleware(requireTeamFixed, request({}, { teamId: TEAM_ID }));
    expect((bodyError as IntegrationError).code).toBe('TEAM_FIXED_BY_CREDENTIAL');
    expect(await callMiddleware(requireTeamFixed, request({}, { title: 'ok' }))).toBe(
      'next-called',
    );
  });

  it('rejects missing, malformed or JWT bearer tokens', async () => {
    for (const header of [
      undefined,
      'Basic abc',
      'Bearer',
      'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
      'Bearer bad',
    ]) {
      const error = await callMiddleware(
        authenticateIntegration,
        request(header ? { authorization: header } : {}),
      );
      expect(error).toBeInstanceOf(IntegrationError);
      expect((error as IntegrationError).statusCode).toBe(401);
    }
    expect(mocks.credentialFindUnique).not.toHaveBeenCalled();
  });

  it('authenticates a valid credential and throttles lastUsedAt updates', async () => {
    const token = createIntegrationToken();
    const credential = {
      id: CREDENTIAL_ID,
      teamId: TEAM_ID,
      name: 'n8n',
      keyId: token.keyId,
      secretHash: token.secretHash,
      scopes: [IntegrationScope.backlog_read],
      expiresAt: new Date('2028-01-01T00:00:00.000Z'),
      revokedAt: null,
      disabledAt: null,
      lastUsedAt: new Date(),
    };
    mocks.credentialFindUnique.mockResolvedValue(credential);
    const req = request({ authorization: `Bearer ${token.token}` });
    expect(await callMiddleware(authenticateIntegration, req)).toBe('next-called');
    expect(req.integrationPrincipal).toEqual({
      credentialId: CREDENTIAL_ID,
      teamId: TEAM_ID,
      name: 'n8n',
      keyId: token.keyId,
      scopes: ['backlog:read'],
    });
    expect(mocks.credentialUpdate).not.toHaveBeenCalled();

    mocks.credentialFindUnique.mockResolvedValueOnce({ ...credential, lastUsedAt: null });
    expect(
      await callMiddleware(
        authenticateIntegration,
        request({ authorization: `Bearer ${token.token}` }),
      ),
    ).toBe('next-called');
    expect(mocks.credentialUpdate).toHaveBeenCalledTimes(1);

    mocks.credentialUpdate.mockRejectedValueOnce(new Error('offline'));
    mocks.credentialFindUnique.mockResolvedValueOnce({ ...credential, lastUsedAt: null });
    expect(
      await callMiddleware(
        authenticateIntegration,
        request({ authorization: `Bearer ${token.token}` }),
      ),
    ).toBe('next-called');
  });

  it('rejects unknown credentials, bad secrets, disabled teams and revoked/expired credentials', async () => {
    const token = createIntegrationToken();
    const base = {
      id: CREDENTIAL_ID,
      teamId: TEAM_ID,
      name: 'n8n',
      keyId: token.keyId,
      secretHash: token.secretHash,
      scopes: [IntegrationScope.backlog_read],
      expiresAt: new Date('2028-01-01T00:00:00.000Z'),
      revokedAt: null,
      disabledAt: null,
      lastUsedAt: new Date(),
    };
    const authHeader = { authorization: `Bearer ${token.token}` };

    mocks.credentialFindUnique.mockResolvedValueOnce(null);
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('INVALID_CREDENTIAL');

    mocks.credentialFindUnique.mockResolvedValueOnce({ ...base, secretHash: '0'.repeat(64) });
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('INVALID_CREDENTIAL');

    mocks.credentialFindUnique.mockResolvedValueOnce({ ...base, disabledAt: new Date() });
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('TEAM_UNAVAILABLE');

    mocks.credentialFindUnique.mockResolvedValueOnce({ ...base, teamId: null });
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('TEAM_UNAVAILABLE');

    mocks.credentialFindUnique.mockResolvedValueOnce({ ...base, revokedAt: new Date() });
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('INVALID_CREDENTIAL');

    mocks.credentialFindUnique.mockResolvedValueOnce({
      ...base,
      expiresAt: new Date('2020-01-01'),
    });
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('INVALID_CREDENTIAL');

    mocks.credentialFindUnique.mockResolvedValueOnce({
      ...base,
      scopes: [IntegrationScope.backlog_priority_write, IntegrationScope.tasks_write],
    });
    expect(
      ((await callMiddleware(authenticateIntegration, request(authHeader))) as IntegrationError)
        .code,
    ).toBe('CREDENTIAL_SCOPE_CONFLICT');
  });

  it('enforces required and any-of scope checks', async () => {
    const withPrincipal = (scopes: string[]) =>
      ({ integrationPrincipal: { scopes } }) as unknown as Request;

    expect(
      ((await callMiddleware(requireScope('backlog:read'), request())) as IntegrationError).code,
    ).toBe('INVALID_CREDENTIAL');
    expect(
      ((await callMiddleware(requireScope('backlog:read'), withPrincipal([]))) as IntegrationError)
        .code,
    ).toBe('SCOPE_REQUIRED');
    expect(
      await callMiddleware(requireScope('backlog:read'), withPrincipal(['backlog:read'])),
    ).toBe('next-called');

    expect(
      (
        (await callMiddleware(
          requireAnyScope('backlog:read', 'sprints:read'),
          request(),
        )) as IntegrationError
      ).code,
    ).toBe('INVALID_CREDENTIAL');
    expect(
      (
        (await callMiddleware(
          requireAnyScope('backlog:read', 'sprints:read'),
          withPrincipal(['goals:read']),
        )) as IntegrationError
      ).message,
    ).toContain('one of');
    expect(
      await callMiddleware(
        requireAnyScope('backlog:read', 'sprints:read'),
        withPrincipal(['sprints:read']),
      ),
    ).toBe('next-called');
  });
});
