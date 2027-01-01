import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GATE_CODES } from '@scrumooth/shared';

import * as commands from '../../../domain/commands.js';

const TEAM_ID = '018f0000-0000-7000-8000-000000000001';
const CREDENTIAL_ID = '018f0000-0000-7000-8000-000000000002';
const USER_ID = '018f0000-0000-7000-8000-000000000003';
const GOAL_ID = '018f0000-0000-7000-8000-000000000004';
const PBI_ID = '018f0000-0000-7000-8000-000000000005';
const SPRINT_ID = '018f0000-0000-7000-8000-000000000006';
const TASK_ID = '018f0000-0000-7000-8000-000000000007';
const IMPEDIMENT_ID = '018f0000-0000-7000-8000-000000000008';

const actor: commands.IntegrationActor = {
  kind: 'integration',
  credentialId: CREDENTIAL_ID,
  teamId: TEAM_ID,
  scopes: ['backlog:write'],
};

const createFakeTx = () => ({
  $queryRaw: vi.fn().mockResolvedValue([]),
  $executeRaw: vi.fn().mockResolvedValue(0),
  productGoal: { findFirst: vi.fn() },
  productBacklogItem: {
    count: vi.fn().mockResolvedValue(0),
    aggregate: vi.fn().mockResolvedValue({ _max: { rank: 3 } }),
    create: vi.fn(),
    findFirst: vi.fn(),
    findFirstOrThrow: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
  sprint: {
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    findFirstOrThrow: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  generatedSprint: { findMany: vi.fn().mockResolvedValue([]) },
  task: {
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    findFirstOrThrow: vi.fn(),
    create: vi.fn(),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    update: vi.fn(),
  },
  sprintBacklogItem: {
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn(),
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  },
  doDItem: { count: vi.fn().mockResolvedValue(1) },
  teamMember: { findUnique: vi.fn(), findFirst: vi.fn() },
  impediment: { create: vi.fn(), findFirst: vi.fn(), findFirstOrThrow: vi.fn(), update: vi.fn() },
  integrationOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
});

type FakeTx = ReturnType<typeof createFakeTx>;
let tx: FakeTx;

const mocks = vi.hoisted(() => ({ $transaction: vi.fn() }));
vi.mock('../../../utils/prisma.js', () => ({ default: mocks }));

const set = (tx: FakeTx) => {
  mocks.$transaction.mockImplementation(async (fn: (client: FakeTx) => Promise<unknown>) => fn(tx));
};

const expectError = async (promise: Promise<unknown>, code: string, status = 422) => {
  const expected = GATE_CODES[code as keyof typeof GATE_CODES] ?? code;
  await expect(promise).rejects.toMatchObject({ code: expected, statusCode: status });
};

const plannedSprint = () => {
  tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'PLANNED', version: 1 });
};

