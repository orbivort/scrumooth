import { beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../../config/index.js';
import { IntegrationEventType } from '../../../generated/prisma/client.js';
import { auditData, createOutboxEvent, recordUserEvent } from '../../../integration/outbox.js';

const mocks = vi.hoisted(() => ({
  prismaCreate: vi.fn(),
  txCreate: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('../../../utils/prisma.js', () => ({
  default: { integrationOutboxEvent: { create: mocks.prismaCreate } },
}));

vi.mock('../../../utils/logger.js', () => ({ logger: { error: mocks.loggerError } }));

const tx = { integrationOutboxEvent: { create: mocks.txCreate } };

describe('integration outbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.integration.enabled = true;
    mocks.prismaCreate.mockResolvedValue({});
    mocks.txCreate.mockResolvedValue({});
  });

  it('creates outbox events for user and integration actors with defaults', async () => {
    await createOutboxEvent(tx as never, {
      teamId: 'team-1',
      type: IntegrationEventType.backlog_item_created,
      resourceType: 'PBI',
      resourceId: 'pbi-1',
      actor: { kind: 'user', userId: 'user-1' },
    });
    expect(mocks.txCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: expect.stringMatching(/^evt_/),
        actorType: 'USER',
        actorId: 'user-1',
        resourceVersion: null,
        payload: { changedFields: [] },
      }),
    });

    await createOutboxEvent(tx as never, {
      teamId: 'team-1',
      type: IntegrationEventType.sprint_created,
      resourceType: 'SPRINT',
      resourceId: 'sprint-1',
      resourceVersion: 4,
      actor: { kind: 'integration', credentialId: 'cred-1' },
      changedFields: ['name'],
    });
    expect(mocks.txCreate).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        actorType: 'INTEGRATION',
        actorId: 'cred-1',
        resourceVersion: 4,
        payload: { changedFields: ['name'] },
      }),
    });
  });

  it('records user events only when enabled, honoring transaction and swallowing errors', async () => {
    config.integration.enabled = false;
    await recordUserEvent({
      teamId: 'team-1',
      type: IntegrationEventType.task_created,
      resourceType: 'TASK',
      resourceId: 'task-1',
      userId: 'user-1',
    });
    expect(mocks.prismaCreate).not.toHaveBeenCalled();

    config.integration.enabled = true;
    await recordUserEvent({
      teamId: 'team-1',
      type: IntegrationEventType.task_created,
      resourceType: 'TASK',
      resourceId: 'task-1',
      userId: 'user-1',
    });
    expect(mocks.prismaCreate).toHaveBeenCalledTimes(1);

    await recordUserEvent(
      {
        teamId: 'team-1',
        type: IntegrationEventType.task_created,
        resourceType: 'TASK',
        resourceId: 'task-1',
        userId: 'user-1',
        changedFields: ['title'],
      },
      tx as never,
    );
    expect(mocks.txCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ payload: { changedFields: ['title'] } }),
    });

    mocks.prismaCreate.mockRejectedValueOnce(new Error('db down'));
    await expect(
      recordUserEvent({
        teamId: 'team-1',
        type: IntegrationEventType.task_created,
        resourceType: 'TASK',
        resourceId: 'task-1',
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
    expect(mocks.loggerError).toHaveBeenCalledWith('Failed to record integration outbox event', {
      error: 'db down',
      type: IntegrationEventType.task_created,
      resourceId: 'task-1',
    });

    mocks.prismaCreate.mockRejectedValueOnce('string error');
    await expect(
      recordUserEvent({
        teamId: 'team-1',
        type: IntegrationEventType.task_created,
        resourceType: 'TASK',
        resourceId: 'task-1',
        userId: 'user-1',
      }),
    ).resolves.toBeUndefined();
    expect(mocks.loggerError).toHaveBeenLastCalledWith(
      'Failed to record integration outbox event',
      expect.objectContaining({ error: 'string error' }),
    );
  });

  it('builds audit records with null defaults', () => {
    const minimal = auditData({ operation: 'credential.create', outcome: 'SUCCESS' });
    expect(minimal).toEqual({
      id: expect.any(String),
      credentialId: null,
      teamId: null,
      operation: 'credential.create',
      resourceType: null,
      resourceId: null,
      outcome: 'SUCCESS',
      statusCode: null,
      requestId: null,
      idempotencyKey: null,
    });
    expect(
      auditData({
        credentialId: 'cred',
        teamId: 'team',
        operation: 'update_pbi',
        resourceType: 'backlog_item',
        resourceId: 'pbi',
        outcome: 'DENIED',
        statusCode: 422,
        requestId: 'req',
        idempotencyKey: 'key',
      }),
    ).toEqual(
      expect.objectContaining({
        credentialId: 'cred',
        statusCode: 422,
        idempotencyKey: 'key',
      }),
    );
  });
});
