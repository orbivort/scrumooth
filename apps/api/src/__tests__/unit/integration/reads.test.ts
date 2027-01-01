import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as reads from '../../../integration/reads.js';

const mocks = vi.hoisted(() => ({
  pbiFindMany: vi.fn(),
  pbiFindFirst: vi.fn(),
  sprintFindMany: vi.fn(),
  sprintFindFirst: vi.fn(),
  taskFindMany: vi.fn(),
  impedimentFindMany: vi.fn(),
  impedimentFindFirst: vi.fn(),
  incrementFindMany: vi.fn(),
  incrementFindFirst: vi.fn(),
  goalFindMany: vi.fn(),
  goalFindFirst: vi.fn(),
  reviewFindMany: vi.fn(),
  reviewFindFirst: vi.fn(),
  retroFindMany: vi.fn(),
  retroFindFirst: vi.fn(),
  teamFindUnique: vi.fn(),
  memberFindMany: vi.fn(),
}));

vi.mock('../../../utils/prisma.js', () => ({
  default: {
    productBacklogItem: { findMany: mocks.pbiFindMany, findFirst: mocks.pbiFindFirst },
    sprint: { findMany: mocks.sprintFindMany, findFirst: mocks.sprintFindFirst },
    task: { findMany: mocks.taskFindMany },
    impediment: { findMany: mocks.impedimentFindMany, findFirst: mocks.impedimentFindFirst },
    increment: { findMany: mocks.incrementFindMany, findFirst: mocks.incrementFindFirst },
    productGoal: { findMany: mocks.goalFindMany, findFirst: mocks.goalFindFirst },
    sprintReview: { findMany: mocks.reviewFindMany, findFirst: mocks.reviewFindFirst },
    sprintRetrospective: { findMany: mocks.retroFindMany, findFirst: mocks.retroFindFirst },
    team: { findUnique: mocks.teamFindUnique },
    teamMember: { findMany: mocks.memberFindMany },
  },
}));

const ID = '018f0000-0000-7000-8000-000000000001';
const CURSOR = {
  updatedAt: new Date('2027-01-01T00:00:00.000Z'),
  id: ID,
};

const row = (index: number) => ({
  id: `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`,
  updatedAt: new Date(2027, 0, index),
});

