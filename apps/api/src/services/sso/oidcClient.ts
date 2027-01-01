import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

import {
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
  type JWK,
  type JWTPayload,
  type JWTHeaderParameters,
} from 'jose';
import { Agent, fetch as undiciFetch } from 'undici';

import config from '../../config/index.js';
import { logger } from '../../utils/logger.js';

import { SsoError, createSsoError } from './sso.errors.js';

type SigningKey = Awaited<ReturnType<typeof importJWK>>;

const ALLOWED_ALGORITHMS = ['RS256', 'ES256', 'PS256'] as const;
const ALLOWED_ALGORITHM_SET = new Set<string>(ALLOWED_ALGORITHMS);
const DISCOVERY_FAILURE_BACKOFF_MS = 30_000;
const JWKS_REFRESH_COOLDOWN_MS = 30_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

const ALWAYS_BLOCKED = new net.BlockList();
ALWAYS_BLOCKED.addSubnet('0.0.0.0', 8, 'ipv4');
ALWAYS_BLOCKED.addSubnet('169.254.0.0', 16, 'ipv4');
ALWAYS_BLOCKED.addSubnet('224.0.0.0', 4, 'ipv4');
ALWAYS_BLOCKED.addAddress('255.255.255.255', 'ipv4');
ALWAYS_BLOCKED.addAddress('100.100.100.200', 'ipv4');
ALWAYS_BLOCKED.addSubnet('fe80::', 10, 'ipv6');
ALWAYS_BLOCKED.addSubnet('ff00::', 8, 'ipv6');
ALWAYS_BLOCKED.addAddress('::', 'ipv6');
ALWAYS_BLOCKED.addAddress('fd00:ec2::254', 'ipv6');

const PRIVATE_BLOCKED = new net.BlockList();
PRIVATE_BLOCKED.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_BLOCKED.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_BLOCKED.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_BLOCKED.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_BLOCKED.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE_BLOCKED.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_BLOCKED.addAddress('::1', 'ipv6');

interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
  response_types_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface ValidatedIdTokenClaims {
  sub: string;
  sid?: string;
  email: string;
  emailVerified: boolean;
  givenName?: string;
  familyName?: string;
  preferredUsername?: string;
  locale?: string;
  groups: string[];
}

export interface ValidatedLogoutToken {
  sid?: string;
  sub?: string;
  jti: string;
}

let discoveryCache: { issuer: string; metadata: OidcDiscovery; expiresAt: number } | null = null;
let discoveryInFlight: Promise<OidcDiscovery> | null = null;
let discoveryFailureAt = 0;

let jwksCache: { issuer: string; keys: JWK[]; expiresAt: number; lastRefreshAt: number } | null =
  null;
let jwksInFlight: Promise<JWK[]> | null = null;

export const resetOidcCachesForTests = (): void => {
  discoveryCache = null;
  discoveryInFlight = null;
  discoveryFailureAt = 0;
  jwksCache = null;
  jwksInFlight = null;
};

const allowHttp = (): boolean => config.nodeEnv !== 'production' && config.sso.allowInsecureHttp;

const normalizeHostname = (hostname: string): string =>
  hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

const normalizeIp = (address: string): { address: string; family: 4 | 6 } | null => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) {
    return { address: mapped[1], family: 4 };
  }
  const version = net.isIP(address);
  if (version === 4) return { address, family: 4 };
  if (version === 6) return { address, family: 6 };
  return null;
};

export const validateIpAddress = (
  address: string,
  allowPrivateNetwork: boolean,
): { address: string; family: 4 | 6 } => {
  const normalized = normalizeIp(address);
  if (!normalized) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  const type = normalized.family === 4 ? 'ipv4' : 'ipv6';
  if (ALWAYS_BLOCKED.check(normalized.address, type)) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  if (!allowPrivateNetwork && PRIVATE_BLOCKED.check(normalized.address, type)) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  return normalized;
};

const resolvePinnedAddress = async (
  hostname: string,
): Promise<{ address: string; family: 4 | 6 }> => {
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  if (addresses.length === 0) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  for (const entry of addresses) {
    validateIpAddress(entry.address, config.sso.allowPrivateNetwork);
  }

  const first = addresses[0];
  if (!first) throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  const normalized = normalizeIp(first.address);
  if (!normalized) throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  return normalized;
};

