import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IntegrationScope } from '../../../generated/prisma/client.js';

const mocks = vi.hoisted(() => ({
  $disconnect: vi.fn(),
  $transaction: vi.fn(),
  auditLogCreate: vi.fn(),
  credentialCreate: vi.fn(),
  credentialUpdate: vi.fn(),
  credentialFindUnique: vi.fn(),
  credentialFindMany: vi.fn(),
  subscriptionCreate: vi.fn(),
  subscriptionUpdate: vi.fn(),
  subscriptionUpdateMany: vi.fn(),
  subscriptionFindUnique: vi.fn(),
  subscriptionFindMany: vi.fn(),
  deliveryFindUnique: vi.fn(),
  deliveryFindMany: vi.fn(),
  deliveryUpdate: vi.fn(),
  teamFindUnique: vi.fn(),
}));

vi.mock('../../../utils/prisma.js', () => ({
  default: {
    $disconnect: mocks.$disconnect,
    $transaction: mocks.$transaction,
    integrationAuditLog: { create: mocks.auditLogCreate },
    integrationCredential: {
      create: mocks.credentialCreate,
      update: mocks.credentialUpdate,
      findUnique: mocks.credentialFindUnique,
      findMany: mocks.credentialFindMany,
    },
    integrationWebhookSubscription: {
      create: mocks.subscriptionCreate,
      update: mocks.subscriptionUpdate,
      updateMany: mocks.subscriptionUpdateMany,
      findUnique: mocks.subscriptionFindUnique,
      findMany: mocks.subscriptionFindMany,
    },
    integrationWebhookDelivery: {
      findUnique: mocks.deliveryFindUnique,
      findMany: mocks.deliveryFindMany,
      update: mocks.deliveryUpdate,
    },
    team: { findUnique: mocks.teamFindUnique },
  },
}));

const UUID = '018f0000-0000-7000-8000-000000000001';
const key = 'a'.repeat(64);

const runCli = async (
  args: string[],
): Promise<{ stdout: string; errors: string[]; exitCode: number }> => {
  const stdoutChunks: string[] = [];
  const errors: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    errors.push(parts.map(String).join(' '));
  });

  mocks.$disconnect.mockClear();
  vi.resetModules();
  process.argv = ['node', 'integration', ...args];
  await import('../../../cli/integration.js');
  await vi.waitFor(() => expect(mocks.$disconnect).toHaveBeenCalled());

  const stdout = stdoutChunks
    .join('')
    .split('\n')
    .filter((line) => !line.startsWith('◇'))
    .join('\n')
    .trim();
  return {
    stdout,
    errors: errors.filter((line) => !line.startsWith('◇')),
    exitCode: process.exitCode ?? 0,
  };
};

interface CliOutput {
  id?: string;
  previousId?: string;
  teamId?: string;
  name?: string;
  scopes?: string[];
  token?: string;
  expiresAt?: string;
  previousExpiresAt?: string;
  revokedAt?: string;
  disabledAt?: string;
  secret?: string;
  endpointUrl?: string;
  eventTypes?: string[];
  status?: string;
}

const jsonOutput = <T = CliOutput>(result: { stdout: string }): T =>
  JSON.parse(result.stdout.trim() || '{}') as T;