describe('integration read queries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(mocks) as Array<keyof typeof mocks>) {
      mocks[key].mockResolvedValue([]);
    }
  });

  it('paginates backlog items with cursor, updatedSince and all filters', async () => {
    mocks.pbiFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const first = await reads.listBacklogItems(ID, {
      limit: '1',
      status: 'READY',
      goalId: ID,
      sprintId: ID,
      cursor: CURSOR,
      updatedSince: new Date('2026-12-01T00:00:00.000Z'),
    });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    expect(first.serverTime).toBeTruthy();
    expect(mocks.pbiFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          teamId: ID,
          status: 'READY',
          goalId: ID,
          sprintId: ID,
          OR: [
            { updatedAt: { gt: CURSOR.updatedAt } },
            { updatedAt: CURSOR.updatedAt, id: { gt: CURSOR.id } },
          ],
        }),
        take: 2,
      }),
    );
    mocks.pbiFindMany.mockResolvedValueOnce([row(1)]);
    const last = await reads.listBacklogItems(ID, { limit: '10' });
    expect(last.nextCursor).toBeNull();
    expect(mocks.pbiFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { teamId: ID }, take: 11 }),
    );

    await reads.getBacklogItem(ID, ID);
    expect(mocks.pbiFindFirst).toHaveBeenCalledWith({
      where: { id: ID, teamId: ID },
      select: expect.any(Object),
    });
  });

  it('reads sprints, sprint backlog and sprint tasks with status filtering', async () => {
    mocks.sprintFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const sprints = await reads.listSprints(ID, {
      limit: '1',
      status: 'ACTIVE',
      updatedSince: new Date('2026-01-01'),
    });
    expect(sprints.items).toHaveLength(1);
    expect(sprints.nextCursor).toBeTruthy();
    expect(mocks.sprintFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          teamId: ID,
          status: 'ACTIVE',
          updatedAt: { gt: new Date('2026-01-01') },
        }),
      }),
    );
    await reads.getSprint(ID, ID);
    expect(mocks.sprintFindFirst).toHaveBeenCalledWith({
      where: { id: ID, teamId: ID },
      select: expect.any(Object),
    });

    mocks.sprintFindFirst.mockResolvedValueOnce({
      id: ID,
      status: 'PLANNED',
      version: 2,
      sprintBacklogItems: [{ pbi: { id: ID } }],
      tasks: [{ id: ID }],
    });
    expect(await reads.getSprintBacklog(ID, ID)).toEqual({
      sprintId: ID,
      status: 'PLANNED',
      version: 2,
      items: [{ id: ID }],
      tasks: [{ id: ID }],
    });
    mocks.sprintFindFirst.mockResolvedValueOnce(null);
    expect(await reads.getSprintBacklog(ID, ID)).toBeNull();

    mocks.sprintFindFirst.mockResolvedValueOnce({ id: ID });
    mocks.taskFindMany.mockResolvedValueOnce([{ id: ID }]);
    expect(await reads.listSprintTasks(ID, ID)).toEqual([{ id: ID }]);
    mocks.sprintFindFirst.mockResolvedValueOnce(null);
    expect(await reads.listSprintTasks(ID, ID)).toBeNull();
  });

  it('reads impediments with status, priority and sprint filters', async () => {
    mocks.impedimentFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const result = await reads.listImpediments(ID, {
      limit: '1',
      status: 'OPEN',
      priority: 'CRITICAL',
      sprintId: ID,
      cursor: CURSOR,
    });
    expect(result.items).toHaveLength(1);
    expect(result.nextCursor).toBeTruthy();
    expect(mocks.impedimentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          teamId: ID,
          status: 'OPEN',
          priority: 'CRITICAL',
          sprintId: ID,
        }),
      }),
    );
    await reads.getImpediment(ID, ID);
    expect(mocks.impedimentFindFirst).toHaveBeenCalledWith({
      where: { id: ID, teamId: ID },
      select: expect.any(Object),
    });
  });

  it('reads increments and goals with filters', async () => {
    mocks.incrementFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const increments = await reads.listIncrements(ID, { limit: '1', sprintId: ID, status: 'DONE' });
    expect(increments.items).toHaveLength(1);
    expect(increments.nextCursor).toBeTruthy();
    expect(mocks.incrementFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ sprintId: ID, status: 'DONE' }) }),
    );
    await reads.getIncrement(ID, ID);

    mocks.goalFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const goals = await reads.listGoals(ID, { limit: '1', status: 'ACTIVE' });
    expect(goals.items).toHaveLength(1);
    expect(goals.nextCursor).toBeTruthy();
    expect(mocks.goalFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: 'ACTIVE' }) }),
    );
    await reads.getGoal(ID, ID);
  });

  it('reads sprint reviews and retrospectives with sprint filters', async () => {
    mocks.reviewFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const reviews = await reads.listSprintReviews(ID, { limit: '1', sprintId: ID });
    expect(reviews.items).toHaveLength(1);
    expect(reviews.nextCursor).toBeTruthy();
    expect(mocks.reviewFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ sprintId: ID }) }),
    );
    await reads.getSprintReview(ID, ID);

    mocks.retroFindMany.mockResolvedValueOnce([row(1), row(2)]);
    const retros = await reads.listRetrospectives(ID, { limit: '1', sprintId: ID });
    expect(retros.items).toHaveLength(1);
    expect(retros.nextCursor).toBeTruthy();
    expect(mocks.retroFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ sprintId: ID }) }),
    );
    await reads.getRetrospective(ID, ID);
  });

  it('omits optional filters when callers supply none', async () => {
    await reads.listSprints(ID, {});
    expect(mocks.sprintFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ID } }),
    );

    await reads.listImpediments(ID, {});
    expect(mocks.impedimentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ID } }),
    );

    await reads.listIncrements(ID, {});
    expect(mocks.incrementFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ID } }),
    );

    await reads.listGoals(ID, {});
    expect(mocks.goalFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ID } }),
    );

    await reads.listSprintReviews(ID, {});
    expect(mocks.reviewFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ID } }),
    );

    await reads.listRetrospectives(ID, {});
    expect(mocks.retroFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ID } }),
    );
  });

  it('reads a team with its active goal and members with optional email', async () => {
    mocks.teamFindUnique.mockResolvedValueOnce({
      id: ID,
      name: 'Team',
      description: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-02'),
      productGoals: [{ id: ID, title: 'Goal', targetDate: null }],
    });
    expect(await reads.getTeam(ID)).toEqual(
      expect.objectContaining({ activeProductGoal: { id: ID, title: 'Goal', targetDate: null } }),
    );
    mocks.teamFindUnique.mockResolvedValueOnce({
      id: ID,
      name: 'Team without goal',
      description: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-02'),
      productGoals: [],
    });
    expect((await reads.getTeam(ID))?.activeProductGoal).toBeNull();
    mocks.teamFindUnique.mockResolvedValueOnce(null);
    expect(await reads.getTeam(ID)).toBeNull();

    await reads.listTeamMembers(ID, false);
    expect(mocks.memberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ user: { select: { firstName: true, lastName: true } } }),
      }),
    );
    await reads.listTeamMembers(ID, true);
    expect(mocks.memberFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          user: { select: { firstName: true, lastName: true, email: true } },
        }),
      }),
    );
  });
});
