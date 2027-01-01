import crypto from 'node:crypto';

import type { Application } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type * as ConstantsModule from '../../integration/constants.js';
import type * as TokenModule from '../../integration/crypto.js';

let app: Application;
let prisma: PrismaClient;
let tokenModule: TokenModule;
let constants: ConstantsModule;
let teamId: string;
let otherTeamId = '';
let credentialId: string;
let readOnlyCredentialId = '';
let otherCredentialId = '';
let token: string;
let readOnlyToken: string;
let otherToken: string;
let noGoalToken: string;
let goalId: string;
let pbiId: string;
let humanUserId = '';
let impedimentResourceId = '';

const ids: { teams: string[]; credentials: string[] } = { teams: [], credentials: [] };

const createToken = () => tokenModule.createIntegrationToken();

describe('Integration API', () => {
  beforeAll(async () => {
    process.env.INTEGRATION_API_ENABLED = 'true';
    process.env.INTEGRATION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64url');
    process.env.INTEGRATION_WEBHOOK_ALLOWED_HOSTS = 'hooks.example.com';
    process.env.INTEGRATION_RATE_LIMIT_READ_PER_MIN = '1000';
    process.env.INTEGRATION_RATE_LIMIT_WRITE_PER_MIN = '1000';

    const [appModule, prismaModule, uuidModule, tokens, constantsModule] = await Promise.all([
      import('../../app.js'),
      import('../../utils/prisma.js'),
      import('../../utils/uuid.js'),
      import('../../integration/crypto.js'),
      import('../../integration/constants.js'),
    ]);
    app = appModule.default;
    prisma = prismaModule.default;
    tokenModule = tokens;
    constants = constantsModule;

    const makeTeam = async (name: string) => {
      const id = uuidModule.generateUUIDv7();
      await prisma.team.create({ data: { id, name } });
      ids.teams.push(id);
      return id;
    };
    teamId = await makeTeam(`Integration A ${Date.now()}`);
    otherTeamId = await makeTeam(`Integration B ${Date.now()}`);
    const noGoalTeamId = await makeTeam(`Integration C ${Date.now()}`);

    goalId = uuidModule.generateUUIDv7();
    await prisma.productGoal.create({
      data: {
        id: goalId,
        teamId,
        title: 'Active goal',
        status: 'ACTIVE',
      },
    });

    const makeCredential = async (boundTeamId: string, scopes: ConstantsModule.ApiScope[]) => {
      const generated = createToken();
      const id = uuidModule.generateUUIDv7();
      await prisma.integrationCredential.create({
        data: {
          id,
          teamId: boundTeamId,
          name: 'Test n8n',
          keyId: generated.keyId,
          secretHash: generated.secretHash,
          scopes: scopes.map((scope) => constants.SCOPE_MAP[scope]),
          createdBy: 'integration-test',
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      ids.credentials.push(id);
      return { id, token: generated.token };
    };

    const full = await makeCredential(teamId, [
      'backlog:read',
      'backlog:write',
      'backlog:sizing:write',
      'sprints:read',
      'sprints:write',
      'sprint_backlog:write',
      'tasks:write',
      'impediments:read',
      'impediments:write',
      'goals:read',
    ]);
    credentialId = full.id;
    token = full.token;
    const readOnly = await makeCredential(teamId, ['backlog:read']);
    readOnlyCredentialId = readOnly.id;
    readOnlyToken = readOnly.token;
    const other = await makeCredential(otherTeamId, ['backlog:read']);
    otherCredentialId = other.id;
    otherToken = other.token;
    const noGoal = await makeCredential(noGoalTeamId, ['backlog:read', 'backlog:write']);
    noGoalToken = noGoal.token;
  });

  afterAll(async () => {
    await prisma.integrationOutboxEvent.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.integrationAuditLog.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.integrationCredential.deleteMany({ where: { id: { in: ids.credentials } } });
    if (humanUserId) {
      await prisma.user.deleteMany({ where: { id: humanUserId } });
    }
    await prisma.$disconnect();
  });

  it('rejects cookies on the integration boundary', async () => {
    const response = await request(app)
      .get('/api/v1/integration/team')
      .set('Authorization', `Bearer ${token}`)
      .set('Cookie', 'csrftoken=abc');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_AUTH_CONTEXT');
  });

  it('rejects human tokens and missing credentials generically', async () => {
    const response = await request(app)
      .get('/api/v1/integration/team')
      .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INVALID_CREDENTIAL');
  });

  it('creates a PBI idempotently without CSRF and with an ETag', async () => {
    const key = `create-${Date.now()}`;
    const body = { title: 'Integration PBI', description: 'Created by n8n' };
    const first = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send(body);
    expect(first.status).toBe(201);
    expect(first.headers.etag).toBe('"v1"');
    expect(first.body.data.title).toBe('Integration PBI');
    pbiId = first.body.data.id;

    const replay = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.data.id).toBe(pbiId);

    const reused = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({ title: 'Different' });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const outbox = await prisma.integrationOutboxEvent.count({
      where: { resourceId: pbiId, type: 'backlog_item_created' },
    });
    expect(outbox).toBe(1);
  });

  it('rejects a write without its field scope and records the deterministic failure', async () => {
    const key = `scope-${Date.now()}`;
    const response = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .set('Idempotency-Key', key)
      .send({ title: 'Denied' });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('SCOPE_REQUIRED');

    const replay = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .set('Idempotency-Key', key)
      .send({ title: 'Denied' });
    expect(replay.status).toBe(403);
    expect(replay.headers['idempotent-replayed']).toBe('true');
  });

  it('requires an active Product Goal', async () => {
    const response = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${noGoalToken}`)
      .set('Idempotency-Key', `goal-${Date.now()}`)
      .send({ title: 'No goal' });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('ACTIVE_GOAL_REQUIRED');
  });

  it('does not expose another team resource', async () => {
    const response = await request(app)
      .get(`/api/v1/integration/backlog-items/${pbiId}`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('enforces ETags and advances versions from any writer', async () => {
    const update = await request(app)
      .patch(`/api/v1/integration/backlog-items/${pbiId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `update-${Date.now()}`)
      .set('If-Match', '"v1"')
      .send({ title: 'Updated PBI' });
    expect(update.status).toBe(200);
    expect(update.headers.etag).toBe('"v2"');

    const stale = await request(app)
      .patch(`/api/v1/integration/backlog-items/${pbiId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `stale-${Date.now()}`)
      .set('If-Match', '"v1"')
      .send({ title: 'Stale' });
    expect(stale.status).toBe(412);
    expect(stale.body.error.code).toBe('PRECONDITION_FAILED');

    await prisma.productBacklogItem.update({
      where: { id: pbiId },
      data: { title: 'Human edit' },
    });
    const afterHuman = await prisma.productBacklogItem.findUniqueOrThrow({ where: { id: pbiId } });
    expect(afterHuman.version).toBe(3);
  });

  it('creates an impediment attributed to the integration credential', async () => {
    const response = await request(app)
      .post('/api/v1/integration/impediments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `incident-${Date.now()}`)
      .send({ title: 'CI blocked', description: 'Build pipeline failed' });
    expect(response.status).toBe(201);
    expect(response.body.data.reportedBy).toMatchObject({
      type: 'integration',
      name: 'Test n8n',
    });

    const stored = await prisma.impediment.findUniqueOrThrow({
      where: { id: response.body.data.id },
    });
    expect(stored.reportedById).toBeNull();
    expect(stored.reportedByIntegrationId).toBe(credentialId);
  });

  it('has no write handlers for read-only areas', async () => {
    const response = await request(app)
      .post('/api/v1/integration/increments')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(response.status).toBe(404);
    const withKey = await request(app)
      .post('/api/v1/integration/increments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `readonly-${Date.now()}`)
      .send({});
    expect(withKey.status).toBe(404);
  });

  it('emits outbox events for human service writes', async () => {
    const [{ default: prismaModule }, { impedimentService }, { generateUUIDv7 }] =
      await Promise.all([
        import('../../utils/prisma.js'),
        import('../../services/impediment.service.js'),
        import('../../utils/uuid.js'),
      ]);
    humanUserId = generateUUIDv7();
    await prismaModule.user.create({
      data: {
        id: humanUserId,
        email: `human-${Date.now()}@example.com`,
        password: 'not-used',
        firstName: 'Human',
        lastName: 'Reporter',
      },
    });
    await prismaModule.teamMember.create({
      data: { id: generateUUIDv7(), teamId, userId: humanUserId, role: 'SCRUM_MASTER' },
    });

    const created = await impedimentService.createImpediment(humanUserId, {
      teamId,
      title: 'Human-reported blocker',
      description: 'A human reported this',
    });
    impedimentResourceId = created.id;

    const event = await prisma.integrationOutboxEvent.findFirst({
      where: { teamId, type: 'impediment_created', resourceId: created.id },
    });
    expect(event?.actorType).toBe('USER');
    expect(event?.actorId).toBe(humanUserId);
  });

  it('fans out, signs, retries, and delivers webhook events', async () => {
    const [worker, { generateUUIDv7 }, { newWebhookSecret, verifyHmacSignature }] =
      await Promise.all([
        import('../../integration/webhooks/worker.js'),
        import('../../utils/uuid.js'),
        import('../../integration/crypto.js'),
      ]);

    const subscriptionId = generateUUIDv7();
    const secret = newWebhookSecret();
    await prisma.integrationWebhookSubscription.create({
      data: {
        id: subscriptionId,
        credentialId,
        teamId,
        endpointUrl: 'https://hooks.example.com/webhook',
        eventTypes: ['impediment_created'],
        secretCiphertext: worker.encryptWebhookSecret(subscriptionId, secret),
      },
    });

    const eventId = `evt_${generateUUIDv7()}`;
    await prisma.integrationOutboxEvent.create({
      data: {
        id: eventId,
        teamId,
        type: 'impediment_created',
        resourceType: 'impediment',
        resourceId: impedimentResourceId || generateUUIDv7(),
        resourceVersion: 1,
        actorType: 'INTEGRATION',
        actorId: credentialId,
        payload: { changedFields: ['created'] },
      },
    });

    await worker.fanOutOutboxEvents(100);
    const createdDelivery = await prisma.integrationWebhookDelivery.findUnique({
      where: { eventId_subscriptionId: { eventId, subscriptionId } },
    });
    expect(createdDelivery?.status).toBe('PENDING');

    const failed = await worker.deliverPendingWebhooks(100, {
      send: async () => ({ statusCode: 503 }),
    });
    expect(failed).toBeGreaterThanOrEqual(1);
    const afterRetry = await prisma.integrationWebhookDelivery.findUniqueOrThrow({
      where: { id: createdDelivery?.id ?? '' },
    });
    expect(afterRetry.status).toBe('RETRY');
    expect(afterRetry.attemptCount).toBe(1);
    expect(afterRetry.lastStatusCode).toBe(503);

    await prisma.integrationWebhookDelivery.update({
      where: { id: afterRetry.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });

    let captured: { headers: Record<string, string>; body: string } | undefined;
    await worker.deliverPendingWebhooks(100, {
      send: async (options) => {
        if (options.headers['X-Scrumooth-Event-Id'] === eventId) {
          captured = { headers: options.headers, body: options.body };
        }
        return { statusCode: 200 };
      },
    });

    const delivered = await prisma.integrationWebhookDelivery.findUniqueOrThrow({
      where: { id: afterRetry.id },
    });
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.attemptCount).toBe(2);
    expect(captured).toBeDefined();
    if (captured) {
      const timestamp = Number(captured.headers['X-Scrumooth-Timestamp']);
      const signature = captured.headers['X-Scrumooth-Signature'] ?? '';
      expect(
        verifyHmacSignature(secret, timestamp, captured.body, signature.split(',')[0] ?? ''),
      ).toBe(true);
      expect(JSON.parse(captured.body)).toMatchObject({
        id: eventId,
        type: 'impediment.created',
        actor: { type: 'INTEGRATION', id: credentialId },
      });
    }
  });

  it('bumps Sprint.version when plan children change and enforces one reporter', async () => {
    const [{ generateUUIDv7 }] = await Promise.all([import('../../utils/uuid.js')]);

    const sprint = await prisma.sprint.create({
      data: {
        id: generateUUIDv7(),
        teamId,
        name: `Trigger sprint ${Date.now()}`,
        startDate: new Date(),
        endDate: new Date(Date.now() + 86400000 * 7),
        status: 'PLANNED',
      },
    });
    expect(sprint.version).toBe(1);

    await prisma.sprintBacklogItem.create({
      data: { id: generateUUIDv7(), sprintId: sprint.id, pbiId },
    });
    const afterItem = await prisma.sprint.findUniqueOrThrow({ where: { id: sprint.id } });
    expect(afterItem.version).toBe(2);

    const task = await prisma.task.create({
      data: { id: generateUUIDv7(), sprintId: sprint.id, pbiId, title: 'Trigger task' },
    });
    const afterTask = await prisma.sprint.findUniqueOrThrow({ where: { id: sprint.id } });
    expect(afterTask.version).toBe(afterItem.version + 1);
    expect(task.version).toBe(1);

    await prisma.task.update({ where: { id: task.id }, data: { title: 'Renamed' } });
    const afterTaskUpdate = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(afterTaskUpdate.version).toBe(2);
    const afterTaskBump = await prisma.sprint.findUniqueOrThrow({ where: { id: sprint.id } });
    expect(afterTaskBump.version).toBe(afterTask.version + 1);

    const integrationImpediment = await prisma.impediment.findFirstOrThrow({
      where: { teamId, reportedByIntegrationId: credentialId },
    });
    await expect(
      prisma.impediment.update({
        where: { id: integrationImpediment.id },
        data: { reportedById: humanUserId },
      }),
    ).rejects.toThrow();
  });
});

void readOnlyCredentialId;
void otherCredentialId;
void otherTeamId;
