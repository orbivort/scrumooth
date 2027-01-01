import {
  GATE_CODES,
  SPRINT_CONTIGUITY_MAX_GAP_DAYS,
  SPRINT_MAX_DURATION_DAYS,
  contiguityGapDays,
  rangesOverlap,
  sprintDurationDays,
} from '@scrumooth/shared';

import { BACKLOG_CONFIG, isBacklogLimitEnabled } from '../config/backlog.config.js';
import {
  type ImpedimentPriority,
  type ImpedimentStatus,
  type MoSCoWPriority,
  type Prisma,
  type SprintStatus,
  type TaskStatus,
} from '../generated/prisma/client.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import type { ApiScope } from '../integration/constants.js';
import { IntegrationError, domainViolation } from '../integration/errors.js';
import { createOutboxEvent } from '../integration/outbox.js';

import { withDomainTransaction } from './transaction.js';

const prismaTransaction = withDomainTransaction;

export interface IntegrationActor {
  kind: 'integration';
  credentialId: string;
  teamId: string;
  scopes: ApiScope[];
}

interface LockedSprint {
  id: string;
  status: SprintStatus;
  version: number;
}

const notFound = (): never => {
  throw new IntegrationError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
};

const lockSprint = async (
  tx: Prisma.TransactionClient,
  sprintId: string,
  teamId: string,
): Promise<LockedSprint | null> => {
  await tx.$queryRaw`
    SELECT "id" FROM "sprints"
    WHERE "id" = ${sprintId}::uuid AND "teamId" = ${teamId}::uuid
    FOR UPDATE
  `;
  return tx.sprint.findFirst({
    where: { id: sprintId, teamId },
    select: { id: true, status: true, version: true },
  });
};

const lockPbi = async (
  tx: Prisma.TransactionClient,
  pbiId: string,
  teamId: string,
): Promise<{ id: string } | null> => {
  await tx.$queryRaw`
    SELECT "id" FROM "product_backlog_items"
    WHERE "id" = ${pbiId}::uuid AND "teamId" = ${teamId}::uuid
    FOR UPDATE
  `;
  return tx.productBacklogItem.findFirst({ where: { id: pbiId, teamId }, select: { id: true } });
};

const lockImpediment = async (
  tx: Prisma.TransactionClient,
  id: string,
  teamId: string,
): Promise<{ id: string } | null> => {
  await tx.$queryRaw`
    SELECT "id" FROM "impediments"
    WHERE "id" = ${id}::uuid AND "teamId" = ${teamId}::uuid
    FOR UPDATE
  `;
  return tx.impediment.findFirst({ where: { id, teamId }, select: { id: true } });
};

const assertVersion = (expected: number | undefined, actual: number): void => {
  if (expected !== undefined && expected !== actual) {
    throw new IntegrationError(412, 'PRECONDITION_FAILED', 'Resource has changed; re-read it');
  }
};

