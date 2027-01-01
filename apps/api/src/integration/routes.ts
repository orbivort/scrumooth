import {
  Router,
  json as jsonParser,
  type Request,
  type Response,
  type NextFunction,
} from 'express';
import { z } from 'zod';

import { config } from '../config/index.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  createImpediment,
  createPbi,
  createSprint,
  createTask,
  replacePlannedSprintItems,
  replacePlannedSprintTasks,
  updateImpediment,
  updatePbi,
  updateSprint,
  updateTask,
} from '../domain/commands.js';

import {
  authenticateIntegration,
  rejectIntegrationCookies,
  requireScope,
  requireTeamFixed,
} from './auth.js';
import type { ApiScope } from './constants.js';
import {
  IntegrationError,
  resourceNotFound,
  scopeRequired,
  integrationErrorHandler,
} from './errors.js';
import { decodeCursor, etagFor, parseUpdatedSince, requireIfMatch } from './helpers.js';
import { requireIdempotencyKey, withIdempotency, type IdempotentResult } from './idempotency.js';
import { credentialRateLimit } from './rateLimit.js';
import {
  getBacklogItem,
  getGoal,
  getImpediment,
  getIncrement,
  getRetrospective,
  getSprint,
  getSprintBacklog,
  getSprintReview,
  getTeam,
  listBacklogItems,
  listGoals,
  listImpediments,
  listIncrements,
  listRetrospectives,
  listSprintReviews,
  listSprintTasks,
  listSprints,
  listTeamMembers,
} from './reads.js';
import {
  createImpedimentSchema,
  createPbiSchema,
  createSprintSchema,
  createTaskSchema,
  pagingFields,
  parseBody,
  parseQuery,
  replaceItemsSchema,
  replaceTasksSchema,
  updateImpedimentSchema,
  updatePbiSchema,
  updateSprintSchema,
  updateTaskSchema,
} from './schemas.js';

const router: Router = Router();
const readLimit = credentialRateLimit('READ');
const writeLimit = credentialRateLimit('WRITE');
const uuid = z.string().uuid();

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res).catch(next);
  };

const principal = (req: Request) => {
  if (!req.integrationPrincipal) {
    throw new IntegrationError(401, 'INVALID_CREDENTIAL', 'Invalid integration credential');
  }
  return req.integrationPrincipal;
};

const querySchema = (extra: Record<string, z.ZodTypeAny> = {}) =>
  z.object({ ...pagingFields, ...extra }).strict();

const readQuery = (
  req: Request,
  schema: z.ZodType<Record<string, unknown>>,
): Record<string, unknown> => {
  const parsed = parseQuery(schema, req.query) as Record<string, unknown>;
  const cursor = decodeCursor(parsed.cursor as string | undefined);
  const updatedSince = parseUpdatedSince(parsed.updatedSince);
  return { ...parsed, cursor, updatedSince };
};

const sendResult = (req: Request, res: Response, result: IdempotentResult): void => {
  for (const [key, value] of Object.entries(result.headers ?? {})) res.setHeader(key, value);
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  if (result.error) {
    res.status(result.status).json({
      success: false,
      error: { ...result.error, requestId: req.id ?? null },
    });
    return;
  }
  res.status(result.status).json({ success: true, data: result.data });
};

const write = async (
  req: Request,
  res: Response,
  operation: string,
  resourceType: string,
  execute: (
    tx: Prisma.TransactionClient,
    actor: {
      credentialId: string;
      teamId: string;
      scopes: ApiScope[];
    },
  ) => Promise<{
    status: number;
    data: unknown;
    headers: Record<string, string>;
    resourceId: string;
  }>,
): Promise<void> => {
  const p = principal(req);
  const result = await withIdempotency(req, operation, resourceType, (tx) =>
    execute(tx, { credentialId: p.credentialId, teamId: p.teamId, scopes: p.scopes }),
  );
  sendResult(req, res, result);
};

const ensureScopes = (scopes: ApiScope[], required: ApiScope[]): void => {
  const missing = required.find((scope) => !scopes.includes(scope));
  if (missing) throw scopeRequired(missing);
};

const pbiScopes = (scopes: ApiScope[], input: Record<string, unknown>, create: boolean): void => {
  const required: ApiScope[] = create ? ['backlog:write'] : [];
  if (
    create ||
    ['title', 'description', 'businessValue', 'labels', 'acceptanceCriteria', 'goalId'].some(
      (field) => field in input,
    )
  ) {
    if (!required.includes('backlog:write')) required.push('backlog:write');
  }
  if ('priority' in input) required.push('backlog:priority:write');
  if ('storyPoints' in input) required.push('backlog:sizing:write');
  ensureScopes(scopes, required);
};

