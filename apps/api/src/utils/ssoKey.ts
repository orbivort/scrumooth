import crypto from 'node:crypto';

/**
 * Decodes a configured SSO state encryption key.
 *
 * Accepts hex (64+ characters), base64url, or base64 material that decodes to
 * at least 32 bytes. Returns null for malformed or short values; callers must
 * not echo the value in error messages.
 */
export const decodeSsoStateKey = (value: string): Buffer | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^[0-9a-fA-F]+$/.test(trimmed)) {
    if (trimmed.length % 2 !== 0) return null;
    const key = Buffer.from(trimmed, 'hex');
    return key.length >= 32 ? key : null;
  }

  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    const key = Buffer.from(trimmed, 'base64url');
    return key.length >= 32 ? key : null;
  }

  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    const key = Buffer.from(trimmed, 'base64');
    return key.length >= 32 ? key : null;
  }

  return null;
};

/**
 * Derives the SSO state encryption key from the JWT secret with explicit
 * domain separation. Rotating either secret invalidates in-flight login states.
 */
export const deriveSsoStateKey = (jwtSecret: string): Buffer =>
  Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(jwtSecret, 'utf8'),
      Buffer.from('scrumooth-sso-state', 'utf8'),
      Buffer.from('v1', 'utf8'),
      32,
    ),
  );

export const resolveSsoStateKey = (configuredKey: string, jwtSecret: string): Buffer => {
  const configured = configuredKey ? decodeSsoStateKey(configuredKey) : null;
  return configured ?? deriveSsoStateKey(jwtSecret);
};