const createPinnedDispatcher = (
  hostname: string,
  pinned: { address: string; family: 4 | 6 },
): Agent => {
  const lookup = ((
    _hostname: string,
    options: { all?: boolean },
    callback: (...args: unknown[]) => void,
  ) => {
    if (options.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
    } else {
      callback(null, pinned.address, pinned.family);
    }
  }) as unknown as NonNullable<ConstructorParameters<typeof Agent>[0]>['connect'] extends infer C
    ? C extends { lookup?: infer L }
      ? L
      : never
    : never;

  const connectOptions: Record<string, unknown> = { lookup };
  if (net.isIP(hostname) === 0) {
    connectOptions.servername = hostname;
  }

  return new Agent({ connect: connectOptions });
};

const readCappedJson = async (
  response: Awaited<ReturnType<typeof undiciFetch>>,
  errorCode: 'SSO_IDP_UNAVAILABLE' | 'SSO_EXCHANGE_FAILED',
): Promise<unknown> => {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    throw createSsoError(errorCode, errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw createSsoError(errorCode, errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw createSsoError(errorCode, errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502);
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof SsoError) throw error;
    throw createSsoError(errorCode, errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw createSsoError(errorCode, errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502);
  }
};

const fetchJson = async (
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    errorCode: 'SSO_IDP_UNAVAILABLE' | 'SSO_EXCHANGE_FAILED';
  },
): Promise<unknown> => {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw createSsoError(
      options.errorCode,
      options.errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502,
    );
  }

  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && allowHttp())) {
    throw createSsoError(
      options.errorCode,
      options.errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502,
    );
  }
  if (target.username || target.password) {
    throw createSsoError(
      options.errorCode,
      options.errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502,
    );
  }

  const hostname = normalizeHostname(target.hostname);
  const pinned = await resolvePinnedAddress(hostname);
  const dispatcher = createPinnedDispatcher(hostname, pinned);

  try {
    const response = await undiciFetch(target.toString(), {
      method: options.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(options.headers ?? {}),
      },
      body: options.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(config.sso.httpTimeoutMs),
      dispatcher,
    } as Parameters<typeof undiciFetch>[1]);

    if (response.status >= 300 && response.status < 400) {
      throw createSsoError(
        options.errorCode,
        options.errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502,
      );
    }
    if (!response.ok) {
      throw createSsoError(
        options.errorCode,
        options.errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502,
      );
    }

    return await readCappedJson(response, options.errorCode);
  } catch (error) {
    if (error instanceof SsoError) throw error;
    throw createSsoError(
      options.errorCode,
      options.errorCode === 'SSO_IDP_UNAVAILABLE' ? 503 : 502,
    );
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
};

const validateEndpointUrl = (endpoint: string, name: string): string => {
  let url: URL;
  let issuer: URL;
  try {
    url = new URL(endpoint);
    issuer = new URL(config.sso.issuerUrl);
  } catch {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowHttp())) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  if (url.origin !== issuer.origin) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  if (!url.pathname || url.pathname === '/') {
    logger.warn('SSO discovery returned an empty endpoint path', { endpoint: name });
  }
  return url.toString();
};