describe('integration domain commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx = createFakeTx();
    set(tx);
    tx.productGoal.findFirst.mockResolvedValue({ id: GOAL_ID, status: 'ACTIVE' });
    tx.productBacklogItem.create.mockResolvedValue({ id: PBI_ID, version: 1, title: 'PBI' });
    tx.productBacklogItem.findFirst.mockResolvedValue({ id: PBI_ID });
    tx.productBacklogItem.findMany.mockResolvedValue([{ id: PBI_ID, status: 'READY' }]);
    tx.productBacklogItem.findFirstOrThrow.mockResolvedValue({
      id: PBI_ID,
      version: 1,
      status: 'NEW',
    });
    tx.sprint.findFirst.mockResolvedValue(null);
    tx.impediment.findFirst.mockResolvedValue({ id: IMPEDIMENT_ID });
    tx.productBacklogItem.update.mockResolvedValue({ id: PBI_ID, version: 2 });
    tx.sprint.create.mockResolvedValue({ id: SPRINT_ID, version: 1 });
    tx.sprint.update.mockResolvedValue({ id: SPRINT_ID, version: 2 });
    tx.sprint.findFirstOrThrow.mockResolvedValue({
      id: SPRINT_ID,
      version: 1,
      status: 'PLANNED',
      startDate: new Date('2027-01-01'),
      endDate: new Date('2027-01-14'),
    });
    tx.sprint.findUniqueOrThrow.mockResolvedValue({ id: SPRINT_ID, version: 3 });
    tx.task.create.mockResolvedValue({ id: TASK_ID, version: 1 });
    tx.task.update.mockResolvedValue({ id: TASK_ID, version: 2 });
    tx.task.findFirst.mockResolvedValue({ id: TASK_ID, version: 1 });
    tx.sprintBacklogItem.findUnique.mockResolvedValue({ id: 'item-1' });
    tx.teamMember.findUnique.mockResolvedValue({ id: 'member-1' });
    tx.teamMember.findFirst.mockResolvedValue({ userId: USER_ID });
    tx.impediment.create.mockResolvedValue({ id: IMPEDIMENT_ID, version: 1 });
    tx.impediment.findFirstOrThrow.mockResolvedValue({
      id: IMPEDIMENT_ID,
      version: 1,
      status: 'OPEN',
      resolution: null,
      resolvedAt: null,
    });
    tx.impediment.update.mockResolvedValue({ id: IMPEDIMENT_ID, version: 2 });
  });

  describe('resolveActiveGoal through createPbi', () => {
    it('uses an explicit active goal, rejects missing or inactive goals and missing active goal', async () => {
      tx.productGoal.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: GOAL_ID, status: 'PAUSED' })
        .mockResolvedValueOnce(null);
      await expectError(
        commands.createPbi(actor, { title: 'A', goalId: GOAL_ID }),
        'DOMAIN_RULE_VIOLATION',
      );
      await expect(
        commands.createPbi(actor, { title: 'A', goalId: GOAL_ID }),
      ).rejects.toMatchObject({
        code: 'PRODUCT_GOAL_NOT_ACTIVE',
        statusCode: 422,
      });
      await expectError(commands.createPbi(actor, { title: 'A' }), 'ACTIVE_GOAL_REQUIRED');
    });

    it('enforces backlog capacity and defaults rank to 1', async () => {
      tx.productBacklogItem.count.mockResolvedValueOnce(200);
      await expectError(commands.createPbi(actor, { title: 'A' }), 'CAPACITY_EXCEEDED');

      tx.productBacklogItem.aggregate.mockResolvedValueOnce({ _max: { rank: null } });
      const created = await commands.createPbi(actor, {
        title: 'A',
        description: null,
        priority: 'MUST_HAVE',
        storyPoints: null,
        businessValue: null,
        labels: [],
        acceptanceCriteria: null,
      });
      expect(created.id).toBe(PBI_ID);
      expect(tx.productBacklogItem.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ rank: 1, goalId: GOAL_ID, description: null }),
      });
    });
  });

  describe('updatePbi', () => {
    it('returns 404 for missing items and rejects edits to DONE items', async () => {
      tx.productBacklogItem.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.updatePbi(actor, PBI_ID, 1, { title: 'A' }),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.productBacklogItem.findFirstOrThrow.mockResolvedValueOnce({
        id: PBI_ID,
        version: 1,
        status: 'DONE',
      });
      await expectError(commands.updatePbi(actor, PBI_ID, 1, { title: 'A' }), 'PBI_LOCKED');
    });

    it('resolves an explicit goal and applies every optional field', async () => {
      tx.productGoal.findFirst.mockResolvedValueOnce({ id: GOAL_ID, status: 'ACTIVE' });
      await commands.updatePbi(actor, PBI_ID, 1, {
        title: 'New',
        description: 'D',
        priority: 'MUST_HAVE',
        storyPoints: 5,
        businessValue: 8,
        labels: ['api'],
        acceptanceCriteria: 'AC',
        goalId: GOAL_ID,
      });
      expect(tx.productBacklogItem.update).toHaveBeenCalledWith({
        where: { id: PBI_ID },
        data: expect.objectContaining({
          title: 'New',
          description: 'D',
          priority: 'MUST_HAVE',
          storyPoints: 5,
          businessValue: 8,
          labels: ['api'],
          acceptanceCriteria: 'AC',
          goalId: GOAL_ID,
          updatedBy: null,
        }),
      });
    });
  });

  describe('assertSprintContainer and sprint commands', () => {
    it('rejects invalid duration, overlapping sprints and non-contiguous ranges', async () => {
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.createSprint(actor, {
          name: 'Too long',
          startDate: '2027-01-01',
          endDate: '2027-06-01',
        }),
        'SPRINT_DURATION_LIMIT',
      );
      await expectError(
        commands.createSprint(actor, {
          name: 'Backwards',
          startDate: '2027-01-14',
          endDate: '2027-01-01',
        }),
        'SPRINT_DURATION_LIMIT',
      );
      await expectError(
        commands.createSprint(actor, {
          name: 'Bad date',
          startDate: 'not-a-date',
          endDate: '2027-01-14',
        }),
        'VALIDATION_ERROR',
      );

      tx.sprint.findMany.mockResolvedValueOnce([
        {
          id: 'other',
          name: 'Existing',
          startDate: new Date('2027-01-05'),
          endDate: new Date('2027-01-19'),
        },
      ]);
      await expectError(
        commands.createSprint(actor, {
          name: 'Overlap',
          startDate: '2027-01-01',
          endDate: '2027-01-14',
        }),
        'SPRINT_DATES_OVERLAP',
      );

      tx.sprint.findMany.mockResolvedValueOnce([
        {
          id: 'other',
          name: 'Preceding',
          startDate: new Date('2026-01-01'),
          endDate: new Date('2026-01-14'),
        },
      ]);
      await expectError(
        commands.createSprint(actor, {
          name: 'Gap after',
          startDate: '2027-01-01',
          endDate: '2027-01-14',
        }),
        'SPRINT_NOT_CONTIGUOUS',
      );

      tx.sprint.findMany.mockResolvedValueOnce([
        {
          id: 'other',
          name: 'Following',
          startDate: new Date('2028-01-01'),
          endDate: new Date('2028-01-14'),
        },
      ]);
      await expectError(
        commands.createSprint(actor, {
          name: 'Gap before',
          startDate: '2027-01-01',
          endDate: '2027-01-14',
        }),
        'SPRINT_NOT_CONTIGUOUS',
      );

      tx.generatedSprint.findMany.mockResolvedValueOnce([
        {
          id: 'generated',
          name: 'Generated',
          startDate: new Date('2027-01-05'),
          endDate: new Date('2027-01-19'),
        },
      ]);
      await expectError(
        commands.createSprint(actor, {
          name: 'Generated overlap',
          startDate: '2027-01-01',
          endDate: '2027-01-14',
        }),
        'SPRINT_DATES_OVERLAP',
      );
    });

    it('blocks createSprint when an active sprint exists and applies all create/update fields', async () => {
      tx.sprint.findFirst.mockResolvedValueOnce({ id: SPRINT_ID });
      await expectError(
        commands.createSprint(actor, {
          name: 'Second',
          startDate: '2027-01-01',
          endDate: '2027-01-14',
        }),
        'ACTIVE_SPRINT_EXISTS',
      );

      const created = await commands.createSprint(actor, {
        name: 'First',
        startDate: new Date('2027-01-01'),
        endDate: new Date('2027-01-14'),
        sprintGoal: 'Deliver value',
        goalId: GOAL_ID,
      });
      expect(tx.sprint.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          sprintGoal: 'Deliver value',
          goalId: GOAL_ID,
          status: 'PLANNED',
        }),
      });
      expect(created.id).toBe(SPRINT_ID);
    });

    it('covers updateSprint missing, non-planned, bad range and complete field update', async () => {
      plannedSprint();
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.updateSprint(actor, SPRINT_ID, 1, { name: 'X' }),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.sprint.findFirstOrThrow.mockResolvedValueOnce({
        id: SPRINT_ID,
        version: 1,
        status: 'ACTIVE',
      });
      await expectError(
        commands.updateSprint(actor, SPRINT_ID, 1, { name: 'X' }),
        'SPRINT_GOAL_LOCKED',
      );
      await expectError(
        commands.updateSprint(actor, SPRINT_ID, 1, {
          startDate: '2027-01-14',
          endDate: '2027-01-01',
        }),
        'SPRINT_DURATION_LIMIT',
      );
      await expectError(
        commands.updateSprint(actor, SPRINT_ID, 1, { startDate: 'invalid' }),
        'VALIDATION_ERROR',
      );

      await commands.updateSprint(actor, SPRINT_ID, 1, {
        name: 'Renamed',
        startDate: '2027-01-02',
        endDate: '2027-01-15',
        sprintGoal: 'New goal',
        goalId: GOAL_ID,
      });
      expect(tx.sprint.update).toHaveBeenCalledWith({
        where: { id: SPRINT_ID },
        data: expect.objectContaining({
          name: 'Renamed',
          startDate: new Date('2027-01-02'),
          endDate: new Date('2027-01-15'),
          sprintGoal: 'New goal',
          goalId: GOAL_ID,
        }),
      });
    });
  });

  describe('replacePlannedSprintItems', () => {
    it('covers missing sprint, non-planned sprint, duplicates, missing PBIs, not-ready items and missing DoD', async () => {
      plannedSprint();
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID]),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'ACTIVE', version: 1 });
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID]),
        'SPRINT_NOT_PLANNED',
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'PLANNED', version: 1 });
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID, PBI_ID]),
        'VALIDATION_ERROR',
      );
      tx.productBacklogItem.findMany.mockResolvedValueOnce([]);
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID]),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.productBacklogItem.findMany.mockResolvedValueOnce([{ id: PBI_ID, status: 'NEW' }]);
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID]),
        'PBI_NOT_READY',
      );
      tx.productBacklogItem.findMany.mockResolvedValueOnce([{ id: PBI_ID, status: 'READY' }]);
      tx.doDItem.count.mockResolvedValueOnce(0);
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID]),
        'DOD_REQUIRED',
      );
      tx.productBacklogItem.findMany.mockResolvedValue([{ id: PBI_ID, status: 'READY' }]);
    });

    it('rejects removal when tasks exist and otherwise removes, adds and emits outbox events', async () => {
      plannedSprint();
      tx.productBacklogItem.findMany.mockResolvedValue([]);
      tx.sprintBacklogItem.findMany.mockResolvedValueOnce([{ id: 'old-item', pbiId: PBI_ID }]);
      tx.task.findFirst.mockResolvedValueOnce({ id: TASK_ID });
      await expectError(
        commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, []),
        'BACKLOG_ITEM_HAS_TASKS',
        409,
      );

      tx.sprintBacklogItem.findMany.mockResolvedValueOnce([{ id: 'old-item', pbiId: PBI_ID }]);
      tx.task.findFirst.mockResolvedValueOnce(null);
      const removed = await commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, []);
      expect(removed.id).toBe(SPRINT_ID);
      expect(tx.sprintBacklogItem.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['old-item'] } },
      });
      expect(tx.sprintBacklogItem.createMany).not.toHaveBeenCalled();
      expect(tx.integrationOutboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: 'sprint_backlog_updated' }),
        }),
      );

      tx.sprintBacklogItem.findMany.mockResolvedValueOnce([]);
      tx.productBacklogItem.findMany.mockResolvedValueOnce([{ id: PBI_ID, status: 'READY' }]);
      await commands.replacePlannedSprintItems(actor, SPRINT_ID, 1, [PBI_ID]);
      expect(tx.sprintBacklogItem.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ sprintId: SPRINT_ID, pbiId: PBI_ID })],
      });
    });
  });

  describe('replacePlannedSprintTasks', () => {
    it('covers missing/non-planned sprint, size limit, invalid pbiId and assignee checks', async () => {
      plannedSprint();
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.replacePlannedSprintTasks(actor, SPRINT_ID, 1, []),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'COMPLETED', version: 1 });
      await expectError(
        commands.replacePlannedSprintTasks(actor, SPRINT_ID, 1, []),
        'SPRINT_NOT_PLANNED',
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'PLANNED', version: 1 });
      await expectError(
        commands.replacePlannedSprintTasks(
          actor,
          SPRINT_ID,
          1,
          Array.from({ length: 201 }, () => ({ pbiId: PBI_ID, title: 'T' })),
        ),
        'VALIDATION_ERROR',
      );
      await expectError(
        commands.replacePlannedSprintTasks(actor, SPRINT_ID, 1, [{ pbiId: PBI_ID, title: 'T' }]),
        'DOMAIN_RULE_VIOLATION',
      );
      tx.sprintBacklogItem.findMany.mockResolvedValueOnce([{ pbiId: PBI_ID }]);
      tx.teamMember.findUnique.mockResolvedValueOnce(null);
      await expectError(
        commands.replacePlannedSprintTasks(actor, SPRINT_ID, 1, [
          { pbiId: PBI_ID, title: 'T', assigneeId: USER_ID },
        ]),
        'DOMAIN_RULE_VIOLATION',
      );
    });

    it('replaces tasks and emits deletion/creation events with remaining-hours fallback', async () => {
      plannedSprint();
      tx.sprintBacklogItem.findMany.mockResolvedValue([{ pbiId: PBI_ID }]);
      tx.task.findMany.mockResolvedValueOnce([{ id: 'old-task' }]);
      const result = await commands.replacePlannedSprintTasks(actor, SPRINT_ID, 1, [
        { pbiId: PBI_ID, title: 'T', estimatedHours: 8, assigneeId: null },
      ]);
      expect(result.tasks).toHaveLength(1);
      expect(tx.task.deleteMany).toHaveBeenCalledWith({ where: { sprintId: SPRINT_ID } });
      expect(tx.task.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ estimatedHours: 8, remainingHours: 8, assigneeId: null }),
      });
      expect(tx.integrationOutboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: 'task_deleted', resourceId: 'old-task' }),
        }),
      );
    });
  });

  describe('createTask and updateTask', () => {
    it('covers missing/closed sprints and invalid PBI or assignee on createTask', async () => {
      plannedSprint();
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.createTask(actor, SPRINT_ID, { pbiId: PBI_ID, title: 'T' }),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'COMPLETED', version: 1 });
      await expectError(
        commands.createTask(actor, SPRINT_ID, { pbiId: PBI_ID, title: 'T' }),
        'SPRINT_NOT_OPEN',
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'ACTIVE', version: 1 });
      tx.sprintBacklogItem.findUnique.mockResolvedValueOnce(null);
      await expectError(
        commands.createTask(actor, SPRINT_ID, { pbiId: PBI_ID, title: 'T' }),
        'DOMAIN_RULE_VIOLATION',
      );
      tx.teamMember.findUnique.mockResolvedValueOnce(null);
      await expectError(
        commands.createTask(actor, SPRINT_ID, { pbiId: PBI_ID, title: 'T', assigneeId: USER_ID }),
        'DOMAIN_RULE_VIOLATION',
      );
      tx.teamMember.findUnique.mockResolvedValue({ id: 'member-1' });

      const created = await commands.createTask(actor, SPRINT_ID, {
        pbiId: PBI_ID,
        title: 'T',
        estimatedHours: 5,
        assigneeId: USER_ID,
      });
      expect(tx.task.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ remainingHours: 5, assigneeId: USER_ID }),
      });
      expect(created.sprintVersion).toBe(3);
    });

    it('covers missing sprint/task, assignee checks and all update fields including DONE', async () => {
      plannedSprint();
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.updateTask(actor, SPRINT_ID, TASK_ID, 1, { title: 'T' }),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'COMPLETED', version: 1 });
      await expectError(
        commands.updateTask(actor, SPRINT_ID, TASK_ID, 1, { title: 'T' }),
        'SPRINT_NOT_OPEN',
      );
      tx.sprint.findFirst.mockResolvedValue({ id: SPRINT_ID, status: 'ACTIVE', version: 1 });
      tx.task.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.updateTask(actor, SPRINT_ID, TASK_ID, 1, { title: 'T' }),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.teamMember.findUnique.mockResolvedValueOnce(null);
      await expectError(
        commands.updateTask(actor, SPRINT_ID, TASK_ID, 1, { assigneeId: USER_ID }),
        'DOMAIN_RULE_VIOLATION',
      );

      await commands.updateTask(actor, SPRINT_ID, TASK_ID, 1, {
        title: 'Renamed',
        description: 'D',
        assigneeId: null,
        status: 'DONE',
        estimatedHours: 4,
        remainingHours: 2,
      });
      expect(tx.task.update).toHaveBeenCalledWith({
        where: { id: TASK_ID },
        data: expect.objectContaining({
          title: 'Renamed',
          description: 'D',
          assigneeId: null,
          status: 'DONE',
          remainingHours: 0,
        }),
      });
    });
  });

  describe('createImpediment and updateImpediment', () => {
    it('covers sprint validation, owner fallback, target dates and resolution requirements', async () => {
      tx.sprint.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.createImpediment(actor, { title: 'I', description: 'D', sprintId: SPRINT_ID }),
        'DOMAIN_RULE_VIOLATION',
      );
      tx.sprint.findFirst.mockResolvedValueOnce({ status: 'CANCELLED' });
      await expectError(
        commands.createImpediment(actor, { title: 'I', description: 'D', sprintId: SPRINT_ID }),
        'DOMAIN_RULE_VIOLATION',
      );
      tx.teamMember.findUnique.mockResolvedValueOnce(null);
      await expectError(
        commands.createImpediment(actor, { title: 'I', description: 'D', ownerId: USER_ID }),
        'DOMAIN_RULE_VIOLATION',
      );
      await expectError(
        commands.createImpediment(actor, { title: 'I', description: 'D', targetDate: 'invalid' }),
        'VALIDATION_ERROR',
      );
      tx.teamMember.findFirst.mockResolvedValueOnce(null);
      tx.sprint.findFirst.mockResolvedValueOnce({ status: 'PLANNED' });
      const created = await commands.createImpediment(actor, {
        title: 'I',
        description: 'D',
        sprintId: SPRINT_ID,
        ownerId: USER_ID,
        priority: 'HIGH',
        targetDate: '2027-01-10',
      });
      expect(created.id).toBe(IMPEDIMENT_ID);
      expect(tx.impediment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          ownerId: USER_ID,
          priority: 'HIGH',
          targetDate: new Date('2027-01-10'),
          reportedByIntegrationId: CREDENTIAL_ID,
        }),
      });
      await commands.createImpediment(actor, { title: 'I2', description: 'D', targetDate: null });
      expect(tx.impediment.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ ownerId: null, targetDate: null, priority: 'MEDIUM' }),
      });
    });

    it('covers missing impediment, resolution gate and all update branches', async () => {
      tx.impediment.findFirst.mockResolvedValueOnce(null);
      await expectError(
        commands.updateImpediment(actor, IMPEDIMENT_ID, 1, { status: 'IN_PROGRESS' }),
        'RESOURCE_NOT_FOUND',
        404,
      );
      tx.teamMember.findUnique.mockResolvedValueOnce(null);
      await expectError(
        commands.updateImpediment(actor, IMPEDIMENT_ID, 1, { ownerId: USER_ID }),
        'DOMAIN_RULE_VIOLATION',
      );
      await expectError(
        commands.updateImpediment(actor, IMPEDIMENT_ID, 1, { status: 'RESOLVED' }),
        'IMPEDIMENT_TERMINAL_RESOLUTION_REQUIRED',
      );
      await commands.updateImpediment(actor, IMPEDIMENT_ID, 1, {
        status: 'RESOLVED',
        resolution: 'Fixed',
        ownerId: USER_ID,
        priority: 'LOW',
        targetDate: '2027-01-20',
      });
      expect(tx.impediment.update).toHaveBeenCalledWith({
        where: { id: IMPEDIMENT_ID },
        data: expect.objectContaining({
          status: 'RESOLVED',
          resolution: 'Fixed',
          ownerId: USER_ID,
          priority: 'LOW',
          targetDate: new Date('2027-01-20'),
          resolvedAt: expect.any(Date),
        }),
      });
      expect(tx.integrationOutboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ type: 'impediment_resolved' }) }),
      );

      tx.impediment.findFirstOrThrow.mockResolvedValueOnce({
        id: IMPEDIMENT_ID,
        version: 1,
        status: 'RESOLVED',
        resolution: 'Earlier fix',
        resolvedAt: new Date('2027-01-01'),
      });
      await commands.updateImpediment(actor, IMPEDIMENT_ID, 1, { status: 'IN_PROGRESS' });
      expect(tx.impediment.update).toHaveBeenLastCalledWith({
        where: { id: IMPEDIMENT_ID },
        data: expect.objectContaining({ status: 'IN_PROGRESS', resolvedAt: null }),
      });
    });
  });
});
