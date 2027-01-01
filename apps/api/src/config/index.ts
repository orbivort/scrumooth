// Application Configuration
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';

import { decodeSsoStateKey } from '../utils/ssoKey.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Deferred logging utility for early initialization messages
// These messages will be logged when the logger becomes available
const deferredLogs: Array<{ level: 'info' | 'warn'; message: string }> = [];

const logDeferred = (level: 'info' | 'warn', message: string): void => {
  // Store for later replay
  deferredLogs.push({ level, message });
  // Also output to console immediately for early visibility
  if (level === 'warn') {
    console.warn(message);
  } else {
    console.log(message);
  }
};

/**
 * Replay deferred logs to the logger once it's available
 * Should be called after logger is initialized
 */
export const replayDeferredLogs = (): void => {
  // Dynamic import to avoid circular dependency
  import('../utils/logger.js')
    .then(({ logger }) => {
      for (const { level, message } of deferredLogs) {
        logger.log(level, message);
      }
    })
    .catch(() => {
      // Ignore errors during replay
    });
};

const loadEnvironmentConfig = (): void => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const envDir = path.resolve(__dirname, '../../');

  const envFiles: string[] = [];

  if (nodeEnv === 'test') {
    envFiles.push('.env.test');
  } else if (nodeEnv === 'production') {
    envFiles.push('.env.production');
  } else {
    envFiles.push('.env.development');
  }

  envFiles.push('.env');

  for (const envFile of envFiles) {
    const envPath = path.join(envDir, envFile);
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      logDeferred('info', `Loaded environment from: ${envFile}`);
      return;
    }
  }

  logDeferred('warn', 'No .env file found, using system environment variables');
};

loadEnvironmentConfig();

const WEAK_SECRETS = [
  'your-super-secret-jwt-key',
  'secret',
  'password',
  'jwt-secret',
  'changeme',
  '123456',
  'dev-secret-key-not-for-production',
  'test-secret-key-for-integration-tests-only-not-for-production',
];

const WEAK_PASSWORDS = ['password', 'postgres', 'admin', 'root', '123456', 'changeme', 'test'];

const generateSecret = (): string => {
  const secret = crypto.randomBytes(64).toString('hex');
  logDeferred(
    'warn',
    'WARNING: Using auto-generated JWT secret. Set JWT_SECRET environment variable for production.',
  );
  return secret;
};

const EMAIL_DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Parses the REGISTRATION_ALLOWED_EMAIL_DOMAINS CSV into a normalized,
 * deduplicated list of lowercase domains. Emits a deferred warning when
 * duplicate entries are present (benign, not fatal). Returns an empty array
 * when the variable is unset/empty (restriction disabled).
 */
const buildAllowedEmailDomains = (): string[] => {
  const raw = process.env.REGISTRATION_ALLOWED_EMAIL_DOMAINS;
  if (!raw) return [];

  const parsed = raw
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

  const unique = [...new Set(parsed)];
  if (unique.length !== parsed.length) {
    logDeferred(
      'warn',
      'REGISTRATION_ALLOWED_EMAIL_DOMAINS contains duplicate entries. They will be deduplicated.',
    );
  }

  return unique;
};

const parseBooleanEnv = (value: string | undefined, defaultValue: boolean): boolean => {
  if (value === undefined) return defaultValue;
  return value === 'true';
};

const parseIntegerEnv = (value: string | undefined, defaultValue: number): number => {
  if (value === undefined || value.trim() === '') return defaultValue;
  return parseInt(value, 10);
};

const parseCsvEnv = (value: string | undefined, defaultValue: string[]): string[] => {
  if (value === undefined || value.trim() === '') return defaultValue;
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
};

const normalizeBasePath = (value: string | undefined): string => {
  const trimmed = (value ?? '/').trim() || '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
};