const parseDiscovery = (value: unknown): OidcDiscovery => {
  if (!value || typeof value !== 'object') {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  const raw = value as Record<string, unknown>;
  const issuer = raw['issuer'];
  const authorizationEndpoint = raw['authorization_endpoint'];
  const tokenEndpoint = raw['token_endpoint'];
  const jwksUri = raw['jwks_uri'];

  if (
    typeof issuer !== 'string' ||
    issuer !== config.sso.issuerUrl ||
    typeof authorizationEndpoint !== 'string' ||
    typeof tokenEndpoint !== 'string' ||
    typeof jwksUri !== 'string'
  ) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  const responseTypes = raw['response_types_supported'];
  if (!Array.isArray(responseTypes) || !responseTypes.includes('code')) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  const pkceMethods = raw['code_challenge_methods_supported'];
  if (!Array.isArray(pkceMethods) || !pkceMethods.includes('S256')) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  const authMethods = raw['token_endpoint_auth_methods_supported'];
  if (
    Array.isArray(authMethods) &&
    !authMethods.includes('client_secret_basic') &&
    !authMethods.includes('client_secret_post')
  ) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  const endSession = raw['end_session_endpoint'];
  const discovery: OidcDiscovery = {
    issuer,
    authorization_endpoint: validateEndpointUrl(authorizationEndpoint, 'authorization_endpoint'),
    token_endpoint: validateEndpointUrl(tokenEndpoint, 'token_endpoint'),
    jwks_uri: validateEndpointUrl(jwksUri, 'jwks_uri'),
    ...(typeof endSession === 'string'
      ? { end_session_endpoint: validateEndpointUrl(endSession, 'end_session_endpoint') }
      : {}),
    ...(Array.isArray(authMethods)
      ? {
          token_endpoint_auth_methods_supported: authMethods.filter(
            (m): m is string => typeof m === 'string',
          ),
        }
      : {}),
    response_types_supported: responseTypes.filter((m): m is string => typeof m === 'string'),
    code_challenge_methods_supported: pkceMethods.filter((m): m is string => typeof m === 'string'),
  };

  return discovery;
};

export const getOidcDiscovery = async (): Promise<OidcDiscovery> => {
  const now = Date.now();
  if (discoveryCache?.issuer === config.sso.issuerUrl && discoveryCache.expiresAt > now) {
    return discoveryCache.metadata;
  }
  if (discoveryFailureAt && now - discoveryFailureAt < DISCOVERY_FAILURE_BACKOFF_MS) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  if (discoveryInFlight) return discoveryInFlight;

  discoveryInFlight = (async () => {
    try {
      const url = `${config.sso.issuerUrl}/.well-known/openid-configuration`;
      const raw = await fetchJson(url, { errorCode: 'SSO_IDP_UNAVAILABLE' });
      const metadata = parseDiscovery(raw);
      discoveryCache = {
        issuer: config.sso.issuerUrl,
        metadata,
        expiresAt: Date.now() + config.sso.jwksCacheSeconds * 1000,
      };
      discoveryFailureAt = 0;
      return metadata;
    } catch (error) {
      discoveryFailureAt = Date.now();
      throw error;
    } finally {
      discoveryInFlight = null;
    }
  })();

  return discoveryInFlight;
};

const parseJwks = (value: unknown): JWK[] => {
  if (!value || typeof value !== 'object') {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  const keys = (value as Record<string, unknown>)['keys'];
  if (!Array.isArray(keys)) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  return keys.filter((key): key is JWK => {
    if (!key || typeof key !== 'object') return false;
    const candidate = key as Record<string, unknown>;
    return typeof candidate['kty'] === 'string';
  });
};

export const getJwks = async (forceRefresh = false): Promise<JWK[]> => {
  const now = Date.now();
  if (jwksCache?.issuer === config.sso.issuerUrl && jwksCache.expiresAt > now && !forceRefresh) {
    return jwksCache.keys;
  }
  if (forceRefresh && jwksCache && now - jwksCache.lastRefreshAt < JWKS_REFRESH_COOLDOWN_MS) {
    return jwksCache.keys;
  }
  if (jwksInFlight) return jwksInFlight;

  jwksInFlight = (async () => {
    try {
      const discovery = await getOidcDiscovery();
      const raw = await fetchJson(discovery.jwks_uri, { errorCode: 'SSO_IDP_UNAVAILABLE' });
      const keys = parseJwks(raw);
      jwksCache = {
        issuer: config.sso.issuerUrl,
        keys,
        expiresAt: Date.now() + config.sso.jwksCacheSeconds * 1000,
        lastRefreshAt: Date.now(),
      };
      return keys;
    } finally {
      jwksInFlight = null;
    }
  })();

  return jwksInFlight;
};

const assertAllowedHeader = (header: JWTHeaderParameters): void => {
  if (!ALLOWED_ALGORITHM_SET.has(header.alg)) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
  if ('jwk' in header || 'jku' in header || 'x5u' in header || 'x5c' in header) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
  if ('crit' in header) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
};

const keyMatchesAlgorithm = (jwk: JWK, alg: string): boolean => {
  const kty = jwk.kty;
  if ((alg === 'RS256' || alg === 'PS256') && kty !== 'RSA') return false;
  if (alg === 'ES256' && kty !== 'EC') return false;
  if (jwk.use !== undefined && jwk.use !== 'sig') return false;
  if (jwk.key_ops !== undefined && !jwk.key_ops.includes('verify')) return false;
  if (jwk.alg !== undefined && jwk.alg !== alg) return false;
  return true;
};

const resolveSigningKey = async (header: JWTHeaderParameters): Promise<SigningKey> => {
  assertAllowedHeader(header);

  const findKey = (keys: JWK[]): JWK | undefined => {
    const candidates = keys.filter((key) => keyMatchesAlgorithm(key, header.alg));
    if (header.kid) {
      return candidates.find((key) => key.kid === header.kid);
    }
    return candidates.length === 1 ? candidates[0] : undefined;
  };

  let keys = await getJwks(false);
  let key = findKey(keys);
  if (!key) {
    keys = await getJwks(true);
    key = findKey(keys);
  }
  if (!key) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }

  try {
    return await importJWK(key, header.alg);
  } catch {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
};

// eslint-disable-next-line no-control-regex -- reject control characters in OIDC claim values
const isPrintable = (value: string): boolean => !/[\u0000-\u001f\u007f]/.test(value);

const timingSafeStringEqual = (left: string, right: string): boolean => {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return (
    leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
};

const readClaimPath = (payload: JWTPayload, path: string): unknown => {
  return path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .reduce<unknown>((current, segment) => {
      if (current && typeof current === 'object' && segment in current) {
        return (current as Record<string, unknown>)[segment];
      }
      return undefined;
    }, payload);
};

const stringClaim = (payload: JWTPayload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
};

export const validateIdToken = async (
  idToken: string,
  expectedNonce: string,
): Promise<ValidatedIdTokenClaims> => {
  let header: JWTHeaderParameters;
  try {
    header = decodeProtectedHeader(idToken) as JWTHeaderParameters;
  } catch {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
  assertAllowedHeader(header);

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(idToken, resolveSigningKey, {
      algorithms: [...ALLOWED_ALGORITHMS],
      issuer: config.sso.issuerUrl,
      audience: config.sso.clientId,
      clockTolerance: config.sso.clockSkewSeconds,
    });
    payload = verified.payload;
  } catch (error) {
    if (error instanceof SsoError) throw error;
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number') {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
  if (payload.iat > nowSeconds + config.sso.clockSkewSeconds) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }

  if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.sso.clientId) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
  if (payload.azp !== undefined && payload.azp !== config.sso.clientId) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }

  if (typeof payload.nonce !== 'string' || !timingSafeStringEqual(payload.nonce, expectedNonce)) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }

  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 255) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }
  if (!isPrintable(payload.sub)) {
    throw createSsoError('SSO_TOKEN_INVALID', 401);
  }

  let sid: string | undefined;
  if (payload.sid !== undefined) {
    if (
      typeof payload.sid !== 'string' ||
      payload.sid.length === 0 ||
      payload.sid.length > 255 ||
      !isPrintable(payload.sid)
    ) {
      throw createSsoError('SSO_TOKEN_INVALID', 401);
    }
    sid = payload.sid;
  }

  if (typeof payload.email !== 'string' || payload.email.trim().length === 0) {
    throw createSsoError('SSO_MISSING_EMAIL', 400);
  }
  const email = payload.email.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[\x21-\x7e]+$/.test(email) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw createSsoError('SSO_MISSING_EMAIL', 400);
  }

  const emailVerified = payload.email_verified === true;
  if (config.sso.requireVerifiedEmail && !emailVerified) {
    throw createSsoError('SSO_EMAIL_UNVERIFIED', 403);
  }

  const groupsRaw = readClaimPath(payload, config.sso.groupsClaim);
  const groups = Array.isArray(groupsRaw)
    ? groupsRaw.filter((entry): entry is string => typeof entry === 'string')
    : [];

  return {
    sub: payload.sub,
    ...(sid ? { sid } : {}),
    email,
    emailVerified,
    givenName: stringClaim(payload, 'given_name'),
    familyName: stringClaim(payload, 'family_name'),
    preferredUsername: stringClaim(payload, 'preferred_username'),
    locale: stringClaim(payload, 'locale'),
    groups,
  };
};