const resolveActiveGoal = async (
  tx: Prisma.TransactionClient,
  teamId: string,
  goalId?: string | null,
): Promise<string> => {
  if (goalId) {
    const goal = await tx.productGoal.findFirst({
      where: { id: goalId, teamId },
      select: { id: true, status: true },
    });
    if (!goal) throw domainViolation('DOMAIN_RULE_VIOLATION', 'Product Goal not found for team');
    if (goal.status !== 'ACTIVE') {
      throw domainViolation('PRODUCT_GOAL_NOT_ACTIVE', 'Product Goal is not active');
    }
    return goal.id;
  }
  const active = await tx.productGoal.findFirst({
    where: { teamId, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (!active) {
    throw domainViolation('ACTIVE_GOAL_REQUIRED', 'The team has no active Product Goal');
  }
  return active.id;
};

const assertSprintContainer = async (
  tx: Prisma.TransactionClient,
  teamId: string,
  range: { start: Date; end: Date },
  excludeSprintIds: string[] = [],
): Promise<void> => {
  const duration = sprintDurationDays(range.start, range.end);
  if (duration === null || duration > SPRINT_MAX_DURATION_DAYS) {
    throw domainViolation(
      GATE_CODES.SPRINT_DURATION_LIMIT,
      'Sprint dates must define a duration of one month or less',
    );
  }

  const [sprints, generatedSprints] = await Promise.all([
    tx.sprint.findMany({
      where: {
        teamId,
        status: { in: ['DRAFT', 'PLANNED', 'ACTIVE', 'COMPLETED'] },
        ...(excludeSprintIds.length ? { id: { notIn: excludeSprintIds } } : {}),
      },
      select: { id: true, name: true, startDate: true, endDate: true },
    }),
    tx.generatedSprint.findMany({
      where: { teamId, sprintId: null, status: { not: 'CANCELLED' } },
      select: { id: true, name: true, startDate: true, endDate: true },
    }),
  ]);

  const occupied = [
    ...sprints.map((sprint) => ({
      ...sprint,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
    })),
    ...generatedSprints.map((sprint) => ({
      ...sprint,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
    })),
  ];
  for (const entry of occupied) {
    if (
      rangesOverlap(
        { start: range.start, end: range.end },
        { start: entry.startDate, end: entry.endDate },
      )
    ) {
      throw domainViolation(GATE_CODES.SPRINT_DATES_OVERLAP, 'Sprint dates overlap another Sprint');
    }
  }

  for (const entry of occupied) {
    if (entry.endDate < range.start) {
      const gap = contiguityGapDays(entry.endDate, range.start);
      if (gap === null || gap > SPRINT_CONTIGUITY_MAX_GAP_DAYS) {
        throw domainViolation(
          GATE_CODES.SPRINT_NOT_CONTIGUOUS,
          'Sprint leaves Sprint-less time after a preceding Sprint',
        );
      }
    } else if (entry.startDate > range.end) {
      const gap = contiguityGapDays(range.end, entry.startDate);
      if (gap === null || gap > SPRINT_CONTIGUITY_MAX_GAP_DAYS) {
        throw domainViolation(
          GATE_CODES.SPRINT_NOT_CONTIGUOUS,
          'Sprint leaves Sprint-less time before a following Sprint',
        );
      }
    }
  }
};

const parseDate = (value: string | Date): Date => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw domainViolation('VALIDATION_ERROR', 'Invalid date');
  }
  return date;
};

const assertTeamMember = async (
  tx: Prisma.TransactionClient,
  teamId: string,
  userId: string | null | undefined,
): Promise<void> => {
  if (!userId) return;
  const member = await tx.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
    select: { id: true },
  });
  if (!member) throw domainViolation('DOMAIN_RULE_VIOLATION', 'Assignee is not a team member');
};

export interface CreatePbiInput {
  title: string;
  description?: string | null;
  priority?: MoSCoWPriority;
  storyPoints?: number | null;
  businessValue?: number | null;
  labels?: string[];
  acceptanceCriteria?: string | null;
  goalId?: string;
}