const buildSsoAllowedEmailDomains = (registrationDomains: string[]): string[] => {
  const raw = process.env.SSO_ALLOWED_EMAIL_DOMAINS;
  if (raw === undefined || raw.trim() === '') return registrationDomains;

  return [
    ...new Set(
      raw
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
};

const registrationAllowedEmailDomains = buildAllowedEmailDomains();
const appPublicUrl = (process.env.APP_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
const appBasePath = normalizeBasePath(process.env.APP_BASE_PATH);
const ssoProviderId = process.env.SSO_PROVIDER_ID ?? 'keycloak';
const resolveSsoRedirectUri = (): string => {
  const configured = process.env.SSO_REDIRECT_URI?.trim();
  if (configured) return configured;
  return appPublicUrl ? `${appPublicUrl}/api/v1/auth/sso/${ssoProviderId}/callback` : '';
};
const ssoRedirectUri = resolveSsoRedirectUri();

const SSO_WEAK_CLIENT_SECRETS = [
  'changeme',
  'change-me',
  'your-client-secret',
  'client-secret',
  'placeholder',
  'replace-me',
  'example-secret',
  'secret',
];

export const config = {
  // Server
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PORT ?? '5000', 10),
  apiPrefix: process.env.API_PREFIX ?? '/api',

  // Public application origin and SPA base path (used for SSO redirects)
  app: {
    publicUrl: appPublicUrl,
    basePath: appBasePath,
  },

  // Database
  databaseUrl: process.env.DATABASE_URL ?? '',

  // JWT
  jwt: {
    secret: process.env.JWT_SECRET ?? generateSecret(),
    expiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
  },

  // Session Management
  session: {
    idleTimeoutMs: parseInt(process.env.SESSION_IDLE_TIMEOUT_MS ?? '1800000', 10),
    absoluteTimeoutMs: parseInt(process.env.SESSION_ABSOLUTE_TIMEOUT_MS ?? '86400000', 10),
    warningThresholdMs: parseInt(process.env.SESSION_WARNING_THRESHOLD_MS ?? '120000', 10),
    cleanupIntervalMs: parseInt(process.env.SESSION_CLEANUP_INTERVAL_MS ?? '3600000', 10),
    maxConcurrentSessions: parseInt(process.env.MAX_CONCURRENT_SESSIONS ?? '5', 10),
  },

  // Bcrypt
  bcrypt: {
    saltRounds: parseInt(process.env.BCRYPT_SALT_ROUNDS ?? '12', 10),
  },

  // Token Hashing
  tokenHash: {
    algorithm: process.env.TOKEN_HASH_ALGORITHM ?? 'sha256',
  },

  // Rate Limiting
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? '900000', 10), // 15 minutes
    max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS ?? '100', 10),
  },

  // CORS
  cors: {
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
      : ['http://localhost:5173'],
  },

  // Logging
  logging: {
    level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    directory: process.env.LOG_DIR ?? 'logs',
    maxFiles: process.env.LOG_MAX_FILES ?? '14d',
    maxSize: process.env.LOG_MAX_SIZE ?? '20m',
    format: process.env.LOG_FORMAT ?? 'json',
  },

  // Notification System Configuration
  notification: {
    pollingIntervalMs: Math.max(
      1000, // Minimum 1 second
      parseInt(process.env.NOTIFICATION_POLLING_INTERVAL_SECONDS ?? '5', 10) * 1000,
    ),
    retentionDays: Math.max(
      0, // 0 means no cleanup (not recommended)
      parseInt(process.env.NOTIFICATION_RETENTION_DAYS ?? '30', 10),
    ),
    cleanupCron: process.env.NOTIFICATION_CLEANUP_CRON ?? '0 2 * * *',
    maxPageSize: Math.min(
      100, // Maximum 100 per page
      Math.max(10, parseInt(process.env.NOTIFICATION_MAX_PAGE_SIZE ?? '50', 10)),
    ),
  },

  // Impediment Escalation Configuration
  impediment: {
    // How long an unresolved impediment may age before its team's Scrum Master is notified.
    // One week is the product default: long enough not to nag, short enough to act within a Sprint.
    escalationThresholdDays: Math.max(
      1, // A sub-day threshold is noise rather than a signal.
      parseInt(process.env.IMPEDIMENT_ESCALATION_THRESHOLD_DAYS ?? '7', 10),
    ),
    escalationCron: process.env.IMPEDIMENT_ESCALATION_CRON ?? '0 6 * * *',
  },

  // Event Loop Monitoring
  eventLoop: {
    enabled:
      process.env.EVENT_LOOP_MONITORING_ENABLED !== undefined
        ? process.env.EVENT_LOOP_MONITORING_ENABLED === 'true'
        : (process.env.NODE_ENV ?? 'development') === 'production',
    resolution: parseInt(process.env.EVENT_LOOP_RESOLUTION ?? '10', 10),
    warnThreshold: parseInt(process.env.EVENT_LOOP_WARN_THRESHOLD ?? '100', 10),
    criticalThreshold: parseInt(process.env.EVENT_LOOP_CRITICAL_THRESHOLD ?? '500', 10),
  },

  // Health Check
  healthCheck: {
    databaseTimeout: parseInt(process.env.HEALTH_CHECK_DATABASE_TIMEOUT ?? '5000', 10),
  },

  // Account Deletion
  deletion: {
    scheduleConfirmationPhrase: 'SCHEDULE DELETION',
    gracePeriodDays: parseInt(process.env.ACCOUNT_DELETION_GRACE_PERIOD_DAYS ?? '14', 10),
  },

  // Registration Configuration (opt-in email domain restriction)
  registration: {
    // Comma-separated list of allowed email domains, e.g. "acme.com,acme.eu".
    // Empty string or unset => restriction disabled (open registration).
    allowedEmailDomains: registrationAllowedEmailDomains,
    // Derived convenience flag: true when the restriction is active.
    isRestricted: registrationAllowedEmailDomains.length > 0,
  },

  // Single Sign-On (OpenID Connect) configuration. Disabled by default.
  sso: {
    enabled: parseBooleanEnv(process.env.SSO_ENABLED, false),
    providerId: ssoProviderId,
    displayName: process.env.SSO_DISPLAY_NAME ?? 'Single Sign-On',
    issuerUrl: (process.env.SSO_ISSUER_URL ?? '').trim().replace(/\/+$/, ''),
    clientId: process.env.SSO_CLIENT_ID ?? '',
    clientSecret: process.env.SSO_CLIENT_SECRET ?? '',
    redirectUri: ssoRedirectUri,
    scopes: parseCsvEnv(process.env.SSO_SCOPES, ['openid', 'profile', 'email']),
    allowedEmailDomains: buildSsoAllowedEmailDomains(registrationAllowedEmailDomains),
    autoProvision: parseBooleanEnv(process.env.SSO_AUTO_PROVISION, true),
    requireVerifiedEmail: parseBooleanEnv(process.env.SSO_REQUIRE_VERIFIED_EMAIL, true),
    linkExistingAccounts: parseBooleanEnv(process.env.SSO_LINK_EXISTING_ACCOUNTS, true),
    disableLocalPasswordOnLink: parseBooleanEnv(
      process.env.SSO_DISABLE_LOCAL_PASSWORD_ON_LINK,
      false,
    ),
    allowInsecureHttp: parseBooleanEnv(process.env.SSO_ALLOW_INSECURE_HTTP, false),
    allowPrivateNetwork: parseBooleanEnv(process.env.SSO_ALLOW_PRIVATE_NETWORK, false),
    stateKey: process.env.SSO_STATE_KEY ?? '',
    stateTtlSeconds: parseIntegerEnv(process.env.SSO_STATE_TTL_SECONDS, 600),
    sessionTtlSeconds: parseIntegerEnv(process.env.SSO_SESSION_TTL_SECONDS, 86400),
    httpTimeoutMs: parseIntegerEnv(process.env.SSO_HTTP_TIMEOUT_MS, 5000),
    jwksCacheSeconds: parseIntegerEnv(process.env.SSO_JWKS_CACHE_SECONDS, 3600),
    clockSkewSeconds: parseIntegerEnv(process.env.SSO_CLOCK_SKEW_SECONDS, 60),
    rpInitiatedLogout: parseBooleanEnv(process.env.SSO_RP_INITIATED_LOGOUT, true),
    backchannelLogoutEnabled: parseBooleanEnv(process.env.SSO_BACKCHANNEL_LOGOUT_ENABLED, true),
    groupsClaim: process.env.SSO_GROUPS_CLAIM ?? 'groups',
    teamRoleMappingEnabled: parseBooleanEnv(process.env.SSO_TEAM_ROLE_MAPPING_ENABLED, false),
    teamRoleMappingRaw: process.env.SSO_TEAM_ROLE_MAPPING ?? '{}',
    jitTermsMode: process.env.SSO_JIT_TERMS_MODE ?? 'implicit',
    rateLimits: {
      startMax: parseIntegerEnv(process.env.SSO_START_RATE_LIMIT_MAX, 30),
      callbackMax: parseIntegerEnv(process.env.SSO_CALLBACK_RATE_LIMIT_MAX, 60),
      backchannelMax: parseIntegerEnv(process.env.SSO_BACKCHANNEL_RATE_LIMIT_MAX, 120),
    },
  },

  // Integration API (n8n and other operator-managed automation).
  integration: {
    enabled: parseBooleanEnv(process.env.INTEGRATION_API_ENABLED, false),
    encryptionKey: process.env.INTEGRATION_ENCRYPTION_KEY ?? '',
    webhookAllowedHosts: parseCsvEnv(process.env.INTEGRATION_WEBHOOK_ALLOWED_HOSTS, []),
    webhookTimeoutMs: parseIntegerEnv(process.env.INTEGRATION_WEBHOOK_TIMEOUT_MS, 10000),
    webhookMaxAttempts: parseIntegerEnv(process.env.INTEGRATION_WEBHOOK_MAX_ATTEMPTS, 6),
    rateLimitReadPerMin: parseIntegerEnv(process.env.INTEGRATION_RATE_LIMIT_READ_PER_MIN, 300),
    rateLimitWritePerMin: parseIntegerEnv(process.env.INTEGRATION_RATE_LIMIT_WRITE_PER_MIN, 60),
    idempotencyTtlHours: parseIntegerEnv(process.env.INTEGRATION_IDEMPOTENCY_TTL_HOURS, 24),
    eventRetentionDays: parseIntegerEnv(process.env.INTEGRATION_EVENT_RETENTION_DAYS, 30),
    auditRetentionDays: parseIntegerEnv(process.env.INTEGRATION_AUDIT_RETENTION_DAYS, 90),
    maxCredentialTtlDays: parseIntegerEnv(process.env.INTEGRATION_MAX_CREDENTIAL_TTL_DAYS, 90),
  },

  // Team Configuration (Scrum Guide compliance)
  team: {
    // Maximum number of members allowed per Scrum Team (Scrum Guide: "typically 10 or fewer").
    // Configurable so self-hosted deployments can adjust the limit.
    maxSize: parseInt(process.env.TEAM_MAX_SIZE ?? '10', 10),
  },

  // Sprint Configuration (Scrum Guide compliance)
  sprint: {
    // Over-commitment tolerance, as a percentage, allowed when comparing the plan's summed
    // task hours against the capacity the team recorded during Sprint Planning. Estimation is
    // inherently approximate, so a plan may exceed recorded capacity by up to this amount
    // before `startSprint` refuses it. `0` disables the tolerance (strict > 100% refusal).
    capacityTolerancePct: parseFloat(process.env.SPRINT_CAPACITY_TOLERANCE_PCT ?? '10'),
  },

  // Database Transaction Configuration
  database: {
    transaction: {
      startSprint: {
        maxWait: parseInt(process.env.DB_TRANSACTION_START_SPRINT_MAX_WAIT ?? '5000', 10),
        timeout: parseInt(process.env.DB_TRANSACTION_START_SPRINT_TIMEOUT ?? '15000', 10),
        retries: parseInt(process.env.DB_TRANSACTION_START_SPRINT_RETRIES ?? '2', 10),
      },
      default: {
        maxWait: parseInt(process.env.DB_TRANSACTION_MAX_WAIT ?? '5000', 10),
        timeout: parseInt(process.env.DB_TRANSACTION_TIMEOUT ?? '10000', 10),
        retries: parseInt(process.env.DB_TRANSACTION_RETRIES ?? '2', 10),
      },
    },
    circuitBreaker: {
      failureThreshold: parseInt(process.env.DB_CIRCUIT_BREAKER_FAILURE_THRESHOLD ?? '5', 10),
      resetTimeoutMs: parseInt(process.env.DB_CIRCUIT_BREAKER_RESET_TIMEOUT_MS ?? '60000', 10),
    },
  },

  // i18n
  i18n: {
    defaultLocale: process.env.DEFAULT_LOCALE ?? 'en',
    supportedLocales: process.env.SUPPORTED_LOCALES?.split(',') ?? ['en', 'de', 'fr', 'it', 'es'],
  },

  // Email Configuration
  email: {
    provider: (process.env.EMAIL_PROVIDER ?? 'smtp') as 'smtp' | 'sendgrid' | 'ses',
    frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:5173',

    // Test mode configuration
    testMode: {
      enabled: process.env.EMAIL_TEST_MODE === 'true',
      outputDirectory: process.env.EMAIL_TEST_OUTPUT_DIR ?? 'logs/test-emails',
      logToConsole: process.env.EMAIL_TEST_LOG_CONSOLE !== 'false',
      saveToFile: process.env.EMAIL_TEST_SAVE_FILE !== 'false',
    },

    // SMTP configuration
    smtp: {
      host: process.env.SMTP_HOST ?? 'localhost',
      port: parseInt(process.env.SMTP_PORT ?? '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER ?? '',
        pass: process.env.SMTP_PASS ?? '',
      },
      pool: process.env.SMTP_POOL !== 'false',
      maxConnections: parseInt(process.env.SMTP_MAX_CONNECTIONS ?? '5', 10),
      rateLimit: {
        enabled: process.env.SMTP_RATE_LIMIT_ENABLED === 'true',
        maxMessages: parseInt(process.env.SMTP_RATE_LIMIT_MAX_MESSAGES ?? '100', 10),
        windowMs: parseInt(process.env.SMTP_RATE_LIMIT_WINDOW_MS ?? '60000', 10),
      },
    },

    // SendGrid configuration
    sendgrid: {
      apiKey: process.env.SENDGRID_API_KEY ?? '',
    },

    // SES configuration
    ses: {
      region: process.env.SES_REGION ?? 'us-east-1',
      accessKeyId: process.env.SES_ACCESS_KEY_ID ?? '',
      secretAccessKey: process.env.SES_SECRET_ACCESS_KEY ?? '',
    },

    // Default email settings
    defaults: {
      fromName: process.env.EMAIL_FROM_NAME ?? 'Scrumooth',
      fromAddress: process.env.EMAIL_FROM_ADDRESS ?? 'noreply@scrumooth.local',
      replyTo: process.env.EMAIL_REPLY_TO ?? '',
    },

    // Feature flags
    features: {
      tracking: process.env.EMAIL_TRACKING !== 'false',
      openTracking: process.env.EMAIL_OPEN_TRACKING === 'true',
      clickTracking: process.env.EMAIL_CLICK_TRACKING === 'true',
      queue: process.env.EMAIL_QUEUE !== 'false',
    },

    // Retry configuration
    retry: {
      maxAttempts: parseInt(process.env.EMAIL_RETRY_MAX_ATTEMPTS ?? '3', 10),
      backoffMs: parseInt(process.env.EMAIL_RETRY_BACKOFF_MS ?? '1000', 10),
      maxBackoffMs: parseInt(process.env.EMAIL_RETRY_MAX_BACKOFF_MS ?? '30000', 10),
    },

    // Retention configuration (GDPR compliance)
    retention: {
      successfulDays: parseInt(process.env.EMAIL_RETENTION_SUCCESSFUL_DAYS ?? '30', 10),
      failedDays: parseInt(process.env.EMAIL_RETENTION_FAILED_DAYS ?? '90', 10),
      bouncedDays: parseInt(process.env.EMAIL_RETENTION_BOUNCED_DAYS ?? '365', 10),
    },

    // Circuit breaker configuration
    circuitBreaker: {
      failureThreshold: parseInt(process.env.EMAIL_CIRCUIT_BREAKER_FAILURE_THRESHOLD ?? '5', 10),
      resetTimeoutMs: parseInt(process.env.EMAIL_CIRCUIT_BREAKER_RESET_TIMEOUT_MS ?? '60000', 10),
    },
  },
} as const;