export const exchangeAuthorizationCode = async (params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<string> => {
  const discovery = await getOidcDiscovery();
  const authMethods = discovery.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
  const authMethod = authMethods.includes('client_secret_basic')
    ? 'basic'
    : authMethods.includes('client_secret_post')
      ? 'post'
      : null;
  if (!authMethod) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };

  if (authMethod === 'basic') {
    const credentials = `${encodeURIComponent(config.sso.clientId)}:${encodeURIComponent(
      config.sso.clientSecret,
    )}`;
    headers['Authorization'] = `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`;
  } else {
    body.set('client_id', config.sso.clientId);
    body.set('client_secret', config.sso.clientSecret);
  }

  const raw = await fetchJson(discovery.token_endpoint, {
    method: 'POST',
    headers,
    body: body.toString(),
    errorCode: 'SSO_EXCHANGE_FAILED',
  });

  if (!raw || typeof raw !== 'object') {
    throw createSsoError('SSO_EXCHANGE_FAILED', 502);
  }
  const response = raw as Record<string, unknown>;
  if (
    typeof response['token_type'] !== 'string' ||
    response['token_type'].toLowerCase() !== 'bearer' ||
    typeof response['id_token'] !== 'string' ||
    response['id_token'].length === 0
  ) {
    throw createSsoError('SSO_EXCHANGE_FAILED', 502);
  }
  if (response['expires_in'] !== undefined && typeof response['expires_in'] !== 'number') {
    throw createSsoError('SSO_EXCHANGE_FAILED', 502);
  }

  return response['id_token'];
};

