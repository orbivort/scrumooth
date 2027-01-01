import crypto from 'node:crypto';

import type { Application } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

import { GATE_CODES } from '@scrumooth/shared';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type * as ConstantsModule from '../../integration/constants.js';
import type * as CryptoModule from '../../integration/crypto.js';

let app: Application;
let prisma: PrismaClient;
let tokenModule: typeof CryptoModule;
let constants: typeof ConstantsModule;

let teamId: string;
let goalId: string;
let token: string;
let neutralToken: string;
let sizingToken: string;
let priorityToken: string;
let itemsOnlyToken: string;
let tasksOnlyToken: string;
let teamReadToken: string;
let teamEmailToken: string;
let reportsToken: string;
let conflictToken: string;
let expiredToken: string;
let revokedToken: string;
let disabledToken: string;

let humanUserId: string;
let plannedSprintId = '';
let pbiAId = '';
let pbiBId = '';
let pbiCId = '';
let sprintTaskId = '';

const ids: { teams: string[]; credentials: string[] } = { teams: [], credentials: [] };

const day = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * 86400000).toISOString();

describe('Integration API boundaries', () => {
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

    const id = generateUUIDv7();
    await prisma.team.create({ data: { id, name: `Integration boundaries ${Date.now()}` } });
    ids.teams.push(id);
    teamId = id;

    goalId = generateUUIDv7();
    await prisma.productGoal.create({
      data: { id: goalId, teamId, title: 'Boundary goal', status: 'ACTIVE' },
    });

    humanUserId = generateUUIDv7();
    await prisma.user.create({
      data: {
        id: humanUserId,
        email: `boundary-human-${Date.now()}@example.com`,
        password: 'not-used',
        firstName: 'Boundary',
        lastName: 'Human',
      },
    });
    await prisma.teamMember.create({
      data: { id: generateUUIDv7(), teamId, userId: humanUserId, role: 'SCRUM_MASTER' },
    });

    const dodId = generateUUIDv7();
    await prisma.definitionOfDone.create({ data: { id: dodId, teamId } });
    await prisma.doDItem.create({
      data: { id: generateUUIDv7(), dodId, description: 'Reviewed by a peer', order: 0 },
    });

    const makeCredential = async (scopes: ConstantsModule.ApiScope[]) => {
      const generated = tokenModule.createIntegrationToken();
      const credentialId = generateUUIDv7();
      await prisma.integrationCredential.create({
        data: {
          id: credentialId,
          teamId,
          name: 'Boundary n8n',
          keyId: generated.keyId,
          secretHash: generated.secretHash,
          scopes: scopes.map((scope) => constants.SCOPE_MAP[scope]),
          createdBy: 'integration-test',
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      ids.credentials.push(credentialId);
      return generated.token;
    };

    token = await makeCredential([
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
    neutralToken = await makeCredential(['backlog:read', 'backlog:write']);
    sizingToken = await makeCredential(['backlog:read', 'backlog:sizing:write']);
    priorityToken = await makeCredential(['backlog:read', 'backlog:priority:write']);
    itemsOnlyToken = await makeCredential(['sprints:read', 'sprint_backlog:write']);
    tasksOnlyToken = await makeCredential(['sprints:read', 'tasks:write']);
    teamReadToken = await makeCredential(['team:read']);
    teamEmailToken = await makeCredential(['team:read', 'team:email:read']);
    reportsToken = await makeCredential(['reports:read']);
    // Persisted conflict: Product Owner priority together with Developer sizing.
    conflictToken = await makeCredential([
      'backlog:read',
      'backlog:priority:write',
      'backlog:sizing:write',
    ]);

    const expired = tokenModule.createIntegrationToken();
    const expiredId = generateUUIDv7();
    await prisma.integrationCredential.create({
      data: {
        id: expiredId,
        teamId,
        name: 'Expired n8n',
        keyId: expired.keyId,
        secretHash: expired.secretHash,
        scopes: [constants.SCOPE_MAP['backlog:read']],
        createdBy: 'integration-test',
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    ids.credentials.push(expiredId);
    expiredToken = expired.token;

    const revoked = tokenModule.createIntegrationToken();
    const revokedId = generateUUIDv7();
    await prisma.integrationCredential.create({
      data: {
        id: revokedId,
        teamId,
        name: 'Revoked n8n',
        keyId: revoked.keyId,
        secretHash: revoked.secretHash,
        scopes: [constants.SCOPE_MAP['backlog:read']],
        createdBy: 'integration-test',
        expiresAt: new Date(Date.now() + 86400000),
        revokedAt: new Date(),
      },
    });
    ids.credentials.push(revokedId);
    revokedToken = revoked.token;

    const disabled = tokenModule.createIntegrationToken();
    const disabledId = generateUUIDv7();
    await prisma.integrationCredential.create({
      data: {
        id: disabledId,
        teamId,
        name: 'Disabled n8n',
        keyId: disabled.keyId,
        secretHash: disabled.secretHash,
        scopes: [constants.SCOPE_MAP['backlog:read']],
        createdBy: 'integration-test',
        expiresAt: new Date(Date.now() + 86400000),
        disabledAt: new Date(),
      },
    });
    ids.credentials.push(disabledId);
    disabledToken = disabled.token;
  });

  afterAll(async () => {
    await prisma.integrationOutboxEvent.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.integrationAuditLog.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.integrationIdempotencyRecord.deleteMany({
      where: { credentialId: { in: ids.credentials } },
    });
    await prisma.integrationRateWindow.deleteMany({
      where: { credentialId: { in: ids.credentials } },
    });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.integrationCredential.deleteMany({ where: { id: { in: ids.credentials } } });
    if (humanUserId) {
      await prisma.user.deleteMany({ where: { id: humanUserId } });
    }
    await prisma.$disconnect();
  });

  const get = (path: string, bearer: string) =>
    request(app).get(path).set('Authorization', `Bearer ${bearer}`);

  it('fails closed when persisted scopes combine Product Owner and Developer classes', async () => {
    const response = await get('/api/v1/integration/backlog-items', conflictToken);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CREDENTIAL_SCOPE_CONFLICT');
  });

  it('rejects expired, revoked, and team-disabled credentials distinctly', async () => {
    const expired = await get('/api/v1/integration/backlog-items', expiredToken);
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('INVALID_CREDENTIAL');

    const revoked = await get('/api/v1/integration/backlog-items', revokedToken);
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe('INVALID_CREDENTIAL');

    const disabled = await get('/api/v1/integration/backlog-items', disabledToken);
    expect(disabled.status).toBe(403);
    expect(disabled.body.error.code).toBe('TEAM_UNAVAILABLE');
  });

  it('rejects integration tokens on human routes', async () => {
    const response = await get('/api/v1/auth/me', token);
    expect(response.status).toBe(401);
  });

  it('requires valid idempotency keys and ETag preconditions on writes', async () => {
    const missingKey = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'No key' });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const shortKey = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tiny')
      .send({ title: 'Short key' });
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const create = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `precond-create-${Date.now()}`)
      .send({ title: 'Precondition target' });
    expect(create.status).toBe(201);
    const pbiId = create.body.data.id;

    const noMatch = await request(app)
      .patch(`/api/v1/integration/backlog-items/${pbiId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `precond-nomatch-${Date.now()}`)
      .send({ title: 'No If-Match' });
    expect(noMatch.status).toBe(428);
    expect(noMatch.body.error.code).toBe('PRECONDITION_REQUIRED');

    const malformed = await request(app)
      .patch(`/api/v1/integration/backlog-items/${pbiId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `precond-bad-${Date.now()}`)
      .set('If-Match', 'garbage')
      .send({ title: 'Bad If-Match' });
    expect(malformed.status).toBe(412);
    expect(malformed.body.error.code).toBe('PRECONDITION_FAILED');
  });

  it('fixes the team from the credential and rejects client-supplied teamId', async () => {
    const queryTeam = await get(`/api/v1/integration/backlog-items?teamId=${goalId}`, token);
    expect(queryTeam.status).toBe(400);
    expect(queryTeam.body.error.code).toBe('TEAM_FIXED_BY_CREDENTIAL');

    const bodyTeam = await request(app)
      .post('/api/v1/integration/impediments')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Team fixed', description: 'Body carries a teamId', teamId });
    expect(bodyTeam.status).toBe(400);
    expect(bodyTeam.body.error.code).toBe('TEAM_FIXED_BY_CREDENTIAL');
  });

  it('enforces per-field accountability scopes on backlog writes', async () => {
    const neutral = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${neutralToken}`)
      .set('Idempotency-Key', `neutral-${Date.now()}`)
      .send({ title: 'Neutral PBI', description: 'Planning content only' });
    expect(neutral.status).toBe(201);
    const neutralId = neutral.body.data.id;
    expect(neutral.body.data.status).toBe('NEW');
    expect(neutral.headers.etag).toBe('"v1"');

    const neutralPriority = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${neutralToken}`)
      .set('Idempotency-Key', `neutral-prio-${Date.now()}`)
      .send({ title: 'Denied priority', priority: 'MUST_HAVE' });
    expect(neutralPriority.status).toBe(403);
    expect(neutralPriority.body.error.code).toBe('SCOPE_REQUIRED');

    const neutralSizing = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${neutralToken}`)
      .set('Idempotency-Key', `neutral-size-${Date.now()}`)
      .send({ title: 'Denied sizing', storyPoints: 3 });
    expect(neutralSizing.status).toBe(403);
    expect(neutralSizing.body.error.code).toBe('SCOPE_REQUIRED');

    const neutralBoth = await request(app)
      .post('/api/v1/integration/backlog-items')
      .set('Authorization', `Bearer ${neutralToken}`)
      .set('Idempotency-Key', `neutral-both-${Date.now()}`)
      .send({ title: 'Denied both', priority: 'MUST_HAVE', storyPoints: 3 });
    expect(neutralBoth.status).toBe(403);
    expect(neutralBoth.body.error.code).toBe('SCOPE_REQUIRED');

    const priorityUpdate = await request(app)
      .patch(`/api/v1/integration/backlog-items/${neutralId}`)
      .set('Authorization', `Bearer ${priorityToken}`)
      .set('Idempotency-Key', `prio-ok-${Date.now()}`)
      .set('If-Match', '"v1"')
      .send({ priority: 'MUST_HAVE' });
    expect(priorityUpdate.status).toBe(200);
    expect(priorityUpdate.body.data.priority).toBe('MUST_HAVE');
    expect(priorityUpdate.headers.etag).toBe('"v2"');

    const priorityTitle = await request(app)
      .patch(`/api/v1/integration/backlog-items/${neutralId}`)
      .set('Authorization', `Bearer ${priorityToken}`)
      .set('Idempotency-Key', `prio-title-${Date.now()}`)
      .set('If-Match', '"v2"')
      .send({ title: 'Denied title' });
    expect(priorityTitle.status).toBe(403);
    expect(priorityTitle.body.error.code).toBe('SCOPE_REQUIRED');

    const sizingUpdate = await request(app)
      .patch(`/api/v1/integration/backlog-items/${neutralId}`)
      .set('Authorization', `Bearer ${sizingToken}`)
      .set('Idempotency-Key', `size-ok-${Date.now()}`)
      .set('If-Match', '"v2"')
      .send({ storyPoints: 5 });
    expect(sizingUpdate.status).toBe(200);
    expect(sizingUpdate.body.data.storyPoints).toBe(5);

    const sizingPriority = await request(app)
      .patch(`/api/v1/integration/backlog-items/${neutralId}`)
      .set('Authorization', `Bearer ${sizingToken}`)
      .set('Idempotency-Key', `size-prio-${Date.now()}`)
      .set('If-Match', '"v3"')
      .send({ priority: 'SHOULD_HAVE' });
    expect(sizingPriority.status).toBe(403);
    expect(sizingPriority.body.error.code).toBe('SCOPE_REQUIRED');

    const developerTokenPriority = await request(app)
      .patch(`/api/v1/integration/backlog-items/${neutralId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `dev-prio-${Date.now()}`)
      .set('If-Match', '"v3"')
      .send({ priority: 'SHOULD_HAVE' });
    expect(developerTokenPriority.status).toBe(403);
    expect(developerTokenPriority.body.error.code).toBe('SCOPE_REQUIRED');
  });

  it('plans sprints and replaces Sprint Backlog items and tasks per collection', async () => {
    await prisma.sprint.deleteMany({ where: { teamId } });

    const makePbi = async (title: string, sequence: number): Promise<string> => {
      const created = await request(app)
        .post('/api/v1/integration/backlog-items')
        .set('Authorization', `Bearer ${neutralToken}`)
        .set('Idempotency-Key', `plan-${sequence}-${Date.now()}`)
        .send({ title });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      await prisma.productBacklogItem.update({
        where: { id: created.body.data.id },
        data: { status: 'READY' },
      });
      return created.body.data.id;
    };
    pbiAId = await makePbi('Plan A', 1);
    pbiBId = await makePbi('Plan B', 2);
    pbiCId = await makePbi('Plan C', 3);

    const sprint = await request(app)
      .post('/api/v1/integration/sprints')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `sprint-${Date.now()}`)
      .send({ name: `Plan sprint ${Date.now()}`, startDate: day(1), endDate: day(8) });
    expect(sprint.status, JSON.stringify(sprint.body)).toBe(201);
    expect(sprint.body.data.status).toBe('PLANNED');
    plannedSprintId = sprint.body.data.id;

    // The Sprint version trigger bumps once per changed child row, so the
    // absolute version after a replacement is not fixed; clients (and these
    // tests) re-read the ETag before every conditional write.
    const currentSprintEtag = async (): Promise<string> => {
      const current = await get(`/api/v1/integration/sprints/${plannedSprintId}`, token);
      expect(current.status).toBe(200);
      return current.headers.etag ?? '';
    };

    const tasksScopeCannotPlanItems = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `items-as-tasks-${Date.now()}`)
      .set('If-Match', await currentSprintEtag())
      .send({ items: [{ pbiId: pbiAId }] });
    expect(tasksScopeCannotPlanItems.status).toBe(403);
    expect(tasksScopeCannotPlanItems.body.error.code).toBe('SCOPE_REQUIRED');

    const beforeItems = await currentSprintEtag();
    const items = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `items-${Date.now()}`)
      .set('If-Match', beforeItems)
      .send({ items: [{ pbiId: pbiAId }, { pbiId: pbiBId }] });
    expect(items.status).toBe(200);
    expect(items.headers.etag).not.toBe(beforeItems);

    const backlog = await get(`/api/v1/integration/sprints/${plannedSprintId}/backlog`, token);
    expect(backlog.status).toBe(200);
    expect(backlog.body.data.items.map((item: { id: string }) => item.id)).toEqual([
      pbiAId,
      pbiBId,
    ]);
    expect(backlog.body.data.tasks).toEqual([]);

    const duplicate = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `items-dup-${Date.now()}`)
      .set('If-Match', await currentSprintEtag())
      .send({ items: [{ pbiId: pbiAId }, { pbiId: pbiAId }] });
    expect(duplicate.status).toBe(422);
    expect(duplicate.body.error.code).toBe('VALIDATION_ERROR');

    const versionAfterItems = (await currentSprintEtag()).match(/\d+/)?.[0] ?? '0';
    const task = await request(app)
      .post(`/api/v1/integration/sprints/${plannedSprintId}/tasks`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `task-${Date.now()}`)
      .send({ pbiId: pbiAId, title: 'Implement A', estimatedHours: 8 });
    expect(task.status).toBe(201);
    expect(task.body.data.status).toBe('TODO');
    expect(Number(task.body.data.sprintVersion)).toBeGreaterThan(Number(versionAfterItems));
    expect(task.headers.etag).toBe('"v1"');
    sprintTaskId = task.body.data.id;

    const notReady = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `items-new-${Date.now()}`)
      .set('If-Match', await currentSprintEtag())
      .send({ items: [] });
    expect(notReady.status).toBe(409);
    expect(notReady.body.error.code).toBe('BACKLOG_ITEM_HAS_TASKS');

    const foreignTask = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/tasks`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `tasks-foreign-${Date.now()}`)
      .set('If-Match', await currentSprintEtag())
      .send({
        tasks: [
          {
            pbiId: pbiCId,
            title: 'Orphan task',
            description: null,
            assigneeId: null,
            estimatedHours: null,
            remainingHours: null,
          },
        ],
      });
    expect(foreignTask.status, JSON.stringify(foreignTask.body)).toBe(422);
    expect(foreignTask.body.error.code).toBe('DOMAIN_RULE_VIOLATION');

    const itemsScopeCannotTouchTasks = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/tasks`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `tasks-as-items-${Date.now()}`)
      .set('If-Match', await currentSprintEtag())
      .send({ tasks: [{ pbiId: pbiAId, title: 'Denied task' }] });
    expect(itemsScopeCannotTouchTasks.status).toBe(403);
    expect(itemsScopeCannotTouchTasks.body.error.code).toBe('SCOPE_REQUIRED');

    const versionBeforeReplace = (await currentSprintEtag()).match(/\d+/)?.[0] ?? '0';
    const replaced = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/tasks`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `tasks-${Date.now()}`)
      .set('If-Match', await currentSprintEtag())
      .send({
        tasks: [
          {
            pbiId: pbiBId,
            title: 'Replacement task',
            description: null,
            assigneeId: null,
            estimatedHours: 4,
            remainingHours: 4,
          },
        ],
      });
    expect(replaced.status).toBe(200);
    expect(Number(replaced.body.data.sprintVersion)).toBeGreaterThan(Number(versionBeforeReplace));

    const afterReplacement = await get(
      `/api/v1/integration/sprints/${plannedSprintId}/backlog`,
      token,
    );
    expect(afterReplacement.body.data.items.map((item: { id: string }) => item.id)).toEqual([
      pbiAId,
      pbiBId,
    ]);
    expect(afterReplacement.body.data.tasks).toHaveLength(1);
    expect(afterReplacement.body.data.tasks[0].pbiId).toBe(pbiBId);
    expect(afterReplacement.body.data.tasks[0].id).not.toBe(sprintTaskId);
    sprintTaskId = afterReplacement.body.data.tasks[0].id;
    const taskVersion = afterReplacement.body.data.tasks[0].version;

    const done = await request(app)
      .patch(`/api/v1/integration/sprints/${plannedSprintId}/tasks/${sprintTaskId}`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `task-done-${Date.now()}`)
      .set('If-Match', `"v${taskVersion}"`)
      .send({ status: 'DONE' });
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('DONE');
    expect(done.body.data.remainingHours).toBe(0);
  });

  it('serializes shared Sprint ETag conflicts between item and task writers', async () => {
    const sprint = await get(`/api/v1/integration/sprints/${plannedSprintId}`, token);
    expect(sprint.status).toBe(200);
    const sprintEtag: string = sprint.headers.etag ?? '';

    const tasks = await get(`/api/v1/integration/sprints/${plannedSprintId}/tasks`, token);
    const currentTask = tasks.body.data.items.find(
      (item: { id: string }) => item.id === sprintTaskId,
    );
    expect(currentTask).toBeDefined();

    const taskUpdate = await request(app)
      .patch(`/api/v1/integration/sprints/${plannedSprintId}/tasks/${sprintTaskId}`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `conflict-task-${Date.now()}`)
      .set('If-Match', `"v${currentTask.version}"`)
      .send({ title: 'Renamed by task writer' });
    expect(taskUpdate.status).toBe(200);

    const staleItems = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `conflict-items-${Date.now()}`)
      .set('If-Match', sprintEtag)
      .send({ items: [{ pbiId: pbiAId }, { pbiId: pbiBId }] });
    expect(staleItems.status).toBe(412);
    expect(staleItems.body.error.code).toBe('PRECONDITION_FAILED');

    const refreshed = await get(`/api/v1/integration/sprints/${plannedSprintId}`, token);
    const freshItems = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `conflict-items-fresh-${Date.now()}`)
      .set('If-Match', refreshed.headers.etag ?? '')
      .send({ items: [{ pbiId: pbiAId }, { pbiId: pbiBId }] });
    expect(freshItems.status).toBe(200);
  });

  it('rejects Sprint lifecycle transitions and writes to an ACTIVE Sprint', async () => {
    const sprint = await get(`/api/v1/integration/sprints/${plannedSprintId}`, token);
    const etag = sprint.headers.etag;

    await prisma.sprint.update({
      where: { id: plannedSprintId },
      data: { status: 'ACTIVE' },
    });
    const active = await get(`/api/v1/integration/sprints/${plannedSprintId}`, token);
    const activeEtag: string = active.headers.etag ?? '';
    expect(activeEtag).not.toBe(etag);

    const patchActive = await request(app)
      .patch(`/api/v1/integration/sprints/${plannedSprintId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `active-patch-${Date.now()}`)
      .set('If-Match', activeEtag)
      .send({ name: 'Denied rename' });
    expect(patchActive.status).toBe(422);
    expect(patchActive.body.error.code).toBe(GATE_CODES.SPRINT_GOAL_LOCKED);

    const replaceActiveItems = await request(app)
      .put(`/api/v1/integration/sprints/${plannedSprintId}/backlog/items`)
      .set('Authorization', `Bearer ${itemsOnlyToken}`)
      .set('Idempotency-Key', `active-items-${Date.now()}`)
      .set('If-Match', activeEtag)
      .send({ items: [{ pbiId: pbiAId }] });
    expect(replaceActiveItems.status).toBe(422);
    expect(replaceActiveItems.body.error.code).toBe('SPRINT_NOT_PLANNED');

    const createWhileActive = await request(app)
      .post('/api/v1/integration/sprints')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `active-create-${Date.now()}`)
      .send({ name: `Second sprint ${Date.now()}`, startDate: day(20), endDate: day(27) });
    expect(createWhileActive.status).toBe(422);
    expect(createWhileActive.body.error.code).toBe('ACTIVE_SPRINT_EXISTS');

    const start = await request(app)
      .post(`/api/v1/integration/sprints/${plannedSprintId}/start`)
      .set('Authorization', `Bearer ${token}`);
    expect(start.status).toBe(404);

    const complete = await request(app)
      .post(`/api/v1/integration/sprints/${plannedSprintId}/complete`)
      .set('Authorization', `Bearer ${token}`);
    expect(complete.status).toBe(404);

    const activeTask = await get(`/api/v1/integration/sprints/${plannedSprintId}/tasks`, token);
    const activeTaskVersion = activeTask.body.data.items[0].version;
    const taskOnActive = await request(app)
      .patch(`/api/v1/integration/sprints/${plannedSprintId}/tasks/${sprintTaskId}`)
      .set('Authorization', `Bearer ${tasksOnlyToken}`)
      .set('Idempotency-Key', `active-task-${Date.now()}`)
      .set('If-Match', `"v${activeTaskVersion}"`)
      .send({ remainingHours: 2 });
    expect(taskOnActive.status).toBe(200);
  });

  it('requires a resolution when resolving impediments and attributes events to the credential', async () => {
    const created = await request(app)
      .post('/api/v1/integration/impediments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `resolve-${Date.now()}`)
      .send({ title: 'Blocked deploy', description: 'Pipeline is red', priority: 'HIGH' });
    expect(created.status).toBe(201);
    const impedimentId = created.body.data.id;

    const withoutResolution = await request(app)
      .patch(`/api/v1/integration/impediments/${impedimentId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `resolve-fail-${Date.now()}`)
      .set('If-Match', created.headers.etag ?? '')
      .send({ status: 'RESOLVED' });
    expect(withoutResolution.status).toBe(422);
    expect(withoutResolution.body.error.code).toBe(
      GATE_CODES.IMPEDIMENT_TERMINAL_RESOLUTION_REQUIRED,
    );

    const readOnlyWrite = await request(app)
      .post('/api/v1/integration/impediments')
      .set('Authorization', `Bearer ${teamReadToken}`)
      .set('Idempotency-Key', `resolve-scope-${Date.now()}`)
      .send({ title: 'Denied', description: 'No impediments:write scope' });
    expect(readOnlyWrite.status).toBe(403);
    expect(readOnlyWrite.body.error.code).toBe('SCOPE_REQUIRED');

    const resolved = await request(app)
      .patch(`/api/v1/integration/impediments/${impedimentId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `resolve-ok-${Date.now()}`)
      .set('If-Match', created.headers.etag ?? '')
      .send({ status: 'RESOLVED', resolution: 'Pipeline fixed and verified' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('RESOLVED');
    expect(resolved.body.data.resolvedAt).not.toBeNull();

    const resolvedEvent = await prisma.integrationOutboxEvent.findFirst({
      where: { teamId, type: 'impediment_resolved', resourceId: impedimentId },
    });
    expect(resolvedEvent).not.toBeNull();
    expect(resolvedEvent?.actorType).toBe('INTEGRATION');
  });

  it('supports cursor sync reads, updatedSince windows, and pagination validation', async () => {
    const firstPage = await get('/api/v1/integration/backlog-items?limit=2', token);
    expect(firstPage.status).toBe(200);
    const page = firstPage.body.data;
    expect(page.items).toHaveLength(2);
    expect(typeof page.nextCursor).toBe('string');
    expect(typeof page.serverTime).toBe('string');
    for (const item of page.items) {
      expect('description' in item).toBe(false);
      expect('acceptanceCriteria' in item).toBe(false);
    }

    const seen: string[] = page.items.map((item: { id: string }) => item.id);
    let cursor: string | null = page.nextCursor;
    let guarded = 0;
    while (cursor && guarded < 20) {
      const next = await get(
        `/api/v1/integration/backlog-items?limit=2&cursor=${encodeURIComponent(cursor)}`,
        token,
      );
      expect(next.status).toBe(200);
      for (const item of next.body.data.items) {
        seen.push(item.id);
      }
      cursor = next.body.data.nextCursor;
      guarded += 1;
    }
    expect(seen.length).toBeGreaterThanOrEqual(5);
    expect(new Set(seen).size).toBe(seen.length);

    const ordered = await get('/api/v1/integration/backlog-items?limit=100', token);
    const updatedTimes = ordered.body.data.items.map((item: { updatedAt: string }) =>
      new Date(item.updatedAt).getTime(),
    );
    for (let index = 1; index < updatedTimes.length; index += 1) {
      expect(updatedTimes[index]).toBeGreaterThanOrEqual(updatedTimes[index - 1]);
    }

    const future = await get(
      '/api/v1/integration/backlog-items?updatedSince=2999-01-01T00:00:00.000Z',
      token,
    );
    expect(future.status).toBe(200);
    expect(future.body.data.items).toEqual([]);

    const cursorWins = await get(
      `/api/v1/integration/backlog-items?limit=2&cursor=${encodeURIComponent(
        page.nextCursor,
      )}&updatedSince=2999-01-01T00:00:00.000Z`,
      token,
    );
    expect(cursorWins.status).toBe(200);
    expect(cursorWins.body.data.items).toHaveLength(2);
    expect(cursorWins.body.data.items[0].id).toBe(seen[2]);

    const badCursor = await get('/api/v1/integration/backlog-items?cursor=@@not-a-cursor', token);
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.error.code).toBe('VALIDATION_ERROR');

    const zeroLimit = await get('/api/v1/integration/backlog-items?limit=0', token);
    expect(zeroLimit.status).toBe(400);
    expect(zeroLimit.body.error.code).toBe('VALIDATION_ERROR');

    const hugeLimit = await get('/api/v1/integration/backlog-items?limit=101', token);
    expect(hugeLimit.status).toBe(400);
    expect(hugeLimit.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('gates member email behind its own scope on team reads', async () => {
    const team = await get('/api/v1/integration/team', teamReadToken);
    expect(team.status).toBe(200);
    expect(team.body.data.id).toBe(teamId);
    expect(team.body.data.activeProductGoal.id).toBe(goalId);

    const members = await get('/api/v1/integration/team/members', teamReadToken);
    expect(members.status).toBe(200);
    expect(members.body.data.items.length).toBeGreaterThanOrEqual(1);
    for (const member of members.body.data.items) {
      expect('email' in member.user).toBe(false);
    }

    const deniedEmail = await get('/api/v1/integration/team/members?include=email', teamReadToken);
    expect(deniedEmail.status).toBe(403);
    expect(deniedEmail.body.error.code).toBe('SCOPE_REQUIRED');

    const withEmail = await get('/api/v1/integration/team/members?include=email', teamEmailToken);
    expect(withEmail.status).toBe(200);
    for (const member of withEmail.body.data.items) {
      expect(typeof member.user.email).toBe('string');
    }
  });

  it('gates reports behind reports:read', async () => {
    const denied = await get('/api/v1/integration/reports/velocity', token);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('SCOPE_REQUIRED');

    const velocity = await get('/api/v1/integration/reports/velocity', reportsToken);
    expect(velocity.status).toBe(200);
    expect(velocity.body.success).toBe(true);

    const insights = await get('/api/v1/integration/reports/insights', reportsToken);
    expect(insights.status).toBe(200);
  });
});