export const createPbi = (actor: IntegrationActor, input: CreatePbiInput) =>
  prismaTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`integration-backlog:${actor.teamId}`}))`;
    const goalId = await resolveActiveGoal(tx, actor.teamId, input.goalId);
    if (isBacklogLimitEnabled()) {
      const count = await tx.productBacklogItem.count({ where: { goalId } });
      if (count + 1 > BACKLOG_CONFIG.MAX_ITEMS_PER_GOAL) {
        throw domainViolation(GATE_CODES.CAPACITY_EXCEEDED, 'Product Goal capacity exceeded');
      }
    }
    const max = await tx.productBacklogItem.aggregate({
      where: { teamId: actor.teamId },
      _max: { rank: true },
    });
    const pbi = await tx.productBacklogItem.create({
      data: {
        id: generateUUIDv7(),
        teamId: actor.teamId,
        goalId,
        title: input.title,
        description: input.description ?? null,
        priority: input.priority ?? 'COULD_HAVE',
        storyPoints: input.storyPoints ?? null,
        businessValue: input.businessValue ?? null,
        labels: input.labels ?? [],
        acceptanceCriteria: input.acceptanceCriteria ?? null,
        status: 'NEW',
        rank: (max._max.rank ?? 0) + 1,
        createdBy: null,
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'backlog_item_created',
      resourceType: 'backlog_item',
      resourceId: pbi.id,
      resourceVersion: pbi.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return pbi;
  });

export interface UpdatePbiInput {
  title?: string;
  description?: string | null;
  priority?: MoSCoWPriority;
  storyPoints?: number | null;
  businessValue?: number | null;
  labels?: string[];
  acceptanceCriteria?: string | null;
  goalId?: string;
}

export const updatePbi = (
  actor: IntegrationActor,
  pbiId: string,
  expectedVersion: number,
  input: UpdatePbiInput,
) =>
  prismaTransaction(async (tx) => {
    if (!(await lockPbi(tx, pbiId, actor.teamId))) return notFound();
    const existing = await tx.productBacklogItem.findFirstOrThrow({
      where: { id: pbiId, teamId: actor.teamId },
    });
    assertVersion(expectedVersion, existing.version);
    if (existing.status === 'DONE') {
      throw domainViolation('PBI_LOCKED', 'Done items cannot be modified');
    }
    let goalId: string | undefined;
    if (input.goalId) goalId = await resolveActiveGoal(tx, actor.teamId, input.goalId);
    const updated = await tx.productBacklogItem.update({
      where: { id: pbiId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.storyPoints !== undefined ? { storyPoints: input.storyPoints } : {}),
        ...(input.businessValue !== undefined ? { businessValue: input.businessValue } : {}),
        ...(input.labels !== undefined ? { labels: input.labels } : {}),
        ...(input.acceptanceCriteria !== undefined
          ? { acceptanceCriteria: input.acceptanceCriteria }
          : {}),
        ...(goalId ? { goalId } : {}),
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'backlog_item_updated',
      resourceType: 'backlog_item',
      resourceId: updated.id,
      resourceVersion: updated.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return updated;
  });

export interface CreateSprintInput {
  name: string;
  startDate: string | Date;
  endDate: string | Date;
  sprintGoal?: string | null;
  goalId?: string;
}

export const createSprint = (actor: IntegrationActor, input: CreateSprintInput) =>
  prismaTransaction(async (tx) => {
    const active = await tx.sprint.findFirst({
      where: { teamId: actor.teamId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (active)
      throw domainViolation('ACTIVE_SPRINT_EXISTS', 'The team already has an active Sprint');
    const startDate = parseDate(input.startDate);
    const endDate = parseDate(input.endDate);
    if (endDate <= startDate) {
      throw domainViolation(GATE_CODES.SPRINT_DURATION_LIMIT, 'Sprint end must be after start');
    }
    await assertSprintContainer(tx, actor.teamId, { start: startDate, end: endDate });
    let goalId: string | undefined;
    if (input.goalId) goalId = await resolveActiveGoal(tx, actor.teamId, input.goalId);
    const sprint = await tx.sprint.create({
      data: {
        id: generateUUIDv7(),
        teamId: actor.teamId,
        name: input.name,
        startDate,
        endDate,
        sprintGoal: input.sprintGoal ?? null,
        goalId: goalId ?? null,
        status: 'PLANNED',
        createdBy: null,
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'sprint_created',
      resourceType: 'sprint',
      resourceId: sprint.id,
      resourceVersion: sprint.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return sprint;
  });

export interface UpdateSprintInput {
  name?: string;
  startDate?: string | Date;
  endDate?: string | Date;
  sprintGoal?: string | null;
  goalId?: string;
}

export const updateSprint = (
  actor: IntegrationActor,
  sprintId: string,
  expectedVersion: number,
  input: UpdateSprintInput,
) =>
  prismaTransaction(async (tx) => {
    const sprint = await lockSprint(tx, sprintId, actor.teamId);
    if (!sprint) return notFound();
    const existing = await tx.sprint.findFirstOrThrow({
      where: { id: sprintId, teamId: actor.teamId },
    });
    assertVersion(expectedVersion, existing.version);
    if (existing.status !== 'PLANNED') {
      throw domainViolation(GATE_CODES.SPRINT_GOAL_LOCKED, 'Only planned Sprints can be updated');
    }
    const startDate = input.startDate ? parseDate(input.startDate) : existing.startDate;
    const endDate = input.endDate ? parseDate(input.endDate) : existing.endDate;
    if (endDate <= startDate) {
      throw domainViolation(GATE_CODES.SPRINT_DURATION_LIMIT, 'Sprint end must be after start');
    }
    await assertSprintContainer(tx, actor.teamId, { start: startDate, end: endDate }, [sprintId]);
    let goalId: string | undefined;
    if (input.goalId) goalId = await resolveActiveGoal(tx, actor.teamId, input.goalId);
    const updated = await tx.sprint.update({
      where: { id: sprintId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.startDate !== undefined ? { startDate } : {}),
        ...(input.endDate !== undefined ? { endDate } : {}),
        ...(input.sprintGoal !== undefined ? { sprintGoal: input.sprintGoal } : {}),
        ...(goalId ? { goalId } : {}),
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'sprint_updated',
      resourceType: 'sprint',
      resourceId: updated.id,
      resourceVersion: updated.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return updated;
  });

export const replacePlannedSprintItems = (
  actor: IntegrationActor,
  sprintId: string,
  expectedVersion: number,
  pbiIds: string[],
) =>
  prismaTransaction(async (tx) => {
    const sprint = await lockSprint(tx, sprintId, actor.teamId);
    if (!sprint) return notFound();
    assertVersion(expectedVersion, sprint.version);
    if (sprint.status !== 'PLANNED') {
      throw domainViolation(
        'SPRINT_NOT_PLANNED',
        'Sprint Backlog items can only be replaced on a PLANNED Sprint',
      );
    }
    if (new Set(pbiIds).size !== pbiIds.length) {
      throw domainViolation('VALIDATION_ERROR', 'Duplicate pbiId in replacement set');
    }
    const pbis = await tx.productBacklogItem.findMany({
      where: { id: { in: pbiIds }, teamId: actor.teamId },
      select: { id: true, status: true },
    });
    if (pbis.length !== pbiIds.length) return notFound();
    if (pbis.some((pbi) => pbi.status !== 'READY')) {
      throw domainViolation(
        GATE_CODES.PBI_NOT_READY,
        'Only READY Product Backlog items can be planned',
      );
    }
    const dodCount = await tx.doDItem.count({
      where: { isActive: true, definitionOfDone: { teamId: actor.teamId } },
    });
    if (dodCount === 0) {
      throw domainViolation(GATE_CODES.DOD_REQUIRED, 'The team has no active Definition of Done');
    }

    const current = await tx.sprintBacklogItem.findMany({
      where: { sprintId },
      select: { id: true, pbiId: true },
    });
    const desired = new Set(pbiIds);
    const currentIds = new Set(current.map((item) => item.pbiId));
    const removed = current.filter((item) => !desired.has(item.pbiId));
    if (removed.length) {
      const task = await tx.task.findFirst({
        where: { sprintId, pbiId: { in: removed.map((item) => item.pbiId) } },
        select: { id: true },
      });
      if (task) {
        throw new IntegrationError(
          409,
          'BACKLOG_ITEM_HAS_TASKS',
          'Remove or reassign the tasks of a Product Backlog item before removing it',
        );
      }
      await tx.sprintBacklogItem.deleteMany({ where: { id: { in: removed.map((i) => i.id) } } });
    }
    const added = pbiIds.filter((pbiId) => !currentIds.has(pbiId));
    if (added.length) {
      await tx.sprintBacklogItem.createMany({
        data: added.map((pbiId) => ({
          id: generateUUIDv7(),
          sprintId,
          pbiId,
          createdBy: null,
        })),
      });
    }
    const updatedSprint = await tx.sprint.findUniqueOrThrow({ where: { id: sprintId } });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'sprint_backlog_updated',
      resourceType: 'sprint',
      resourceId: sprintId,
      resourceVersion: updatedSprint.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: ['items'],
    });
    return updatedSprint;
  });

export interface TaskReplacementInput {
  pbiId: string;
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  estimatedHours?: number | null;
  remainingHours?: number | null;
}

export const replacePlannedSprintTasks = (
  actor: IntegrationActor,
  sprintId: string,
  expectedVersion: number,
  tasks: TaskReplacementInput[],
) =>
  prismaTransaction(async (tx) => {
    const sprint = await lockSprint(tx, sprintId, actor.teamId);
    if (!sprint) return notFound();
    assertVersion(expectedVersion, sprint.version);
    if (sprint.status !== 'PLANNED') {
      throw domainViolation(
        'SPRINT_NOT_PLANNED',
        'Sprint Backlog tasks can only be replaced on a PLANNED Sprint',
      );
    }
    if (tasks.length > 200) {
      throw domainViolation('VALIDATION_ERROR', 'A maximum of 200 tasks can be replaced');
    }
    const itemPbis = await tx.sprintBacklogItem.findMany({
      where: { sprintId },
      select: { pbiId: true },
    });
    const itemSet = new Set(itemPbis.map((item) => item.pbiId));
    for (const task of tasks) {
      if (!itemSet.has(task.pbiId)) {
        throw domainViolation('DOMAIN_RULE_VIOLATION', 'Task pbiId is not in the Sprint Backlog');
      }
      await assertTeamMember(tx, actor.teamId, task.assigneeId);
    }
    const old = await tx.task.findMany({ where: { sprintId }, select: { id: true } });
    await tx.task.deleteMany({ where: { sprintId } });
    for (const { id } of old) {
      await createOutboxEvent(tx, {
        teamId: actor.teamId,
        type: 'task_deleted',
        resourceType: 'task',
        resourceId: id,
        resourceVersion: null,
        actor: { kind: 'integration', credentialId: actor.credentialId },
      });
    }
    const created: Array<{ id: string; version: number }> = [];
    for (const task of tasks) {
      const row = await tx.task.create({
        data: {
          id: generateUUIDv7(),
          sprintId,
          pbiId: task.pbiId,
          title: task.title,
          description: task.description ?? null,
          assigneeId: task.assigneeId ?? null,
          estimatedHours: task.estimatedHours ?? null,
          remainingHours: task.remainingHours ?? task.estimatedHours ?? null,
          status: 'TODO',
          createdBy: null,
          updatedBy: null,
        },
      });
      created.push({ id: row.id, version: row.version });
      await createOutboxEvent(tx, {
        teamId: actor.teamId,
        type: 'task_created',
        resourceType: 'task',
        resourceId: row.id,
        resourceVersion: row.version,
        actor: { kind: 'integration', credentialId: actor.credentialId },
        changedFields: Object.keys(task),
      });
    }
    const updatedSprint = await tx.sprint.findUniqueOrThrow({ where: { id: sprintId } });
    return { sprint: updatedSprint, tasks: created };
  });

export interface CreateTaskInput {
  pbiId: string;
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  estimatedHours?: number | null;
  remainingHours?: number | null;
}

export const createTask = (actor: IntegrationActor, sprintId: string, input: CreateTaskInput) =>
  prismaTransaction(async (tx) => {
    const sprint = await lockSprint(tx, sprintId, actor.teamId);
    if (!sprint) return notFound();
    if (sprint.status !== 'PLANNED' && sprint.status !== 'ACTIVE') {
      throw domainViolation(
        'SPRINT_NOT_OPEN',
        'Tasks can only be changed on planned or active Sprints',
      );
    }
    const item = await tx.sprintBacklogItem.findUnique({
      where: { sprintId_pbiId: { sprintId, pbiId: input.pbiId } },
      select: { id: true },
    });
    if (!item)
      throw domainViolation('DOMAIN_RULE_VIOLATION', 'Task pbiId is not in the Sprint Backlog');
    await assertTeamMember(tx, actor.teamId, input.assigneeId);
    const task = await tx.task.create({
      data: {
        id: generateUUIDv7(),
        sprintId,
        pbiId: input.pbiId,
        title: input.title,
        description: input.description ?? null,
        assigneeId: input.assigneeId ?? null,
        estimatedHours: input.estimatedHours ?? null,
        remainingHours: input.remainingHours ?? input.estimatedHours ?? null,
        status: 'TODO',
        createdBy: null,
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'task_created',
      resourceType: 'task',
      resourceId: task.id,
      resourceVersion: task.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return {
      task,
      sprintVersion: (await tx.sprint.findUniqueOrThrow({ where: { id: sprintId } })).version,
    };
  });

export interface UpdateTaskInput {
  title?: string;
  description?: string | null;
  assigneeId?: string | null;
  status?: TaskStatus;
  estimatedHours?: number | null;
  remainingHours?: number | null;
}

export const updateTask = (
  actor: IntegrationActor,
  sprintId: string,
  taskId: string,
  expectedVersion: number,
  input: UpdateTaskInput,
) =>
  prismaTransaction(async (tx) => {
    const sprint = await lockSprint(tx, sprintId, actor.teamId);
    if (!sprint) return notFound();
    if (sprint.status !== 'PLANNED' && sprint.status !== 'ACTIVE') {
      throw domainViolation(
        'SPRINT_NOT_OPEN',
        'Tasks can only be changed on planned or active Sprints',
      );
    }
    await tx.$queryRaw`
      SELECT "id" FROM "tasks" WHERE "id" = ${taskId}::uuid AND "sprintId" = ${sprintId}::uuid FOR UPDATE
    `;
    const existing = await tx.task.findFirst({ where: { id: taskId, sprintId } });
    if (!existing) return notFound();
    assertVersion(expectedVersion, existing.version);
    if (input.assigneeId !== undefined) {
      await assertTeamMember(tx, actor.teamId, input.assigneeId);
    }
    const updated = await tx.task.update({
      where: { id: taskId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.estimatedHours !== undefined ? { estimatedHours: input.estimatedHours } : {}),
        ...(input.remainingHours !== undefined ? { remainingHours: input.remainingHours } : {}),
        ...(input.status === 'DONE' ? { remainingHours: 0 } : {}),
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'task_updated',
      resourceType: 'task',
      resourceId: updated.id,
      resourceVersion: updated.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return {
      task: updated,
      sprintVersion: (await tx.sprint.findUniqueOrThrow({ where: { id: sprintId } })).version,
    };
  });

export interface CreateImpedimentInput {
  title: string;
  description: string;
  priority?: ImpedimentPriority;
  sprintId?: string | null;
  ownerId?: string | null;
  targetDate?: string | null;
}

const dateOnly = (value: string | null | undefined): Date | null => {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw domainViolation('VALIDATION_ERROR', 'Invalid targetDate');
  return date;
};

export const createImpediment = (actor: IntegrationActor, input: CreateImpedimentInput) =>
  prismaTransaction(async (tx) => {
    if (input.sprintId) {
      const sprint = await tx.sprint.findFirst({
        where: { id: input.sprintId, teamId: actor.teamId },
        select: { status: true },
      });
      if (!sprint) throw domainViolation('DOMAIN_RULE_VIOLATION', 'Sprint not found for team');
      if (sprint.status === 'COMPLETED' || sprint.status === 'CANCELLED') {
        throw domainViolation('DOMAIN_RULE_VIOLATION', 'Sprint is closed');
      }
    }
    await assertTeamMember(tx, actor.teamId, input.ownerId);
    let ownerId = input.ownerId ?? null;
    if (!ownerId) {
      const sm = await tx.teamMember.findFirst({
        where: { teamId: actor.teamId, role: 'SCRUM_MASTER' },
        select: { userId: true },
      });
      ownerId = sm?.userId ?? null;
    }
    const impediment = await tx.impediment.create({
      data: {
        id: generateUUIDv7(),
        teamId: actor.teamId,
        sprintId: input.sprintId ?? null,
        title: input.title,
        description: input.description,
        reportedByIntegrationId: actor.credentialId,
        ownerId,
        priority: input.priority ?? 'MEDIUM',
        targetDate: dateOnly(input.targetDate),
        status: 'OPEN',
        createdBy: null,
        updatedBy: null,
      },
    });
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'impediment_created',
      resourceType: 'impediment',
      resourceId: impediment.id,
      resourceVersion: impediment.version,
      actor: { kind: 'integration', credentialId: actor.credentialId },
      changedFields: Object.keys(input),
    });
    return impediment;
  });

export interface UpdateImpedimentInput {
  status?: ImpedimentStatus;
  resolution?: string | null;
  ownerId?: string | null;
  priority?: ImpedimentPriority;
  targetDate?: string | null;
}

export const updateImpediment = (
  actor: IntegrationActor,
  id: string,
  expectedVersion: number,
  input: UpdateImpedimentInput,
) =>
  prismaTransaction(async (tx) => {
    if (!(await lockImpediment(tx, id, actor.teamId))) return notFound();
    const existing = await tx.impediment.findFirstOrThrow({
      where: { id, teamId: actor.teamId },
    });
    assertVersion(expectedVersion, existing.version);
    if (input.ownerId !== undefined) await assertTeamMember(tx, actor.teamId, input.ownerId);
    let resolvedAt = existing.resolvedAt;
    if (input.status !== undefined) {
      if (input.status === 'RESOLVED' || input.status === 'CLOSED') {
        const resolution = (input.resolution ?? existing.resolution ?? '').trim();
        if (!resolution) {
          throw domainViolation(
            GATE_CODES.IMPEDIMENT_TERMINAL_RESOLUTION_REQUIRED,
            'Resolving or closing requires a resolution',
          );
        }
        if (existing.status !== input.status || !resolvedAt) resolvedAt = new Date();
      } else {
        resolvedAt = null;
      }
    }
    const updated = await tx.impediment.update({
      where: { id },
      data: {
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.resolution !== undefined ? { resolution: input.resolution } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.targetDate !== undefined ? { targetDate: dateOnly(input.targetDate) } : {}),
        ...(input.status !== undefined ? { resolvedAt } : {}),
        updatedBy: null,
      },
    });
    const actorRef = { kind: 'integration' as const, credentialId: actor.credentialId };
    await createOutboxEvent(tx, {
      teamId: actor.teamId,
      type: 'impediment_updated',
      resourceType: 'impediment',
      resourceId: updated.id,
      resourceVersion: updated.version,
      actor: actorRef,
      changedFields: Object.keys(input),
    });
    if (
      input.status &&
      (input.status === 'RESOLVED' || input.status === 'CLOSED') &&
      existing.status !== input.status
    ) {
      await createOutboxEvent(tx, {
        teamId: actor.teamId,
        type: 'impediment_resolved',
        resourceType: 'impediment',
        resourceId: updated.id,
        resourceVersion: updated.version,
        actor: actorRef,
        changedFields: ['status'],
      });
    }
    return updated;
  });
