import { describe, expect, it } from 'vitest';

import {
  createIntegrationToken,
  decodeEncryptionKey,
  decryptSecret,
  encryptSecret,
  parseIntegrationToken,
  verifyIntegrationSecret,
  verifyHmacSignature,
  hmacSignature,
} from '../../../integration/crypto.js';
import {
  decodeCursor,
  encodeCursor,
  requireIfMatch,
  etagFor,
} from '../../../integration/helpers.js';
import {
  isPublicAddress,
  resolveWebhookDestination,
  validateWebhookPolicy,
} from '../../../integration/webhooks/ssrf.js';

describe('integration crypto', () => {
  it('generates a scoped token that verifies and rejects a wrong secret', () => {
    const token = createIntegrationToken();
    const parsed = parseIntegrationToken(token.token);
    expect(parsed?.keyId).toBe(token.keyId);
    expect(verifyIntegrationSecret(parsed!.secret, token.secretHash)).toBe(true);
    expect(verifyIntegrationSecret('wrong', token.secretHash)).toBe(false);
  });

  it('encrypts webhook secrets with authenticated context', () => {
    const key = decodeEncryptionKey(Buffer.alloc(32, 7).toString('hex'))!;
    const envelope = encryptSecret('secret', key, 'subscription-a');
    expect(decryptSecret(envelope, key, 'subscription-a')).toBe('secret');
    expect(() => decryptSecret(envelope, key, 'subscription-b')).toThrow();
  });

  it('verifies timestamped HMAC signatures', () => {
    const signature = hmacSignature('secret', 1700000000, '{"id":"evt_1"}');
    expect(verifyHmacSignature('secret', 1700000000, '{"id":"evt_1"}', signature)).toBe(true);
    expect(verifyHmacSignature('secret', 1700000001, '{"id":"evt_1"}', signature)).toBe(false);
  });
});

describe('preconditions and cursors', () => {
  it('requires a strong ETag and preserves the keyset position', () => {
    expect(etagFor(4)).toBe('"v4"');
    expect(requireIfMatch('"v4"')).toBe(4);
    expect(() => requireIfMatch(undefined)).toThrow();
    const cursor = {
      updatedAt: new Date('2027-01-01T00:00:00.000Z'),
      id: '018f0000-0000-7000-8000-000000000001',
    };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(() => decodeCursor('not-a-cursor')).toThrow();
  });
});

describe('webhook destination policy', () => {
  it('blocks private, link-local and transition address ranges', () => {
    expect(isPublicAddress('93.184.216.34')).toBe(true);
    expect(isPublicAddress('127.0.0.1')).toBe(false);
    expect(isPublicAddress('10.0.0.1')).toBe(false);
    expect(isPublicAddress('169.254.169.254')).toBe(false);
    expect(isPublicAddress('::1')).toBe(false);
    expect(isPublicAddress('fe80::1')).toBe(false);
    expect(isPublicAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicAddress('64:ff9b::a00:1')).toBe(false);
  });

  it('requires exact allowlist matching and HTTPS', () => {
    expect(
      validateWebhookPolicy(new URL('https://hooks.example.com/path'), ['hooks.example.com']),
    ).toEqual({ host: 'hooks.example.com', port: '443' });
    expect(() =>
      validateWebhookPolicy(new URL('http://hooks.example.com'), ['hooks.example.com']),
    ).toThrow();
    expect(() =>
      validateWebhookPolicy(new URL('https://evil.example.com'), ['hooks.example.com']),
    ).toThrow();
    const explicit = validateWebhookPolicy(new URL('https://hooks.example.com:8443/path'), [
      'hooks.example.com:8443',
    ]);
    expect(explicit.port).toBe('8443');
  });

  it('rejects if any resolved address is blocked and pins the selected address', async () => {
    await expect(
      resolveWebhookDestination('https://hooks.example.com', ['hooks.example.com'], async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
    ).rejects.toThrow('blocked');
    const destination = await resolveWebhookDestination(
      'https://hooks.example.com/hook',
      ['hooks.example.com'],
      async () => [{ address: '93.184.216.34', family: 4 }],
    );
    expect(destination.address).toBe('93.184.216.34');
  });
});
