import crypto from 'node:crypto';

import type { Application } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type * as ConstantsModule from '../../integration/constants.js';
import type * as CryptoModule from '../../integration/crypto.js';

let app: Application;
let prisma: PrismaClient;
let tokenModule: typeof CryptoModule;
let constants: typeof ConstantsModule;

let teamId: string;
let goalId: string;
let userId: string;
let credentialId: string;
let sprintId: string;
let pbiId: string;
let taskId: string;
let impedimentId: string;
let incrementId: string;
let reviewId: string;
let retroId: string;
let token: string;

const ids: { teams: string[]; credentials: string[] } = { teams: [], credentials: [] };
const generateUUID = (): string => crypto.randomUUID();

describe('Integration API read endpoints', () => {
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
    const { generateUUIDv7 } = uuidModule;

    teamId = generateUUIDv7();
    await prisma.team.create({ data: { id: teamId, name: `Integration reads ${Date.now()}` } });
    ids.teams.push(teamId);

    goalId = generateUUIDv7();
    await prisma.productGoal.create({
      data: { id: goalId, teamId, title: 'Reads goal', status: 'ACTIVE' },
    });

    userId = generateUUIDv7();
    await prisma.user.create({
      data: {
        id: userId,
        email: `reads-human-${Date.now()}@example.com`,
        password: 'not-used',
        firstName: 'Reads',
        lastName: 'Human',
      },
    });
    await prisma.teamMember.create({
      data: { id: generateUUIDv7(), teamId, userId, role: 'SCRUM_MASTER' },
    });

    const generated = tokenModule.createIntegrationToken();
    credentialId = generateUUIDv7();
    await prisma.integrationCredential.create({
      data: {
        id: credentialId,
        teamId,
        name: 'Reads n8n',
        keyId: generated.keyId,
        secretHash: generated.secretHash,
        scopes: constants.ALL_SCOPES.filter((scope) => scope.endsWith(':read')).map(
          (scope) => constants.SCOPE_MAP[scope],
        ),
        createdBy: 'integration-test',
        expiresAt: new Date(Date.now() + 86400000),
      },
    });
    ids.credentials.push(credentialId);
    token = generated.token;

    sprintId = generateUUIDv7();
    await prisma.sprint.create({
      data: {
        id: sprintId,
        teamId,
        goalId,
        name: 'Reads sprint',
        startDate: new Date(Date.now() + 86400000),
        endDate: new Date(Date.now() + 8 * 86400000),
        status: 'PLANNED',
      },
    });

    pbiId = generateUUIDv7();
    await prisma.productBacklogItem.create({
      data: {
        id: pbiId,
        teamId,
        goalId,
        title: 'Readable PBI',
        status: 'READY',
        priority: 'MUST_HAVE',
        rank: 1,
      },
    });
    await prisma.sprintBacklogItem.create({
      data: { id: generateUUIDv7(), sprintId, pbiId },
    });
    taskId = generateUUIDv7();
    await prisma.task.create({
      data: {
        id: taskId,
        sprintId,
        pbiId,
        title: 'Readable task',
        status: 'TODO',
      },
    });
    impedimentId = generateUUIDv7();
    await prisma.impediment.create({
      data: {
        id: impedimentId,
        teamId,
        sprintId,
        title: 'Readable impediment',
        description: 'CI is down',
        status: 'OPEN',
        priority: 'CRITICAL',
        reportedById: userId,
      },
    });
    incrementId = generateUUIDv7();
    await prisma.increment.create({
      data: { id: incrementId, teamId, sprintId, name: 'Readable increment', status: 'DRAFT' },
    });
    reviewId = generateUUIDv7();
    await prisma.sprintReview.create({
      data: {
        id: reviewId,
        teamId,
        sprintId,
        incrementId,
        reviewDate: new Date(),
        summary: 'Reviewed',
      },
    });
    retroId = generateUUIDv7();
    await prisma.sprintRetrospective.create({
      data: {
        id: retroId,
        teamId,
        sprintId,
        retroDate: new Date(),
        facilitatorId: userId,
        summary: 'Retrospected',
      },
    });
  });

  afterAll(async () => {
    await prisma.integrationOutboxEvent.deleteMany({ where: { teamId } });
    await prisma.integrationAuditLog.deleteMany({ where: { teamId } });
    await prisma.integrationIdempotencyRecord.deleteMany({ where: { credentialId } });
    await prisma.integrationRateWindow.deleteMany({ where: { credentialId } });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.integrationCredential.deleteMany({ where: { id: { in: ids.credentials } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  const get = (path: string, bearer = token) =>
    request(app).get(path).set('Authorization', `Bearer ${bearer}`);

  it('lists and fetches backlog items with filters, cursors and 404s', async () => {
    const listed = await get(
      `/api/v1/integration/backlog-items?limit=1&status=READY&goalId=${goalId}`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.data.items.map((item: { id: string }) => item.id)).toContain(pbiId);

    const cursor = listed.body.data.nextCursor;
    if (cursor) {
      const next = await get(
        `/api/v1/integration/backlog-items?cursor=${encodeURIComponent(cursor)}`,
      );
      expect(next.status).toBe(200);
    }
    const detail = await get(`/api/v1/integration/backlog-items/${pbiId}`);
    expect(detail.status).toBe(200);
    expect(detail.headers.etag).toMatch(/^"v\d+"$/);
    expect((await get(`/api/v1/integration/backlog-items/${generateUUID()}`)).status).toBe(404);
    expect((await get('/api/v1/integration/backlog-items/not-a-uuid')).status).toBe(404);
    expect((await get('/api/v1/integration/backlog-items?limit=101')).status).toBe(400);
    expect((await get('/api/v1/integration/backlog-items?cursor=invalid')).status).toBe(400);
  });

  it('lists and fetches sprints, sprint backlog and tasks including missing resources', async () => {
    const sprints = await get(
      '/api/v1/integration/sprints?status=PLANNED&updatedSince=2020-01-01T00:00:00.000Z',
    );
    expect(sprints.status).toBe(200);
    expect(sprints.body.data.items.map((item: { id: string }) => item.id)).toContain(sprintId);

    const sprint = await get(`/api/v1/integration/sprints/${sprintId}`);
    expect(sprint.status).toBe(200);
    expect(sprint.headers.etag).toMatch(/^"v\d+"$/);
    expect((await get(`/api/v1/integration/sprints/${generateUUID()}`)).status).toBe(404);

    const backlog = await get(`/api/v1/integration/sprints/${sprintId}/backlog`);
    expect(backlog.status).toBe(200);
    expect(backlog.body.data.items.map((item: { id: string }) => item.id)).toEqual([pbiId]);
    expect(backlog.body.data.tasks.map((task: { id: string }) => task.id)).toEqual([taskId]);
    expect((await get(`/api/v1/integration/sprints/${generateUUID()}/backlog`)).status).toBe(404);

    const tasks = await get(`/api/v1/integration/sprints/${sprintId}/tasks`);
    expect(tasks.status).toBe(200);
    expect(tasks.body.data.items.map((task: { id: string }) => task.id)).toEqual([taskId]);
    expect((await get(`/api/v1/integration/sprints/${generateUUID()}/tasks`)).status).toBe(404);
  });

  it('lists and fetches impediments with filters and reporter DTO branches', async () => {
    const listed = await get(
      `/api/v1/integration/impediments?status=OPEN&priority=CRITICAL&sprintId=${sprintId}`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.data.items[0].reportedBy).toEqual({
      type: 'user',
      id: userId,
      name: 'Reads Human',
    });
    const detail = await get(`/api/v1/integration/impediments/${impedimentId}`);
    expect(detail.status).toBe(200);
    expect(detail.headers.etag).toMatch(/^"v\d+"$/);
    expect((await get(`/api/v1/integration/impediments/${generateUUID()}`)).status).toBe(404);

    await prisma.impediment.update({
      where: { id: impedimentId },
      data: { reportedById: null, reportedByIntegrationId: credentialId },
    });
    const integrationReporter = await get(`/api/v1/integration/impediments/${impedimentId}`);
    expect(integrationReporter.body.data.reportedBy).toEqual({
      type: 'integration',
      id: credentialId,
      name: 'Reads n8n',
    });
  });

  it('reads increments, goals, reviews and retrospectives with filters and 404s', async () => {
    expect(
      (await get(`/api/v1/integration/increments?sprintId=${sprintId}&status=DRAFT`)).status,
    ).toBe(200);
    expect((await get(`/api/v1/integration/increments/${incrementId}`)).status).toBe(200);
    expect((await get(`/api/v1/integration/increments/${generateUUID()}`)).status).toBe(404);

    expect((await get('/api/v1/integration/goals?status=ACTIVE')).status).toBe(200);
    expect((await get(`/api/v1/integration/goals/${goalId}`)).status).toBe(200);
    expect((await get(`/api/v1/integration/goals/${generateUUID()}`)).status).toBe(404);

    expect((await get(`/api/v1/integration/sprint-reviews?sprintId=${sprintId}`)).status).toBe(200);
    expect((await get(`/api/v1/integration/sprint-reviews/${reviewId}`)).status).toBe(200);
    expect((await get(`/api/v1/integration/sprint-reviews/${generateUUID()}`)).status).toBe(404);

    expect((await get(`/api/v1/integration/retrospectives?sprintId=${sprintId}`)).status).toBe(200);
    expect((await get(`/api/v1/integration/retrospectives/${retroId}`)).status).toBe(200);
    expect((await get(`/api/v1/integration/retrospectives/${generateUUID()}`)).status).toBe(404);
  });

  it('reads team details and members with email scope gating', async () => {
    const team = await get('/api/v1/integration/team');
    expect(team.status).toBe(200);
    expect(team.body.data.activeProductGoal.id).toBe(goalId);

    const members = await get('/api/v1/integration/team/members');
    expect(members.status).toBe(200);
    expect(members.body.data.items[0].user.email).toBeUndefined();
    const withEmail = await get('/api/v1/integration/team/members?include=email');
    expect(withEmail.status).toBe(200);
    expect(withEmail.body.data.items[0].user.email).toBeDefined();
    expect((await get('/api/v1/integration/team/members?include=invalid')).status).toBe(400);
  });

  it('exposes all four report endpoints behind reports:read', async () => {
    for (const path of ['velocity', 'sprint-history', 'metrics', 'insights']) {
      const response = await get(`/api/v1/integration/reports/${path}`);
      expect(response.status, `${path}: ${JSON.stringify(response.body)}`).toBe(200);
      expect(response.body.success).toBe(true);
    }
  });
});
