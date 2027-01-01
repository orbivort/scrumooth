import prisma from '../utils/prisma.js';

import { encodeCursor, keysetWhere, parseLimit } from './helpers.js';

export interface ListResult<T> {
  items: T[];
  nextCursor: string | null;
  serverTime: string;
}

const finish = <T extends { updatedAt: Date; id: string }>(
  rows: T[],
  limit: number,
): ListResult<T> => {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return {
    items,
    nextCursor: hasMore && last ? encodeCursor({ updatedAt: last.updatedAt, id: last.id }) : null,
    serverTime: new Date().toISOString(),
  };
};

const pbiSummary = {
  id: true,
  title: true,
  status: true,
  priority: true,
  storyPoints: true,
  businessValue: true,
  labels: true,
  goalId: true,
  sprintId: true,
  rank: true,
  version: true,
  updatedAt: true,
} as const;

const pbiDetail = {
  ...pbiSummary,
  description: true,
  acceptanceCriteria: true,
} as const;

export const listBacklogItems = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const cursor = query.cursor as { updatedAt: Date; id: string } | null;
  const updatedSince = query.updatedSince as Date | null;
  const where: Record<string, unknown> = { teamId, ...keysetWhere(cursor, updatedSince) };
  if (query.status) where.status = query.status;
  if (query.goalId) where.goalId = query.goalId;
  if (query.sprintId) where.sprintId = query.sprintId;
  const rows = await prisma.productBacklogItem.findMany({
    where,
    select: pbiSummary,
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getBacklogItem = (teamId: string, id: string) =>
  prisma.productBacklogItem.findFirst({ where: { id, teamId }, select: pbiDetail });

export const listSprints = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const where: Record<string, unknown> = {
    teamId,
    ...keysetWhere(query.cursor as never, query.updatedSince as never),
  };
  if (query.status) where.status = query.status;
  const rows = await prisma.sprint.findMany({
    where,
    select: {
      id: true,
      name: true,
      startDate: true,
      endDate: true,
      status: true,
      sprintGoal: true,
      goalId: true,
      version: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getSprint = (teamId: string, id: string) =>
  prisma.sprint.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      name: true,
      startDate: true,
      endDate: true,
      status: true,
      sprintGoal: true,
      goalId: true,
      version: true,
      updatedAt: true,
    },
  });

const taskSelect = {
  id: true,
  pbiId: true,
  title: true,
  description: true,
  assigneeId: true,
  status: true,
  estimatedHours: true,
  remainingHours: true,
  version: true,
  updatedAt: true,
} as const;

export const getSprintBacklog = async (teamId: string, id: string) => {
  const sprint = await prisma.sprint.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      status: true,
      version: true,
      sprintBacklogItems: {
        select: { pbi: { select: pbiSummary } },
        orderBy: { createdAt: 'asc' },
      },
      tasks: { select: taskSelect, orderBy: { createdAt: 'asc' } },
    },
  });
  if (!sprint) return null;
  return {
    sprintId: sprint.id,
    status: sprint.status,
    version: sprint.version,
    items: sprint.sprintBacklogItems.map((item) => item.pbi),
    tasks: sprint.tasks,
  };
};

export const listSprintTasks = async (teamId: string, sprintId: string) => {
  const sprint = await prisma.sprint.findFirst({
    where: { id: sprintId, teamId },
    select: { id: true },
  });
  if (!sprint) return null;
  return prisma.task.findMany({
    where: { sprintId },
    select: taskSelect,
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
  });
};

