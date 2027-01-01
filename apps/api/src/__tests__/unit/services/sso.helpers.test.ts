import { describe, expect, it } from 'vitest';

import config, { validateSsoConfig, type SsoValidationInput } from '../../../config/index.js';
import { parseTeamRoleMappings } from '../../../services/sso/sso.service.js';
import { validateIpAddress } from '../../../services/sso/oidcClient.js';
import {
  buildSsoErrorRedirectUrl,
  buildSsoRedirectUrl,
  normalizeSsoRedirect,
  validateRedirectPath,
} from '../../../services/sso/ssoRedirect.js';
import {
  getClearSsoStateCookieOptions,
  getSsoStateCookieName,
  getSsoStateCookieOptions,
} from '../../../services/sso/ssoState.js';
import { decodeSsoStateKey, deriveSsoStateKey, resolveSsoStateKey } from '../../../utils/ssoKey.js';

const validSsoInput = (): SsoValidationInput => ({
  nodeEnv: 'production',
  appPublicUrl: 'https://scrumooth.example.com',
  appBasePath: '/scrumooth/',
  sso: {
    enabled: true,
    providerId: 'keycloak',
    displayName: 'Company SSO',
    issuerUrl: 'https://idp.example.com/realms/main',
    clientId: 'scrumooth',
    clientSecret: '0123456789abcdef0123456789abcdef',
    redirectUri: 'https://scrumooth.example.com/api/v1/auth/sso/keycloak/callback',
    scopes: ['openid', 'profile', 'email'],
    allowedEmailDomains: ['example.com'],
    requireVerifiedEmail: true,
    linkExistingAccounts: true,
    allowInsecureHttp: false,
    allowPrivateNetwork: false,
    stateKey: '',
    stateTtlSeconds: 600,
    sessionTtlSeconds: 86400,
    httpTimeoutMs: 5000,
    jwksCacheSeconds: 3600,
    clockSkewSeconds: 60,
    groupsClaim: 'groups',
    teamRoleMappingEnabled: false,
    teamRoleMappingRaw: '{}',
    jitTermsMode: 'implicit',
    rateLimits: { startMax: 30, callbackMax: 60, backchannelMax: 120 },
  },
});