export const buildEndSessionUrl = async (postLogoutRedirectUri: string): Promise<string> => {
  const discovery = await getOidcDiscovery();
  if (!discovery.end_session_endpoint) {
    throw createSsoError('SSO_IDP_UNAVAILABLE', 503);
  }
  const url = new URL(discovery.end_session_endpoint);
  url.searchParams.set('client_id', config.sso.clientId);
  url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
  return url.toString();
};

export const validateLogoutToken = async (logoutToken: string): Promise<ValidatedLogoutToken> => {
  let header: JWTHeaderParameters;
  try {
    header = decodeProtectedHeader(logoutToken) as JWTHeaderParameters;
  } catch {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }

  const typ = typeof header.typ === 'string' ? header.typ.toLowerCase() : '';
  if (typ !== 'logout+jwt' && typ !== 'application/logout+jwt') {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }

  try {
    assertAllowedHeader(header);
  } catch {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(logoutToken, resolveSigningKey, {
      algorithms: [...ALLOWED_ALGORITHMS],
      issuer: config.sso.issuerUrl,
      audience: config.sso.clientId,
      clockTolerance: config.sso.clockSkewSeconds,
    });
    payload = verified.payload;
  } catch {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }

  if (payload.nonce !== undefined) {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }
  if (typeof payload.jti !== 'string' || payload.jti.length === 0 || payload.jti.length > 255) {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }
  if (typeof payload.iat !== 'number') {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - payload.iat) > config.sso.clockSkewSeconds) {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }

  const events = payload.events;
  if (
    !events ||
    typeof events !== 'object' ||
    !(BACKCHANNEL_LOGOUT_EVENT in (events as Record<string, unknown>))
  ) {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }

  const sid = payload.sid;
  const sub = payload.sub;
  if (sid === undefined && sub === undefined) {
    throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
  }
  for (const value of [sid, sub]) {
    if (value !== undefined) {
      if (
        typeof value !== 'string' ||
        value.length === 0 ||
        value.length > 255 ||
        !isPrintable(value)
      ) {
        throw createSsoError('SSO_LOGOUT_TOKEN_INVALID', 400);
      }
    }
  }

  return {
    ...(typeof sid === 'string' ? { sid } : {}),
    ...(typeof sub === 'string' ? { sub } : {}),
    jti: payload.jti,
  };
};