describe('integration CLI', () => {
  const originalArgv = process.argv;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.INTEGRATION_API_ENABLED = 'true';
    process.env.INTEGRATION_ENCRYPTION_KEY = key;
    process.env.INTEGRATION_WEBHOOK_ALLOWED_HOSTS = 'hooks.example.com';
    process.exitCode = 0;
    vi.clearAllMocks();
    mocks.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        integrationAuditLog: { create: mocks.auditLogCreate },
        integrationCredential: { create: mocks.credentialCreate, update: mocks.credentialUpdate },
        integrationWebhookSubscription: {
          create: mocks.subscriptionCreate,
          update: mocks.subscriptionUpdate,
          updateMany: mocks.subscriptionUpdateMany,
        },
      }),
    );
    mocks.auditLogCreate.mockResolvedValue({});
    mocks.teamFindUnique.mockResolvedValue({ id: UUID });
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = 0;
    process.env = { ...originalEnv };
  });

  it('creates a credential with deduplicated scopes, custom operator and expiry', async () => {
    const result = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      ' backlog:read , backlog:read , sprints:read ',
      '--expires-in',
      '30d',
      '--operator',
      'admin@example.com',
      'ignored-positional',
    ]);
    const output = jsonOutput(result);
    expect(result.errors).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(output.token).toMatch(/^scrum_int_/);
    expect(output.scopes).toEqual(['backlog:read', 'sprints:read']);
    expect(mocks.credentialCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        teamId: UUID,
        name: 'n8n',
        keyId: expect.any(String),
        secretHash: expect.any(String),
        scopes: [IntegrationScope.backlog_read, IntegrationScope.sprints_read],
        createdBy: 'admin@example.com',
      }),
    });
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        operation: 'credential.create',
        resourceType: 'credential',
        resourceId: output.id,
      }),
    });
  });

  it('rejects invalid credential create inputs and a missing team', async () => {
    const missingFlag = await runCli(['credential', 'create', '--team', UUID]);
    expect(missingFlag.errors[0]).toContain('--name is required');
    expect(missingFlag.exitCode).toBe(1);

    const badScope = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      'unknown:scope',
    ]);
    expect(badScope.errors[0]).toBe('Unknown integration scope');

    const emptyScopes = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      ' , ',
    ]);
    expect(emptyScopes.errors[0]).toBe('At least one scope is required');

    const conflict = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      'backlog:priority:write,tasks:write',
    ]);
    expect(conflict.errors[0]).toContain('cannot combine Product Owner and Developer');

    const badExpiry = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      'backlog:read',
      '--expires-in',
      '30',
    ]);
    expect(badExpiry.errors[0]).toContain('must use the form 30d');

    const tooLong = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      'backlog:read',
      '--expires-in',
      '91d',
    ]);
    expect(tooLong.errors[0]).toContain('between 1 and 90 days');

    mocks.teamFindUnique.mockResolvedValueOnce(null);
    const noTeam = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      'backlog:read',
    ]);
    expect(noTeam.errors[0]).toBe('Team not found');
  });

  it('lists credentials filtered by team or across all teams', async () => {
    mocks.credentialFindMany.mockResolvedValue([
      {
        id: UUID,
        teamId: UUID,
        name: 'n8n',
        keyId: 'key',
        scopes: [IntegrationScope.backlog_read],
        createdAt: new Date('2027-01-01'),
        expiresAt: new Date('2027-02-01'),
        revokedAt: null,
        disabledAt: null,
        lastUsedAt: null,
      },
    ]);
    const all = await runCli(['credential', 'list']);
    expect(mocks.credentialFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
    type Row = { id: string; scopes: string[] };
    expect(jsonOutput<Row[]>(all)[0].scopes).toEqual(['backlog:read']);

    const filtered = await runCli(['credential', 'list', '--team', UUID]);
    expect(mocks.credentialFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { teamId: UUID } }),
    );
    expect(filtered.errors).toEqual([]);
  });

  it('rotates an active credential and transfers subscriptions', async () => {
    const oldExpiry = new Date('2027-06-01T00:00:00.000Z');
    mocks.credentialFindUnique.mockResolvedValue({
      id: UUID,
      teamId: UUID,
      name: 'n8n',
      scopes: [IntegrationScope.backlog_read],
      expiresAt: oldExpiry,
      revokedAt: null,
      disabledAt: null,
      subscriptions: [],
    });
    const result = await runCli([
      'credential',
      'rotate',
      '--id',
      UUID,
      '--overlap-hours',
      '12',
      '--expires-in',
      '60d',
    ]);
    const output = jsonOutput(result);
    expect(output.previousId).toBe(UUID);
    expect(output.token).toMatch(/^scrum_int_/);
    expect(new Date(output.previousExpiresAt).getTime()).toBeLessThan(oldExpiry.getTime());
    expect(mocks.subscriptionUpdateMany).toHaveBeenCalledWith({
      where: { credentialId: UUID },
      data: { credentialId: output.id },
    });
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(2);

    mocks.auditLogCreate.mockClear();
    mocks.credentialFindUnique.mockResolvedValueOnce(null);
    expect((await runCli(['credential', 'rotate', '--id', UUID])).errors[0]).toBe(
      'Credential not found',
    );
    mocks.credentialFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      revokedAt: new Date(),
      disabledAt: null,
    });
    expect((await runCli(['credential', 'rotate', '--id', UUID])).errors[0]).toBe(
      'Credential is not active',
    );
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('revokes a credential and disables its subscriptions idempotently', async () => {
    mocks.credentialFindUnique.mockResolvedValue({ id: UUID, teamId: UUID, revokedAt: null });
    const first = await runCli(['credential', 'revoke', '--id', UUID]);
    expect(jsonOutput(first).id).toBe(UUID);
    expect(mocks.subscriptionUpdateMany).toHaveBeenCalledWith({
      where: { credentialId: UUID, disabledAt: null },
      data: { disabledAt: expect.any(Date) },
    });

    const already = new Date('2027-01-01T00:00:00.000Z');
    mocks.credentialFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      revokedAt: already,
    });
    expect(jsonOutput(await runCli(['credential', 'revoke', '--id', UUID])).revokedAt).toBe(
      already.toISOString(),
    );
    mocks.credentialFindUnique.mockResolvedValueOnce(null);
    expect((await runCli(['credential', 'revoke', '--id', UUID])).errors[0]).toBe(
      'Credential not found',
    );
  });

  it('creates a subscription with an encrypted webhook secret after validating scope and URL', async () => {
    mocks.credentialFindUnique.mockResolvedValue({
      id: UUID,
      teamId: UUID,
      name: 'n8n',
      scopes: [IntegrationScope.backlog_read],
      revokedAt: null,
      disabledAt: null,
      expiresAt: new Date('2027-12-01T00:00:00.000Z'),
    });
    const result = await runCli([
      'subscription',
      'create',
      '--credential',
      UUID,
      '--url',
      'https://hooks.example.com/n8n',
      '--events',
      'backlog.item.created',
    ]);
    const output = jsonOutput(result);
    expect(output.eventTypes).toEqual(['backlog.item.created']);
    expect(output.secret).toHaveLength(43);
    expect(output.endpointUrl).toBe('https://hooks.example.com/n8n');
    expect(mocks.subscriptionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: output.id,
        credentialId: UUID,
        eventTypes: ['backlog_item_created'],
        secretCiphertext: expect.stringMatching(/^v1:/),
      }),
    });

    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'https://hooks.example.com',
          '--events',
          ' , ',
        ])
      ).errors[0],
    ).toBe('At least one event type is required');
    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'https://hooks.example.com',
          '--events',
          'unknown.event',
        ])
      ).errors[0],
    ).toBe('Unknown event type');
    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'https://evil.example.com',
          '--events',
          'backlog.item.created',
        ])
      ).errors[0],
    ).toContain('not allowlisted');
    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'not-a-url',
          '--events',
          'backlog.item.created',
        ])
      ).errors[0],
    ).toContain('Invalid URL');

    mocks.credentialFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      scopes: [IntegrationScope.backlog_read],
      revokedAt: new Date(),
      disabledAt: null,
      expiresAt: new Date('2027-12-01T00:00:00.000Z'),
    });
    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'https://hooks.example.com',
          '--events',
          'backlog.item.created',
        ])
      ).errors[0],
    ).toBe('Credential is not active');

    mocks.credentialFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      scopes: [IntegrationScope.backlog_read],
      revokedAt: null,
      disabledAt: null,
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'https://hooks.example.com',
          '--events',
          'backlog.item.created',
        ])
      ).errors[0],
    ).toBe('Credential is expired');

    mocks.credentialFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      scopes: [IntegrationScope.backlog_read],
      revokedAt: null,
      disabledAt: null,
      expiresAt: new Date('2027-12-01T00:00:00.000Z'),
    });
    expect(
      (
        await runCli([
          'subscription',
          'create',
          '--credential',
          UUID,
          '--url',
          'https://hooks.example.com',
          '--events',
          'sprint.created',
        ])
      ).errors[0],
    ).toContain('Credential lacks scope sprints:read');
  });

  it('lists, disables, and rotates subscription secrets', async () => {
    mocks.subscriptionFindMany.mockResolvedValue([
      { id: UUID, endpointUrl: 'https://hooks.example.com' },
    ]);
    expect(jsonOutput<Array<{ id: string }>>(await runCli(['subscription', 'list']))[0].id).toBe(
      UUID,
    );

    mocks.subscriptionFindUnique.mockResolvedValue({
      id: UUID,
      teamId: UUID,
      credentialId: UUID,
      disabledAt: null,
      secretCiphertext: 'v1:iv:tag:cipher',
    });
    expect(jsonOutput(await runCli(['subscription', 'disable', '--id', UUID])).id).toBe(UUID);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ operation: 'subscription.disable' }),
      }),
    );

    const rotated = await runCli([
      'subscription',
      'rotate-secret',
      '--id',
      UUID,
      '--overlap-hours',
      '2',
    ]);
    expect(rotated.errors).toEqual([]);
    expect(jsonOutput(rotated).secret).toHaveLength(43);
    expect(mocks.subscriptionUpdate).toHaveBeenCalledWith({
      where: { id: UUID },
      data: expect.objectContaining({
        previousSecretCiphertext: 'v1:iv:tag:cipher',
        secretCiphertext: expect.stringMatching(/^v1:/),
      }),
    });

    const alreadyDisabled = new Date('2027-01-01T00:00:00.000Z');
    mocks.subscriptionFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      credentialId: UUID,
      disabledAt: alreadyDisabled,
      secretCiphertext: 'v1:a',
    });
    expect(jsonOutput(await runCli(['subscription', 'disable', '--id', UUID])).disabledAt).toBe(
      alreadyDisabled.toISOString(),
    );
    mocks.subscriptionFindUnique.mockResolvedValueOnce({
      id: UUID,
      teamId: UUID,
      credentialId: UUID,
      disabledAt: alreadyDisabled,
      secretCiphertext: 'v1:a',
    });
    expect((await runCli(['subscription', 'rotate-secret', '--id', UUID])).errors[0]).toBe(
      'Subscription is disabled',
    );

    mocks.subscriptionFindUnique.mockResolvedValueOnce(null);
    expect((await runCli(['subscription', 'disable', '--id', UUID])).errors[0]).toBe(
      'Subscription not found',
    );
    mocks.subscriptionFindUnique.mockResolvedValueOnce(null);
    expect((await runCli(['subscription', 'rotate-secret', '--id', UUID])).errors[0]).toBe(
      'Subscription not found',
    );
  });

  it('lists deliveries with filters and replays only dead-letter deliveries', async () => {
    mocks.deliveryFindMany.mockResolvedValue([{ id: UUID, status: 'DEAD_LETTER' }]);
    const listed = await runCli(['delivery', 'list', '--subscription', UUID, '--dead-letter']);
    expect(mocks.deliveryFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { subscriptionId: UUID, status: 'DEAD_LETTER' } }),
    );
    type Row = { id: string };
    expect(jsonOutput<Row[]>(listed)[0].id).toBe(UUID);
    expect(jsonOutput<Row[]>(await runCli(['delivery', 'list']))[0].id).toBe(UUID);

    mocks.deliveryFindUnique.mockResolvedValue({ id: UUID, status: 'DEAD_LETTER' });
    expect(jsonOutput(await runCli(['delivery', 'replay', '--id', UUID]))).toEqual({
      id: UUID,
      status: 'PENDING',
    });
    expect(mocks.deliveryUpdate).toHaveBeenCalledWith({
      where: { id: UUID },
      data: expect.objectContaining({ status: 'PENDING', attemptCount: 0, lockedUntil: null }),
    });

    mocks.deliveryFindUnique.mockResolvedValueOnce({ id: UUID, status: 'DELIVERED' });
    expect((await runCli(['delivery', 'replay', '--id', UUID])).errors[0]).toBe(
      'Only dead-letter deliveries can be replayed',
    );
    mocks.deliveryFindUnique.mockResolvedValueOnce(null);
    expect((await runCli(['delivery', 'replay', '--id', UUID])).errors[0]).toBe(
      'Delivery not found',
    );
  });

  it('prints usage for unknown commands and reports unexpected failures', async () => {
    const unknown = await runCli(['unknown', 'action']);
    expect(unknown.errors.join(' ')).toContain('Usage: integration');
    expect(unknown.exitCode).toBe(1);

    mocks.teamFindUnique.mockRejectedValueOnce('string failure');
    const unexpected = await runCli([
      'credential',
      'create',
      '--team',
      UUID,
      '--name',
      'n8n',
      '--scopes',
      'backlog:read',
    ]);
    expect(unexpected.errors[0]).toBe('Integration CLI failed');
    expect(unexpected.exitCode).toBe(1);
  });
});