describe('validateSsoConfig', () => {
  it('accepts a valid production configuration', () => {
    expect(() => validateSsoConfig(validSsoInput())).not.toThrow();
  });

  it('skips validation when SSO is disabled', () => {
    const input = validSsoInput();
    input.sso.enabled = false;
    input.sso.issuerUrl = '';
    expect(() => validateSsoConfig(input)).not.toThrow();
  });

  it('rejects insecure HTTP and localhost in production', () => {
    const insecure = validSsoInput();
    insecure.sso.allowInsecureHttp = true;
    expect(() => validateSsoConfig(insecure)).toThrow(/SSO_ALLOW_INSECURE_HTTP/);

    const localhost = validSsoInput();
    localhost.appPublicUrl = 'https://localhost:5173';
    localhost.sso.redirectUri = 'https://localhost:5173/api/v1/auth/sso/keycloak/callback';
    expect(() => validateSsoConfig(localhost)).toThrow(/APP_PUBLIC_URL/);
  });

  it('rejects weak or placeholder client secrets', () => {
    for (const secret of ['short', 'changeme', 'client-secret', 'a'.repeat(31)]) {
      const input = validSsoInput();
      input.sso.clientSecret = secret;
      expect(() => validateSsoConfig(input)).toThrow(/SSO_CLIENT_SECRET/);
    }
  });

  it('requires the redirect URI to match the app origin and callback path', () => {
    const wrongOrigin = validSsoInput();
    wrongOrigin.sso.redirectUri = 'https://evil.example.com/api/v1/auth/sso/keycloak/callback';
    expect(() => validateSsoConfig(wrongOrigin)).toThrow(/SSO_REDIRECT_URI/);

    const wrongPath = validSsoInput();
    wrongPath.sso.redirectUri = 'https://scrumooth.example.com/api/v1/auth/sso/other/callback';
    expect(() => validateSsoConfig(wrongPath)).toThrow(/SSO_REDIRECT_URI/);
  });

  it('rejects openid-less and offline_access scopes', () => {
    const noOpenid = validSsoInput();
    noOpenid.sso.scopes = ['profile', 'email'];
    expect(() => validateSsoConfig(noOpenid)).toThrow(/openid/);

    const offline = validSsoInput();
    offline.sso.scopes = ['openid', 'offline_access'];
    expect(() => validateSsoConfig(offline)).toThrow(/offline_access/);
  });

  it('requires verified email before linking existing accounts', () => {
    const input = validSsoInput();
    input.sso.requireVerifiedEmail = false;
    expect(() => validateSsoConfig(input)).toThrow(/SSO_LINK_EXISTING_ACCOUNTS/);
  });

  it('rejects a weak state key and out-of-range timings', () => {
    const weakKey = validSsoInput();
    weakKey.sso.stateKey = 'abcd';
    expect(() => validateSsoConfig(weakKey)).toThrow(/SSO_STATE_KEY/);

    const ttl = validSsoInput();
    ttl.sso.stateTtlSeconds = 10;
    expect(() => validateSsoConfig(ttl)).toThrow(/SSO_STATE_TTL_SECONDS/);
  });

  it('rejects unsafe base paths and invalid provider slugs', () => {
    const badBase = validSsoInput();
    badBase.appBasePath = '/../';
    expect(() => validateSsoConfig(badBase)).toThrow(/APP_BASE_PATH/);

    const badProvider = validSsoInput();
    badProvider.sso.providerId = 'Bad Provider';
    expect(() => validateSsoConfig(badProvider)).toThrow(/SSO_PROVIDER_ID/);
  });
});

describe('validateRedirectPath', () => {
  it('accepts internal SPA paths with optional query strings', () => {
    expect(validateRedirectPath('/dashboard')).toBe('/dashboard');
    expect(validateRedirectPath('/backlog?view=mine&sort=rank')).toBe(
      '/backlog?view=mine&sort=rank',
    );
    expect(validateRedirectPath('/sprint-planning/team-1')).toBe('/sprint-planning/team-1');
  });

  it('rejects open redirects, schemes, encoded paths, and login loops', () => {
    for (const value of [
      '//evil.example',
      'https://evil.example/dashboard',
      '/\\evil.example',
      '/%2f%2fevil.example',
      '/dashboard%2f..%2f',
      '/a/../b',
      '/api/v1/auth/me',
      '/login',
      '/register',
      '/forgot-password',
      '/reset-password/token',
      '/dashboard\u0000',
      '/dashboard\r\nLocation: https://evil.example',
      `/${'a'.repeat(513)}`,
    ]) {
      expect(validateRedirectPath(value)).toBeNull();
    }
  });

  it('falls back to /dashboard for invalid redirect values', () => {
    expect(normalizeSsoRedirect(undefined)).toBe('/dashboard');
    expect(normalizeSsoRedirect('//evil.example')).toBe('/dashboard');
  });
});

describe('SSO redirect URL builders', () => {
  it('emits a relative path when no public URL is configured', () => {
    expect(buildSsoRedirectUrl('/backlog?view=mine')).toBe('/backlog?view=mine');
    expect(buildSsoRedirectUrl('https://evil.example')).toBe('/dashboard');
    expect(buildSsoErrorRedirectUrl('SSO_STATE_INVALID')).toBe(
      '/login?sso_error=SSO_STATE_INVALID',
    );
    expect(buildSsoErrorRedirectUrl('not-a-code')).toBe('/login?sso_error=SSO_IDP_ERROR');
  });
});

describe('SSO state cookie options', () => {
  it('uses the __Host- cookie with Secure, HttpOnly, Lax, and Path=/', () => {
    expect(getSsoStateCookieName()).toBe('__Host-sso_state');
    expect(getSsoStateCookieOptions(600)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 600_000,
    });
    expect(getClearSsoStateCookieOptions()).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  });
});