const param = (req: Request, name: string): string => {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw resourceNotFound();
  return parsed.data;
};

const pbiDto = (row: Record<string, unknown>) => ({
  id: row.id,
  title: row.title,
  description: row.description,
  priority: row.priority,
  storyPoints: row.storyPoints,
  businessValue: row.businessValue,
  labels: row.labels,
  acceptanceCriteria: row.acceptanceCriteria,
  status: row.status,
  goalId: row.goalId,
  sprintId: row.sprintId,
  rank: row.rank,
  version: row.version,
  updatedAt: row.updatedAt,
});

const sprintDto = (row: Record<string, unknown>) => ({
  id: row.id,
  name: row.name,
  startDate: row.startDate,
  endDate: row.endDate,
  status: row.status,
  sprintGoal: row.sprintGoal,
  goalId: row.goalId,
  version: row.version,
  updatedAt: row.updatedAt,
});

const taskDto = (row: Record<string, unknown>) => ({
  id: row.id,
  pbiId: row.pbiId,
  title: row.title,
  description: row.description,
  assigneeId: row.assigneeId,
  status: row.status,
  estimatedHours: row.estimatedHours,
  remainingHours: row.remainingHours,
  version: row.version,
  updatedAt: row.updatedAt,
});

const impedimentDto = (row: Record<string, unknown>) => ({
  id: row.id,
  title: row.title,
  description: row.description,
  status: row.status,
  priority: row.priority,
  ownerId: row.ownerId,
  sprintId: row.sprintId,
  targetDate: row.targetDate,
  resolution: row.resolution,
  resolvedAt: row.resolvedAt,
  escalationCount: row.escalationCount,
  escalatedAt: row.escalatedAt,
  version: row.version,
  updatedAt: row.updatedAt,
  reportedBy: (() => {
    const integration = row.reportedByIntegration as
      { id: string; name: string } | null | undefined;
    if (integration) return { type: 'integration', id: integration.id, name: integration.name };
    const user = row.reportedBy as
      { id: string; firstName: string; lastName: string } | null | undefined;
    return user
      ? { type: 'user', id: user.id, name: `${user.firstName} ${user.lastName}`.trim() }
      : null;
  })(),
});

// The integration pipeline is deliberately isolated from cookie parsing and CSRF.
router.use((_req, res, next) => {
  if (!config.integration.enabled) {
    res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Not found', requestId: null },
    });
    return;
  }
  next();
});
router.use(rejectIntegrationCookies);
router.use(authenticateIntegration);
router.use(
  jsonParser({
    limit: '1mb',
    strict: true,
    type: 'application/json',
    verify: (request, _response, buffer: Buffer) => {
      (request as Request).integrationRawBody = buffer.toString('utf8');
    },
  }),
);
router.use(requireTeamFixed);

// K1 — Product Backlog
router.get(
  '/backlog-items',
  readLimit,
  requireScope('backlog:read'),
  wrap(async (req, res) => {
    const query = readQuery(
      req,
      querySchema({
        status: z.enum(['NEW', 'REFINED', 'READY', 'IN_PROGRESS', 'DONE']).optional(),
        goalId: uuid.optional(),
        sprintId: uuid.optional(),
      }),
    );
    res.json({ success: true, data: await listBacklogItems(principal(req).teamId, query) });
  }),
);