export const listImpediments = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const where: Record<string, unknown> = {
    teamId,
    ...keysetWhere(query.cursor as never, query.updatedSince as never),
  };
  if (query.status) where.status = query.status;
  if (query.priority) where.priority = query.priority;
  if (query.sprintId) where.sprintId = query.sprintId;
  const rows = await prisma.impediment.findMany({
    where,
    select: {
      id: true,
      title: true,
      status: true,
      priority: true,
      ownerId: true,
      sprintId: true,
      targetDate: true,
      escalationCount: true,
      escalatedAt: true,
      resolvedAt: true,
      version: true,
      updatedAt: true,
      reportedByIntegration: { select: { id: true, name: true } },
      reportedBy: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getImpediment = (teamId: string, id: string) =>
  prisma.impediment.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      ownerId: true,
      sprintId: true,
      targetDate: true,
      resolution: true,
      resolvedAt: true,
      escalationCount: true,
      escalatedAt: true,
      version: true,
      updatedAt: true,
      reportedByIntegration: { select: { id: true, name: true } },
      reportedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  });

export const listIncrements = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const where: Record<string, unknown> = {
    teamId,
    ...keysetWhere(query.cursor as never, query.updatedSince as never),
  };
  if (query.sprintId) where.sprintId = query.sprintId;
  if (query.status) where.status = query.status;
  const rows = await prisma.increment.findMany({
    where,
    select: {
      id: true,
      sprintId: true,
      name: true,
      status: true,
      totalStoryPoints: true,
      integrationVerified: true,
      integrationVerificationBasis: true,
      usabilityVerified: true,
      deliveredAt: true,
      deliveryMethod: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getIncrement = (teamId: string, id: string) =>
  prisma.increment.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      sprintId: true,
      name: true,
      status: true,
      description: true,
      notes: true,
      totalStoryPoints: true,
      integrationVerified: true,
      integrationVerificationBasis: true,
      usabilityVerified: true,
      deliveredAt: true,
      deliveryMethod: true,
      updatedAt: true,
      pbis: { select: { pbi: { select: pbiSummary } } },
      integrationTestsAsCurrent: {
        select: { id: true, testName: true, result: true, testedAt: true },
      },
    },
  });

export const listGoals = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const where: Record<string, unknown> = {
    teamId,
    ...keysetWhere(query.cursor as never, query.updatedSince as never),
  };
  if (query.status) where.status = query.status;
  const rows = await prisma.productGoal.findMany({
    where,
    select: { id: true, title: true, status: true, targetDate: true, updatedAt: true },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getGoal = (teamId: string, id: string) =>
  prisma.productGoal.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      targetDate: true,
      successMetrics: true,
      strategicAlignment: true,
      updatedAt: true,
      _count: { select: { backlogItems: true, sprints: true } },
    },
  });

export const listSprintReviews = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const where: Record<string, unknown> = {
    teamId,
    ...keysetWhere(query.cursor as never, query.updatedSince as never),
  };
  if (query.sprintId) where.sprintId = query.sprintId;
  const rows = await prisma.sprintReview.findMany({
    where,
    select: {
      id: true,
      sprintId: true,
      reviewDate: true,
      summary: true,
      sprintGoalOutcome: true,
      status: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getSprintReview = (teamId: string, id: string) =>
  prisma.sprintReview.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      sprintId: true,
      reviewDate: true,
      summary: true,
      sprintGoal: true,
      sprintGoalOutcome: true,
      sprintGoalNote: true,
      status: true,
      updatedAt: true,
      backlogAdjustments: {
        select: { id: true, pbiId: true, action: true, description: true, reason: true },
      },
      attendees: { select: { id: true, name: true, role: true } },
      stakeholderFeedbacks: {
        select: { id: true, authorName: true, content: true, category: true },
      },
    },
  });

export const listRetrospectives = async (
  teamId: string,
  query: Record<string, unknown>,
): Promise<ListResult<unknown>> => {
  const limit = parseLimit(query.limit);
  const where: Record<string, unknown> = {
    teamId,
    ...keysetWhere(query.cursor as never, query.updatedSince as never),
  };
  if (query.sprintId) where.sprintId = query.sprintId;
  const rows = await prisma.sprintRetrospective.findMany({
    where,
    select: {
      id: true,
      sprintId: true,
      retroDate: true,
      status: true,
      summary: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
  });
  return finish(rows, limit);
};

export const getRetrospective = (teamId: string, id: string) =>
  prisma.sprintRetrospective.findFirst({
    where: { id, teamId },
    select: {
      id: true,
      sprintId: true,
      retroDate: true,
      status: true,
      summary: true,
      dodEvolutionNotes: true,
      updatedAt: true,
      items: { select: { id: true, content: true, category: true, createdAt: true } },
      actionItems: {
        select: {
          id: true,
          title: true,
          description: true,
          status: true,
          dueDate: true,
          completedAt: true,
        },
      },
    },
  });

export const getTeam = async (teamId: string) => {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: {
      id: true,
      name: true,
      description: true,
      createdAt: true,
      updatedAt: true,
      productGoals: {
        where: { status: 'ACTIVE' },
        select: { id: true, title: true, targetDate: true },
        take: 1,
      },
    },
  });
  if (!team) return null;
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
    activeProductGoal: team.productGoals[0] ?? null,
  };
};

export const listTeamMembers = (teamId: string, includeEmail: boolean) =>
  prisma.teamMember.findMany({
    where: { teamId },
    select: {
      userId: true,
      role: true,
      joinedAt: true,
      user: {
        select: {
          firstName: true,
          lastName: true,
          ...(includeEmail ? { email: true } : {}),
        },
      },
    },
    orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
  });