describe('SSO state key handling', () => {
  it('decodes hex, base64url, and base64 keys of at least 32 bytes', () => {
    const raw = Buffer.alloc(32, 7);
    expect(decodeSsoStateKey(raw.toString('hex'))).toEqual(raw);
    expect(decodeSsoStateKey(raw.toString('base64url'))).toEqual(raw);
    expect(decodeSsoStateKey(raw.toString('base64'))).toEqual(raw);
    expect(decodeSsoStateKey('abcd')).toBeNull();
    expect(decodeSsoStateKey('')).toBeNull();
  });

  it('derives a domain-separated 32-byte key from the JWT secret', () => {
    const derived = deriveSsoStateKey('jwt-secret');
    expect(derived).toHaveLength(32);
    expect(deriveSsoStateKey('jwt-secret')).toEqual(derived);
    expect(deriveSsoStateKey('other-secret')).not.toEqual(derived);
    expect(resolveSsoStateKey('', 'jwt-secret')).toEqual(derived);
  });

  it('prefers a configured key over the derived key', () => {
    const configured = Buffer.alloc(32, 9);
    expect(resolveSsoStateKey(configured.toString('hex'), 'jwt-secret')).toEqual(configured);
  });
});

describe('parseTeamRoleMappings', () => {
  it('returns no mappings when disabled or malformed and filters invalid roles', () => {
    const mutableConfig = config as unknown as {
      sso: { teamRoleMappingEnabled: boolean; teamRoleMappingRaw: string };
    };
    const originalEnabled = mutableConfig.sso.teamRoleMappingEnabled;
    const originalRaw = mutableConfig.sso.teamRoleMappingRaw;
    const teamId = '11111111-1111-4111-8111-111111111111';
    try {
      mutableConfig.sso.teamRoleMappingEnabled = false;
      mutableConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId, role: 'DEVELOPERS' },
      ]);
      expect(parseTeamRoleMappings()).toEqual([]);

      mutableConfig.sso.teamRoleMappingEnabled = true;
      mutableConfig.sso.teamRoleMappingRaw = '{bad';
      expect(parseTeamRoleMappings()).toEqual([]);

      mutableConfig.sso.teamRoleMappingRaw = JSON.stringify({ groupId: 'scrum-team' });
      expect(parseTeamRoleMappings()).toEqual([]);

      mutableConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId, role: 'DEVELOPERS' },
        { groupId: 'admins', teamId, role: 'ADMIN' },
      ]);
      expect(parseTeamRoleMappings()).toEqual([
        { groupId: 'scrum-team', teamId, role: 'DEVELOPERS' },
      ]);
    } finally {
      mutableConfig.sso.teamRoleMappingEnabled = originalEnabled;
      mutableConfig.sso.teamRoleMappingRaw = originalRaw;
    }
  });
});

describe('validateIpAddress', () => {
  it('always blocks metadata, link-local, and multicast ranges', () => {
    for (const address of [
      '169.254.169.254',
      '100.100.100.200',
      'fe80::1',
      'fd00:ec2::254',
      '224.0.0.1',
    ]) {
      expect(() => validateIpAddress(address, true)).toThrow();
    }
  });

  it('blocks private and loopback ranges unless explicitly allowed', () => {
    for (const address of [
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      'fc00::1',
      '127.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(() => validateIpAddress(address, false)).toThrow();
      expect(() => validateIpAddress(address, true)).not.toThrow();
    }
  });

  it('normalizes IPv4-mapped IPv6 addresses and rejects invalid input', () => {
    expect(validateIpAddress('::ffff:8.8.8.8', false)).toEqual({
      address: '8.8.8.8',
      family: 4,
    });
    expect(validateIpAddress('8.8.8.8', false)).toEqual({ address: '8.8.8.8', family: 4 });
    expect(() => validateIpAddress('not-an-ip', true)).toThrow();
  });
});