// Validate required environment variables
export interface SsoValidationInput {
  nodeEnv: string;
  appPublicUrl: string;
  appBasePath: string;
  sso: {
    enabled: boolean;
    providerId: string;
    displayName: string;
    issuerUrl: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    scopes: readonly string[];
    allowedEmailDomains: readonly string[];
    requireVerifiedEmail: boolean;
    linkExistingAccounts: boolean;
    allowInsecureHttp: boolean;
    allowPrivateNetwork: boolean;
    stateKey: string;
    stateTtlSeconds: number;
    sessionTtlSeconds: number;
    httpTimeoutMs: number;
    jwksCacheSeconds: number;
    clockSkewSeconds: number;
    groupsClaim: string;
    teamRoleMappingEnabled: boolean;
    teamRoleMappingRaw: string;
    jitTermsMode: string;
    rateLimits: {
      startMax: number;
      callbackMax: number;
      backchannelMax: number;
    };
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const assertIntegerInRange = (value: number, name: string, min: number, max: number): void => {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
};

const parseSsoUrl = (value: string, name: string, allowHttp: boolean): URL => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid absolute URL`);
  }

  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new Error(`${name} must use HTTPS`);
  }
  if (url.username || url.password) {
    throw new Error(`${name} must not contain credentials`);
  }
  if (url.search || url.hash) {
    throw new Error(`${name} must not contain a query string or fragment`);
  }

  return url;
};

const isLocalhostHostname = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname === '127.0.0.1' ||
  hostname === '::1' ||
  hostname.endsWith('.localhost');

/**
 * Validates the SSO configuration. Kept pure so unit tests can exercise the
 * fail-fast rules without booting the application or loading secrets.
 */
export const validateSsoConfig = (input: SsoValidationInput): void => {
  const { sso } = input;
  if (!sso.enabled) return;

  const production = input.nodeEnv === 'production';

  if (production && sso.allowInsecureHttp) {
    throw new Error('SSO_ALLOW_INSECURE_HTTP cannot be enabled in production');
  }

  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(sso.providerId)) {
    throw new Error(
      'SSO_PROVIDER_ID must be a lowercase slug (letters, digits, hyphens) of at most 32 characters',
    );
  }

  const displayName = sso.displayName.trim();
  if (
    displayName.length === 0 ||
    displayName.length > 80 ||
    /[<>]/.test(displayName) ||
    // eslint-disable-next-line no-control-regex -- reject control characters in IdP display names
    /[\u0000-\u001f\u007f]/.test(displayName)
  ) {
    throw new Error(
      'SSO_DISPLAY_NAME must be 1-80 characters without markup or control characters',
    );
  }

  if (!input.appPublicUrl) {
    throw new Error('APP_PUBLIC_URL must be set when SSO is enabled');
  }

  const allowHttp = !production && sso.allowInsecureHttp;
  const publicUrl = parseSsoUrl(input.appPublicUrl, 'APP_PUBLIC_URL', allowHttp);
  if (publicUrl.pathname !== '/' && publicUrl.pathname !== '') {
    throw new Error('APP_PUBLIC_URL must be an origin without a path');
  }
  if (production && isLocalhostHostname(publicUrl.hostname)) {
    throw new Error('APP_PUBLIC_URL must not use localhost in production');
  }

  if (
    !input.appBasePath.startsWith('/') ||
    !input.appBasePath.endsWith('/') ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*$/.test(input.appBasePath) ||
    input.appBasePath.split('/').some((segment) => segment === '..' || segment === '.')
  ) {
    throw new Error('APP_BASE_PATH must be a safe absolute SPA base path such as / or /scrumooth/');
  }

  if (!sso.issuerUrl) {
    throw new Error('SSO_ISSUER_URL must be set when SSO is enabled');
  }
  const issuerUrl = parseSsoUrl(sso.issuerUrl, 'SSO_ISSUER_URL', allowHttp);
  if (production && isLocalhostHostname(issuerUrl.hostname)) {
    throw new Error('SSO_ISSUER_URL must not use localhost in production');
  }

  if (!sso.clientId.trim()) {
    throw new Error('SSO_CLIENT_ID must be set when SSO is enabled');
  }

  const secret = sso.clientSecret;
  if (
    !secret ||
    secret.trim().length < 32 ||
    secret !== secret.trim() ||
    WEAK_SECRETS.includes(secret) ||
    SSO_WEAK_CLIENT_SECRETS.includes(secret.toLowerCase())
  ) {
    throw new Error(
      'SSO_CLIENT_SECRET must be set to a strong value of at least 32 characters (placeholder values are rejected)',
    );
  }

  if (!sso.redirectUri) {
    throw new Error('SSO_REDIRECT_URI (or APP_PUBLIC_URL) must be set when SSO is enabled');
  }
  const redirectUrl = parseSsoUrl(sso.redirectUri, 'SSO_REDIRECT_URI', allowHttp);
  const expectedCallbackPath = `/api/v1/auth/sso/${sso.providerId}/callback`;
  if (redirectUrl.origin !== publicUrl.origin || redirectUrl.pathname !== expectedCallbackPath) {
    throw new Error(
      `SSO_REDIRECT_URI must use the APP_PUBLIC_URL origin and the path ${expectedCallbackPath}`,
    );
  }

  if (!sso.scopes.includes('openid')) {
    throw new Error('SSO_SCOPES must include "openid"');
  }
  if (sso.scopes.includes('offline_access')) {
    throw new Error('SSO_SCOPES must not include "offline_access"');
  }

  for (const domain of sso.allowedEmailDomains) {
    if (!EMAIL_DOMAIN_PATTERN.test(domain)) {
      throw new Error('SSO_ALLOWED_EMAIL_DOMAINS contains an invalid domain');
    }
  }

  if (sso.linkExistingAccounts && !sso.requireVerifiedEmail) {
    throw new Error(
      'SSO_LINK_EXISTING_ACCOUNTS requires SSO_REQUIRE_VERIFIED_EMAIL=true to prevent account takeover',
    );
  }

  if (sso.stateKey && !decodeSsoStateKey(sso.stateKey)) {
    throw new Error('SSO_STATE_KEY must encode at least 32 bytes (for example 64 hex characters)');
  }

  assertIntegerInRange(sso.stateTtlSeconds, 'SSO_STATE_TTL_SECONDS', 120, 900);
  assertIntegerInRange(sso.sessionTtlSeconds, 'SSO_SESSION_TTL_SECONDS', 3600, 604800);
  assertIntegerInRange(sso.httpTimeoutMs, 'SSO_HTTP_TIMEOUT_MS', 1000, 15000);
  assertIntegerInRange(sso.jwksCacheSeconds, 'SSO_JWKS_CACHE_SECONDS', 60, 86400);
  assertIntegerInRange(sso.clockSkewSeconds, 'SSO_CLOCK_SKEW_SECONDS', 0, 300);
  assertIntegerInRange(sso.rateLimits.startMax, 'SSO_START_RATE_LIMIT_MAX', 1, 1_000_000);
  assertIntegerInRange(sso.rateLimits.callbackMax, 'SSO_CALLBACK_RATE_LIMIT_MAX', 1, 1_000_000);
  assertIntegerInRange(
    sso.rateLimits.backchannelMax,
    'SSO_BACKCHANNEL_RATE_LIMIT_MAX',
    1,
    1_000_000,
  );

  if (!/^[A-Za-z0-9_.[\]-]{1,128}$/.test(sso.groupsClaim)) {
    throw new Error('SSO_GROUPS_CLAIM must be a simple claim path (letters, digits, _ . [ ] -)');
  }

  if (sso.jitTermsMode !== 'implicit') {
    throw new Error('SSO_JIT_TERMS_MODE only supports "implicit" in this release');
  }

  if (sso.teamRoleMappingEnabled) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(sso.teamRoleMappingRaw);
    } catch {
      throw new Error('SSO_TEAM_ROLE_MAPPING must be valid JSON when team role mapping is enabled');
    }
    if (!Array.isArray(parsed)) {
      throw new Error('SSO_TEAM_ROLE_MAPPING must be an array of { groupId, teamId, role }');
    }
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') {
        throw new Error('SSO_TEAM_ROLE_MAPPING contains an invalid entry');
      }
      const mapping = entry as Record<string, unknown>;
      if (
        typeof mapping.groupId !== 'string' ||
        mapping.groupId.trim().length === 0 ||
        mapping.groupId.length > 255
      ) {
        throw new Error('SSO_TEAM_ROLE_MAPPING entries require a valid groupId');
      }
      if (typeof mapping.teamId !== 'string' || !UUID_PATTERN.test(mapping.teamId)) {
        throw new Error('SSO_TEAM_ROLE_MAPPING entries require a valid team UUID');
      }
      if (
        mapping.role !== 'PRODUCT_OWNER' &&
        mapping.role !== 'SCRUM_MASTER' &&
        mapping.role !== 'DEVELOPERS'
      ) {
        throw new Error('SSO_TEAM_ROLE_MAPPING entries require a valid team role');
      }
    }
  }

  if (sso.allowPrivateNetwork) {
    logDeferred(
      'warn',
      'SSO_ALLOW_PRIVATE_NETWORK is enabled. Private/loopback IdP addresses are allowed; link-local and cloud metadata ranges remain blocked.',
    );
  }
};

export const validateConfig = (): void => {
  const required = ['DATABASE_URL', 'JWT_SECRET'];
  const missing = required.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  // Validate registration email domain restriction
  for (const domain of config.registration.allowedEmailDomains) {
    if (!EMAIL_DOMAIN_PATTERN.test(domain)) {
      throw new Error(
        `REGISTRATION_ALLOWED_EMAIL_DOMAINS contains an invalid domain: "${domain}". ` +
          'Domains must be lowercase labels (e.g. "acme.com"), each with a valid TLD.',
      );
    }
  }

  validateSsoConfig({
    nodeEnv: config.nodeEnv,
    appPublicUrl: config.app.publicUrl,
    appBasePath: config.app.basePath,
    sso: config.sso,
  });

  const integration = config.integration;
  if (
    integration.webhookMaxAttempts < 1 ||
    integration.webhookMaxAttempts > 20 ||
    integration.webhookTimeoutMs < 1000 ||
    integration.rateLimitReadPerMin < 1 ||
    integration.rateLimitWritePerMin < 1 ||
    integration.idempotencyTtlHours < 1 ||
    integration.eventRetentionDays < 1 ||
    integration.auditRetentionDays < 1 ||
    integration.maxCredentialTtlDays < 1 ||
    integration.maxCredentialTtlDays > 365
  ) {
    throw new Error('Integration settings must be positive and within their documented ranges');
  }
  if (
    integration.webhookAllowedHosts.some(
      (entry) =>
        entry.includes('*') || entry.includes('/') || entry.includes('@') || entry.includes('://'),
    )
  ) {
    throw new Error(
      'INTEGRATION_WEBHOOK_ALLOWED_HOSTS entries must be exact hostnames with an optional port',
    );
  }

  if (config.nodeEnv === 'production') {
    if (WEAK_SECRETS.includes(config.jwt.secret)) {
      throw new Error('JWT_SECRET must be changed from default value in production');
    }

    if (config.jwt.secret.length < 64) {
      throw new Error('JWT_SECRET must be at least 64 characters in production');
    }

    const dbUrlLower = config.databaseUrl.toLowerCase();
    for (const weakPassword of WEAK_PASSWORDS) {
      if (dbUrlLower.includes(`:${weakPassword}@`)) {
        throw new Error(
          `DATABASE_URL contains a weak password '${weakPassword}'. Use a strong password in production.`,
        );
      }
    }

    const allowLocalhostOrigins = process.env.ALLOW_LOCALHOST_ORIGINS === 'true';
    for (const origin of config.cors.origin) {
      if (origin.includes('localhost') || origin.includes('127.0.0.1')) {
        if (!allowLocalhostOrigins) {
          throw new Error(
            `CORS_ORIGIN contains localhost/127.0.0.1 (${origin}). Use production domains in production.`,
          );
        }
        logDeferred(
          'warn',
          `ALLOW_LOCALHOST_ORIGINS is enabled; allowing localhost CORS origin in production: ${origin}`,
        );
      }
    }
  }

  // Validate notification configuration
  if (config.notification.pollingIntervalMs < 1000) {
    throw new Error('NOTIFICATION_POLLING_INTERVAL_SECONDS must be at least 1 second (1000ms)');
  }

  // Import logger lazily to avoid circular dependency
  // Using dynamic import for validateConfig since it's called after logger is initialized
  import('../utils/logger.js')
    .then(({ logger }) => {
      if (config.notification.pollingIntervalMs > 60000) {
        logger.warn(
          'NOTIFICATION_POLLING_INTERVAL_SECONDS is set to more than 60 seconds. ' +
            'This may result in poor real-time user experience.',
        );
      }

      if (config.notification.retentionDays === 0) {
        logger.warn(
          'NOTIFICATION_RETENTION_DAYS is set to 0. ' +
            'Automatic notification cleanup is disabled. This may result in unlimited database growth.',
        );
      }

      if (config.notification.retentionDays > 365) {
        logger.warn(
          'NOTIFICATION_RETENTION_DAYS is set to more than 1 year. ' +
            'Consider a shorter retention period to manage database storage.',
        );
      }
    })
    .catch(() => {
      // Fallback to deferred logging if logger is not available
      if (config.notification.pollingIntervalMs > 60000) {
        logDeferred(
          'warn',
          'NOTIFICATION_POLLING_INTERVAL_SECONDS is set to more than 60 seconds. ' +
            'This may result in poor real-time user experience.',
        );
      }

      if (config.notification.retentionDays === 0) {
        logDeferred(
          'warn',
          'NOTIFICATION_RETENTION_DAYS is set to 0. ' +
            'Automatic notification cleanup is disabled. This may result in unlimited database growth.',
        );
      }

      if (config.notification.retentionDays > 365) {
        logDeferred(
          'warn',
          'NOTIFICATION_RETENTION_DAYS is set to more than 1 year. ' +
            'Consider a shorter retention period to manage database storage.',
        );
      }
    });

  if (config.notification.retentionDays < 0) {
    throw new Error('NOTIFICATION_RETENTION_DAYS must be a non-negative integer');
  }

  if (config.notification.maxPageSize < 10 || config.notification.maxPageSize > 100) {
    throw new Error('NOTIFICATION_MAX_PAGE_SIZE must be between 10 and 100');
  }

  // Validate impediment escalation configuration
  if (
    Number.isNaN(config.impediment.escalationThresholdDays) ||
    config.impediment.escalationThresholdDays < 1
  ) {
    throw new Error('IMPEDIMENT_ESCALATION_THRESHOLD_DAYS must be a positive integer');
  }

  // Validate team configuration
  if (config.team.maxSize < 1) {
    throw new Error('TEAM_MAX_SIZE must be a positive integer');
  }

  // Validate sprint configuration
  if (Number.isNaN(config.sprint.capacityTolerancePct) || config.sprint.capacityTolerancePct < 0) {
    throw new Error('SPRINT_CAPACITY_TOLERANCE_PCT must be a non-negative number');
  }

  // Validate event loop monitoring configuration
  if (config.eventLoop.resolution <= 0) {
    throw new Error('EVENT_LOOP_RESOLUTION must be a positive integer');
  }

  if (config.eventLoop.warnThreshold <= 0) {
    throw new Error('EVENT_LOOP_WARN_THRESHOLD must be a positive integer');
  }

  if (config.eventLoop.criticalThreshold <= 0) {
    throw new Error('EVENT_LOOP_CRITICAL_THRESHOLD must be a positive integer');
  }

  if (config.eventLoop.warnThreshold >= config.eventLoop.criticalThreshold) {
    throw new Error('EVENT_LOOP_WARN_THRESHOLD must be less than EVENT_LOOP_CRITICAL_THRESHOLD');
  }

  // Validate health check configuration
  if (config.healthCheck.databaseTimeout <= 0) {
    throw new Error('HEALTH_CHECK_DATABASE_TIMEOUT must be a positive integer');
  }

  // Validate email configuration
  if (config.email.testMode.enabled && config.nodeEnv === 'production') {
    throw new Error('EMAIL_TEST_MODE cannot be enabled in production environment');
  }

  if (config.nodeEnv === 'production') {
    if (!process.env.EMAIL_PROVIDER) {
      throw new Error('EMAIL_PROVIDER must be set in production environment');
    }

    const validProviders = ['smtp', 'sendgrid', 'ses'];
    if (!validProviders.includes(config.email.provider)) {
      throw new Error(
        `EMAIL_PROVIDER must be one of: ${validProviders.join(', ')}. Got: ${config.email.provider}`,
      );
    }

    // Validate SMTP configuration when provider is smtp
    if (config.email.provider === 'smtp') {
      if (!config.email.smtp.host) {
        throw new Error('SMTP_HOST must be set when EMAIL_PROVIDER is smtp');
      }
      if (config.email.smtp.port <= 0 || config.email.smtp.port > 65535) {
        throw new Error('SMTP_PORT must be a valid port number (1-65535)');
      }
      if (!config.email.smtp.auth.user) {
        throw new Error('SMTP_USER must be set when EMAIL_PROVIDER is smtp');
      }
      if (!config.email.smtp.auth.pass) {
        throw new Error('SMTP_PASS must be set when EMAIL_PROVIDER is smtp');
      }
    }

    // Validate SendGrid configuration when provider is sendgrid
    if (config.email.provider === 'sendgrid') {
      if (!config.email.sendgrid.apiKey) {
        throw new Error('SENDGRID_API_KEY must be set when EMAIL_PROVIDER is sendgrid');
      }
      if (!config.email.sendgrid.apiKey.startsWith('SG.')) {
        throw new Error('SENDGRID_API_KEY must start with "SG." prefix');
      }
    }

    // Validate SES configuration when provider is ses
    if (config.email.provider === 'ses') {
      if (!config.email.ses.accessKeyId) {
        throw new Error('SES_ACCESS_KEY_ID must be set when EMAIL_PROVIDER is ses');
      }
      if (!config.email.ses.secretAccessKey) {
        throw new Error('SES_SECRET_ACCESS_KEY must be set when EMAIL_PROVIDER is ses');
      }
    }

    // Validate default email settings
    if (!process.env.EMAIL_FROM_ADDRESS) {
      throw new Error('EMAIL_FROM_ADDRESS must be set in production environment');
    }

    // Validate FRONTEND_URL for email links
    if (!process.env.FRONTEND_URL) {
      throw new Error('FRONTEND_URL must be set in production for email links');
    }

    // Caveat: registration domain restriction is a coarse tenant gate, not
    // email verification. Warn (non-fatal) when enabled in production.
    if (config.registration.isRestricted) {
      logDeferred(
        'warn',
        'REGISTRATION_ALLOWED_EMAIL_DOMAINS is set. Note this is a tenant-control gate, ' +
          'not an email-verification or identity-proof mechanism.',
      );
    }
  }

  // Validate email retry configuration
  if (config.email.retry.maxAttempts < 1 || config.email.retry.maxAttempts > 10) {
    throw new Error('EMAIL_RETRY_MAX_ATTEMPTS must be between 1 and 10');
  }

  if (config.email.retry.backoffMs < 100) {
    throw new Error('EMAIL_RETRY_BACKOFF_MS must be at least 100ms');
  }

  if (config.email.retry.maxBackoffMs < config.email.retry.backoffMs) {
    throw new Error(
      'EMAIL_RETRY_MAX_BACKOFF_MS must be greater than or equal to EMAIL_RETRY_BACKOFF_MS',
    );
  }

  // Validate email retention configuration
  if (config.email.retention.successfulDays < 0) {
    throw new Error('EMAIL_RETENTION_SUCCESSFUL_DAYS must be a non-negative integer');
  }

  if (config.email.retention.failedDays < 0) {
    throw new Error('EMAIL_RETENTION_FAILED_DAYS must be a non-negative integer');
  }

  if (config.email.retention.bouncedDays < 0) {
    throw new Error('EMAIL_RETENTION_BOUNCED_DAYS must be a non-negative integer');
  }

  // Validate email circuit breaker configuration
  if (config.email.circuitBreaker.failureThreshold <= 0) {
    throw new Error('EMAIL_CIRCUIT_BREAKER_FAILURE_THRESHOLD must be a positive integer');
  }

  if (config.email.circuitBreaker.resetTimeoutMs < 1000) {
    throw new Error('EMAIL_CIRCUIT_BREAKER_RESET_TIMEOUT_MS must be at least 1000ms');
  }

  // Validate SMTP rate limit configuration
  if (config.email.smtp.rateLimit.enabled) {
    if (config.email.smtp.rateLimit.maxMessages <= 0) {
      throw new Error(
        'SMTP_RATE_LIMIT_MAX_MESSAGES must be a positive integer when rate limiting is enabled',
      );
    }
    if (config.email.smtp.rateLimit.windowMs < 1000) {
      throw new Error(
        'SMTP_RATE_LIMIT_WINDOW_MS must be at least 1000ms when rate limiting is enabled',
      );
    }
  }
};

export { BACKLOG_CONFIG, isBacklogLimitEnabled } from './backlog.config.js';

export default config;