router.get(
  '/backlog-items/:id',
  readLimit,
  requireScope('backlog:read'),
  wrap(async (req, res) => {
    const row = await getBacklogItem(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.setHeader('ETag', etagFor(row.version));
    res.json({ success: true, data: row });
  }),
);

router.post(
  '/backlog-items',
  writeLimit,
  requireIdempotencyKey,
  wrap(async (req, res) => {
    await write(req, res, 'create_pbi', 'backlog_item', async (_tx, actor) => {
      const input = parseBody(createPbiSchema, req.body);
      pbiScopes(actor.scopes, input, true);
      const row = await createPbi({ kind: 'integration', ...actor }, input);
      return {
        status: 201,
        data: pbiDto(row as never),
        headers: {
          ETag: etagFor(row.version),
          Location: `/api/v1/integration/backlog-items/${row.id}`,
        },
        resourceId: row.id,
      };
    });
  }),
);

router.patch(
  '/backlog-items/:id',
  writeLimit,
  requireIdempotencyKey,
  wrap(async (req, res) => {
    await write(req, res, 'update_pbi', 'backlog_item', async (_tx, actor) => {
      const id = param(req, 'id');
      const expected = requireIfMatch(req.header('If-Match'));
      const input = parseBody(updatePbiSchema, req.body);
      pbiScopes(actor.scopes, input, false);
      const row = await updatePbi({ kind: 'integration', ...actor }, id, expected, input);
      return {
        status: 200,
        data: pbiDto(row as never),
        headers: { ETag: etagFor(row.version) },
        resourceId: row.id,
      };
    });
  }),
);

// K2 — Sprints, Sprint Backlog and tasks
const sprintFilterSchema = z.enum(['DRAFT', 'PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED']);
router.get(
  '/sprints',
  readLimit,
  requireScope('sprints:read'),
  wrap(async (req, res) => {
    const query = readQuery(req, querySchema({ status: sprintFilterSchema.optional() }));
    res.json({ success: true, data: await listSprints(principal(req).teamId, query) });
  }),
);

router.get(
  '/sprints/:id',
  readLimit,
  requireScope('sprints:read'),
  wrap(async (req, res) => {
    const row = await getSprint(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.setHeader('ETag', etagFor(row.version));
    res.json({ success: true, data: row });
  }),
);

router.get(
  '/sprints/:id/backlog',
  readLimit,
  requireScope('sprints:read'),
  wrap(async (req, res) => {
    const data = await getSprintBacklog(principal(req).teamId, param(req, 'id'));
    if (!data) throw resourceNotFound();
    res.setHeader('ETag', etagFor(data.version));
    res.json({ success: true, data });
  }),
);

router.get(
  '/sprints/:id/tasks',
  readLimit,
  requireScope('sprints:read'),
  wrap(async (req, res) => {
    const data = await listSprintTasks(principal(req).teamId, param(req, 'id'));
    if (!data) throw resourceNotFound();
    res.json({ success: true, data: { items: data, serverTime: new Date().toISOString() } });
  }),
);

router.post(
  '/sprints',
  writeLimit,
  requireIdempotencyKey,
  requireScope('sprints:write'),
  wrap(async (req, res) => {
    await write(req, res, 'create_sprint', 'sprint', async (_tx, actor) => {
      const input = parseBody(createSprintSchema, req.body);
      const row = await createSprint({ kind: 'integration', ...actor }, input);
      return {
        status: 201,
        data: sprintDto(row as never),
        headers: { ETag: etagFor(row.version), Location: `/api/v1/integration/sprints/${row.id}` },
        resourceId: row.id,
      };
    });
  }),
);

router.patch(
  '/sprints/:id',
  writeLimit,
  requireIdempotencyKey,
  requireScope('sprints:write'),
  wrap(async (req, res) => {
    await write(req, res, 'update_sprint', 'sprint', async (_tx, actor) => {
      const id = param(req, 'id');
      const expected = requireIfMatch(req.header('If-Match'));
      const input = parseBody(updateSprintSchema, req.body);
      const row = await updateSprint({ kind: 'integration', ...actor }, id, expected, input);
      return {
        status: 200,
        data: sprintDto(row as never),
        headers: { ETag: etagFor(row.version) },
        resourceId: row.id,
      };
    });
  }),
);

router.put(
  '/sprints/:id/backlog/items',
  writeLimit,
  requireIdempotencyKey,
  requireScope('sprint_backlog:write'),
  wrap(async (req, res) => {
    await write(req, res, 'replace_sprint_items', 'sprint', async (_tx, actor) => {
      const id = param(req, 'id');
      const expected = requireIfMatch(req.header('If-Match'));
      const input = parseBody(replaceItemsSchema, req.body);
      const row = await replacePlannedSprintItems(
        { kind: 'integration', ...actor },
        id,
        expected,
        input.items.map((item) => item.pbiId),
      );
      return {
        status: 200,
        data: {
          sprintId: row.id,
          items: input.items.map((item) => item.pbiId),
          version: row.version,
        },
        headers: { ETag: etagFor(row.version) },
        resourceId: row.id,
      };
    });
  }),
);

router.put(
  '/sprints/:id/backlog/tasks',
  writeLimit,
  requireIdempotencyKey,
  requireScope('tasks:write'),
  wrap(async (req, res) => {
    await write(req, res, 'replace_sprint_tasks', 'sprint', async (_tx, actor) => {
      const id = param(req, 'id');
      const expected = requireIfMatch(req.header('If-Match'));
      const input = parseBody(replaceTasksSchema, req.body);
      const result = await replacePlannedSprintTasks(
        { kind: 'integration', ...actor },
        id,
        expected,
        input.tasks,
      );
      return {
        status: 200,
        data: { sprintId: id, tasks: result.tasks, sprintVersion: result.sprint.version },
        headers: { ETag: etagFor(result.sprint.version) },
        resourceId: id,
      };
    });
  }),
);

router.post(
  '/sprints/:id/tasks',
  writeLimit,
  requireIdempotencyKey,
  requireScope('tasks:write'),
  wrap(async (req, res) => {
    await write(req, res, 'create_task', 'task', async (_tx, actor) => {
      const sprintId = param(req, 'id');
      const input = parseBody(createTaskSchema, req.body);
      const result = await createTask({ kind: 'integration', ...actor }, sprintId, input);
      return {
        status: 201,
        data: { ...taskDto(result.task as never), sprintVersion: result.sprintVersion },
        headers: {
          ETag: etagFor(result.task.version),
          Location: `/api/v1/integration/sprints/${sprintId}/tasks/${result.task.id}`,
        },
        resourceId: result.task.id,
      };
    });
  }),
);

router.patch(
  '/sprints/:id/tasks/:taskId',
  writeLimit,
  requireIdempotencyKey,
  requireScope('tasks:write'),
  wrap(async (req, res) => {
    await write(req, res, 'update_task', 'task', async (_tx, actor) => {
      const sprintId = param(req, 'id');
      const taskId = param(req, 'taskId');
      const expected = requireIfMatch(req.header('If-Match'));
      const input = parseBody(updateTaskSchema, req.body);
      const result = await updateTask(
        { kind: 'integration', ...actor },
        sprintId,
        taskId,
        expected,
        input,
      );
      return {
        status: 200,
        data: { ...taskDto(result.task as never), sprintVersion: result.sprintVersion },
        headers: { ETag: etagFor(result.task.version) },
        resourceId: taskId,
      };
    });
  }),
);

// K3 — Impediments
router.get(
  '/impediments',
  readLimit,
  requireScope('impediments:read'),
  wrap(async (req, res) => {
    const query = readQuery(
      req,
      querySchema({
        status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']).optional(),
        priority: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).optional(),
        sprintId: uuid.optional(),
      }),
    );
    const data = await listImpediments(principal(req).teamId, query);
    res.json({
      success: true,
      data: { ...data, items: data.items.map((row) => impedimentDto(row as never)) },
    });
  }),
);

router.get(
  '/impediments/:id',
  readLimit,
  requireScope('impediments:read'),
  wrap(async (req, res) => {
    const row = await getImpediment(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.setHeader('ETag', etagFor(row.version));
    res.json({ success: true, data: impedimentDto(row as never) });
  }),
);

router.post(
  '/impediments',
  writeLimit,
  requireIdempotencyKey,
  requireScope('impediments:write'),
  wrap(async (req, res) => {
    const current = principal(req);
    await write(req, res, 'create_impediment', 'impediment', async (_tx, actor) => {
      const input = parseBody(createImpedimentSchema, req.body);
      const row = await createImpediment({ kind: 'integration', ...actor }, input);
      const dto = impedimentDto({
        ...row,
        reportedByIntegration: { id: current.credentialId, name: current.name },
        reportedBy: null,
      } as never);
      return {
        status: 201,
        data: dto,
        headers: {
          ETag: etagFor(row.version),
          Location: `/api/v1/integration/impediments/${row.id}`,
        },
        resourceId: row.id,
      };
    });
  }),
);

router.patch(
  '/impediments/:id',
  writeLimit,
  requireIdempotencyKey,
  requireScope('impediments:write'),
  wrap(async (req, res) => {
    const current = principal(req);
    await write(req, res, 'update_impediment', 'impediment', async (_tx, actor) => {
      const id = param(req, 'id');
      const expected = requireIfMatch(req.header('If-Match'));
      const input = parseBody(updateImpedimentSchema, req.body);
      const row = await updateImpediment({ kind: 'integration', ...actor }, id, expected, input);
      const dto = impedimentDto({
        ...row,
        reportedByIntegration: { id: current.credentialId, name: current.name },
        reportedBy: null,
      } as never);
      return {
        status: 200,
        data: dto,
        headers: { ETag: etagFor(row.version) },
        resourceId: row.id,
      };
    });
  }),
);

// K4 — Increments (read-only)
router.get(
  '/increments',
  readLimit,
  requireScope('increments:read'),
  wrap(async (req, res) => {
    const query = readQuery(
      req,
      querySchema({
        sprintId: uuid.optional(),
        status: z.string().optional(),
      }),
    );
    res.json({ success: true, data: await listIncrements(principal(req).teamId, query) });
  }),
);

router.get(
  '/increments/:id',
  readLimit,
  requireScope('increments:read'),
  wrap(async (req, res) => {
    const row = await getIncrement(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.json({ success: true, data: row });
  }),
);

// K5 — Product Goals (read-only)
router.get(
  '/goals',
  readLimit,
  requireScope('goals:read'),
  wrap(async (req, res) => {
    const query = readQuery(req, querySchema({ status: z.string().optional() }));
    res.json({ success: true, data: await listGoals(principal(req).teamId, query) });
  }),
);

router.get(
  '/goals/:id',
  readLimit,
  requireScope('goals:read'),
  wrap(async (req, res) => {
    const row = await getGoal(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.json({ success: true, data: row });
  }),
);

// K6 — Review and Retrospective outcomes (read-only)
router.get(
  '/sprint-reviews',
  readLimit,
  requireScope('outcomes:read'),
  wrap(async (req, res) => {
    const query = readQuery(req, querySchema({ sprintId: uuid.optional() }));
    res.json({ success: true, data: await listSprintReviews(principal(req).teamId, query) });
  }),
);

router.get(
  '/sprint-reviews/:id',
  readLimit,
  requireScope('outcomes:read'),
  wrap(async (req, res) => {
    const row = await getSprintReview(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.json({ success: true, data: row });
  }),
);

router.get(
  '/retrospectives',
  readLimit,
  requireScope('outcomes:read'),
  wrap(async (req, res) => {
    const query = readQuery(req, querySchema({ sprintId: uuid.optional() }));
    res.json({ success: true, data: await listRetrospectives(principal(req).teamId, query) });
  }),
);

router.get(
  '/retrospectives/:id',
  readLimit,
  requireScope('outcomes:read'),
  wrap(async (req, res) => {
    const row = await getRetrospective(principal(req).teamId, param(req, 'id'));
    if (!row) throw resourceNotFound();
    res.json({ success: true, data: row });
  }),
);

// K7 — Team and members (read-only)
router.get(
  '/team',
  readLimit,
  requireScope('team:read'),
  wrap(async (req, res) => {
    const team = await getTeam(principal(req).teamId);
    if (!team) throw resourceNotFound();
    res.json({ success: true, data: team });
  }),
);

router.get(
  '/team/members',
  readLimit,
  requireScope('team:read'),
  wrap(async (req, res) => {
    parseQuery(z.object({ include: z.literal('email').optional() }).strict(), req.query);
    const includeEmail = req.query.include === 'email';
    const p = principal(req);
    const members = await listTeamMembers(p.teamId, includeEmail);
    if (includeEmail) ensureScopes(p.scopes, ['team:email:read']);
    res.json({ success: true, data: { items: members, serverTime: new Date().toISOString() } });
  }),
);

router.use('/reports', (req, _res, next) => {
  if (!req.integrationPrincipal?.scopes.includes('reports:read')) {
    next(scopeRequired('reports:read'));
    return;
  }
  next();
});
router.get(
  '/reports/velocity',
  readLimit,
  wrap(async (req, res) => {
    const { getIntegrationVelocity } = await import('./reports.js');
    res.json({ success: true, data: await getIntegrationVelocity(principal(req).teamId) });
  }),
);
router.get(
  '/reports/sprint-history',
  readLimit,
  wrap(async (req, res) => {
    const { getIntegrationSprintHistory } = await import('./reports.js');
    res.json({ success: true, data: await getIntegrationSprintHistory(principal(req).teamId) });
  }),
);
router.get(
  '/reports/metrics',
  readLimit,
  wrap(async (req, res) => {
    const { getIntegrationMetrics } = await import('./reports.js');
    res.json({ success: true, data: await getIntegrationMetrics(principal(req).teamId) });
  }),
);
router.get(
  '/reports/insights',
  readLimit,
  wrap(async (req, res) => {
    const { getIntegrationInsights } = await import('./reports.js');
    res.json({ success: true, data: await getIntegrationInsights(principal(req).teamId) });
  }),
);

router.use((_req, _res, next) => {
  next(resourceNotFound());
});
router.use(integrationErrorHandler);

export default router;
