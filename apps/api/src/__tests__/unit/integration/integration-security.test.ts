import { describe, expect, it, vi } from 'vitest';

import {
  createIntegrationToken,
  decodeEncryptionKey,
  decryptSecret,
  encryptSecret,
  hashIntegrationSecret,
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
  WebhookDestinationError,
  isPublicAddress,
  resolveWebhookDestination,
  sendWebhookHttp,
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
    expect(verifyHmacSignature('secret', 1700000000, '{"id":"evt_1"}', 'short')).toBe(false);
  });

  it('rejects malformed tokens, keys, hashes and secret envelopes', () => {
    expect(parseIntegrationToken('not-a-token')).toBeNull();
    expect(parseIntegrationToken(`scrum_int_short_${'a'.repeat(43)}`)).toBeNull();
    expect(verifyIntegrationSecret('a', 'bb')).toBe(false);
    expect(hashIntegrationSecret('secret')).toHaveLength(64);

    expect(decodeEncryptionKey('')).toBeNull();
    expect(decodeEncryptionKey('abc')).toBeNull();
    expect(decodeEncryptionKey('a'.repeat(63))).toBeNull();
    expect(decodeEncryptionKey('!'.repeat(44))).toBeNull();
    expect(decodeEncryptionKey('a'.repeat(64))).toHaveLength(32);
    expect(decodeEncryptionKey('g'.repeat(43))).toHaveLength(32);
    expect(decodeEncryptionKey(`${'g'.repeat(43)}=`)).toHaveLength(32);
    expect(decodeEncryptionKey(`${'g'.repeat(42)}==`)).toBeNull();
    expect(decodeEncryptionKey('short')).toBeNull();

    const key = decodeEncryptionKey(Buffer.alloc(32, 7).toString('hex'))!;
    expect(() => decryptSecret('v2:iv:tag:cipher', key, 'sub')).toThrow(
      'Unsupported integration secret envelope',
    );
    expect(() => decryptSecret('v1:only:two', key, 'sub')).toThrow(
      'Unsupported integration secret envelope',
    );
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

  it('rejects malformed, credentialed, and non-allowlisted webhook URLs', async () => {
    expect(() =>
      validateWebhookPolicy(new URL('https://user:pass@hooks.example.com'), ['hooks.example.com']),
    ).toThrow('credentials or a fragment');
    expect(() =>
      validateWebhookPolicy(new URL('https://hooks.example.com#frag'), ['hooks.example.com']),
    ).toThrow('credentials or a fragment');
    expect(() =>
      validateWebhookPolicy(new URL('https://hooks.example.com:8443'), ['hooks.example.com']),
    ).toThrow('not allowlisted');
    expect(() =>
      validateWebhookPolicy(new URL('https://hooks.example.com'), ['hooks.example.com/path']),
    ).toThrow('not allowlisted');
    expect(() =>
      validateWebhookPolicy(new URL('https://hooks.example.com'), ['hooks.example.com?a=1']),
    ).toThrow('not allowlisted');
    expect(() =>
      validateWebhookPolicy(new URL('https://hooks.example.com'), ['user:pass@hooks.example.com']),
    ).toThrow('not allowlisted');
    expect(() =>
      validateWebhookPolicy(new URL('https://hooks.example.com'), ['not a url']),
    ).toThrow('not allowlisted');
    expect(() =>
      validateWebhookPolicy(new URL('https://HOOKS.EXAMPLE.COM'), ['hooks.example.com']),
    ).not.toThrow();
    expect(isPublicAddress('::ffff:7f00:1')).toBe(false);
    expect(isPublicAddress('::ffff:5db8:d822')).toBe(true);
    expect(isPublicAddress('::ffff:not-hex')).toBe(false);
    expect(isPublicAddress('not-an-ip')).toBe(false);
    expect(isPublicAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);

    await expect(resolveWebhookDestination('not a url', ['hooks.example.com'])).rejects.toThrow(
      'Invalid webhook URL',
    );
    await expect(
      resolveWebhookDestination('https://hooks.example.com', ['hooks.example.com'], async () => []),
    ).rejects.toThrow('did not resolve');
  });

  it('pins the validated address and forwards the signed request via the transport', async () => {
    const send = vi.fn(async () => ({ statusCode: 202 }));
    const resolver = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const result = await sendWebhookHttp(
      {
        rawUrl: 'https://hooks.example.com/hook',
        allowedHosts: ['hooks.example.com'],
        body: '{"id":"evt_1"}',
        headers: { 'X-Scrumooth-Signature': 'abc' },
        timeoutMs: 1000,
      },
      { resolver, transport: { send } },
    );
    expect(result).toEqual({ statusCode: 202 });
    expect(resolver).toHaveBeenCalledWith('hooks.example.com');
    expect(send).toHaveBeenCalledWith({
      url: new URL('https://hooks.example.com/hook'),
      address: '93.184.216.34',
      family: 4,
      body: '{"id":"evt_1"}',
      headers: { 'X-Scrumooth-Signature': 'abc' },
      timeoutMs: 1000,
    });
    await expect(
      sendWebhookHttp(
        {
          rawUrl: 'http://hooks.example.com/hook',
          allowedHosts: ['hooks.example.com'],
          body: '{}',
          headers: {},
          timeoutMs: 1000,
        },
        { resolver, transport: { send } },
      ),
    ).rejects.toThrow(WebhookDestinationError);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
