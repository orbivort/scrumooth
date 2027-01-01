import config from '../../config/index.js';

export const DEFAULT_SSO_REDIRECT = '/dashboard';

const AUTH_LOOP_PATHS = new Set(['/', '/login', '/register', '/forgot-password']);
const PATH_PATTERN = /^\/[A-Za-z0-9._~\-/]*$/;
const QUERY_PATTERN = /^[A-Za-z0-9._~\-=&]*$/;

/**
 * Validates an SPA-relative redirect path. Returns null when the value could
 * escape the SPA origin or create a login loop.
 */
export const validateRedirectPath = (raw: string | undefined | null): string | null => {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 512) return null;

  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (value.includes('\\') || value.includes('%')) return null;
  // eslint-disable-next-line no-control-regex -- reject control characters in redirect targets
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.includes('@') || value.includes(':')) return null;

  const questionMark = value.indexOf('?');
  const pathname = questionMark === -1 ? value : value.slice(0, questionMark);
  const query = questionMark === -1 ? '' : value.slice(questionMark + 1);

  if (!PATH_PATTERN.test(pathname)) return null;
  if (query && !QUERY_PATTERN.test(query)) return null;
  if (pathname.includes('//')) return null;

  const segments = pathname.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;

  const lowerPath = pathname.toLowerCase();
  if (lowerPath === '/api' || lowerPath.startsWith('/api/')) return null;
  if (AUTH_LOOP_PATHS.has(lowerPath)) return null;
  if (lowerPath.startsWith('/reset-password')) return null;

  return value;
};

export const normalizeSsoRedirect = (raw: string | undefined | null): string =>
  validateRedirectPath(raw) ?? DEFAULT_SSO_REDIRECT;

const getBasePath = (): string => {
  const base = config.app.basePath || '/';
  return base.endsWith('/') ? base : `${base}/`;
};

/**
 * Builds the absolute URL for a validated SPA-relative path, verifying that the
 * result stays on the configured origin and under APP_BASE_PATH.
 */
export const buildSsoRedirectUrl = (path: string): string => {
  const validated = validateRedirectPath(path) ?? DEFAULT_SSO_REDIRECT;
  const basePath = getBasePath();
  const publicUrl = config.app.publicUrl;
  if (!publicUrl) {
    return `${basePath}${validated.replace(/^\//, '')}`;
  }

  const base = new URL(publicUrl);
  const relative = `${basePath}${validated.replace(/^\//, '')}`;
  const target = new URL(relative, base.origin);

  if (target.origin !== base.origin) {
    throw new Error('SSO redirect escaped the configured application origin');
  }
  if (!target.pathname.startsWith(basePath)) {
    throw new Error('SSO redirect escaped the configured application base path');
  }

  return `${target.pathname}${target.search}`;
};

export const buildSsoErrorRedirectUrl = (code: string): string => {
  const safeCode = /^SSO_[A-Z_]+$/.test(code) ? code : 'SSO_IDP_ERROR';
  const basePath = getBasePath();
  const publicUrl = config.app.publicUrl;
  if (!publicUrl) {
    return `${basePath}login?sso_error=${safeCode}`;
  }

  const base = new URL(publicUrl);
  return `${base.origin}${basePath}login?sso_error=${safeCode}`;
};
