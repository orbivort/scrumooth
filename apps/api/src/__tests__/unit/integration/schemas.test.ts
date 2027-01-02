import { describe, expect, it } from 'vitest';

import { IntegrationError } from '../../../integration/errors.js';
import {
  createImpedimentSchema,
  createPbiSchema,
  createSprintSchema,
  createTaskSchema,
  idleQuery,
  parseBody,
  parseQuery,
  replaceItemsSchema,
  replaceTasksSchema,
  updateImpedimentSchema,
  updatePbiSchema,
  updateSprintSchema,
  updateTaskSchema,
} from '../../../integration/schemas.js';

const UUID = '018f0000-0000-7000-8000-000000000001';
const SECOND_UUID = '018f0000-0000-7000-8000-000000000002';

const expectValidationMessage = (fn: () => unknown, message: string): void => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(IntegrationError);
    const details = (error as IntegrationError).details ?? [];
    expect(details.map((entry) => entry.message)).toContain(message);
    return;
  }
  throw new Error(`Expected validation error containing: ${message}`);
};

describe('integration schemas', () => {
  it('validates paging query strictly', () => {
    expect(
      parseQuery(idleQuery, { limit: '10', cursor: 'abc', updatedSince: '2027-01-01' }),
    ).toEqual({ limit: '10', cursor: 'abc', updatedSince: '2027-01-01' });
    expect(() => parseQuery(idleQuery, { unexpected: 'x' })).toThrow(IntegrationError);
    expectValidationMessage(
      () => parseQuery(idleQuery, { unexpected: 'x' }),
      'Unrecognized key: "unexpected"',
    );
  });

  it('accepts a complete PBI and rejects invalid fields, control characters and unknown keys', () => {
    const pbi = {
      title: 'Login as external tool',
      description: null,
      priority: 'MUST_HAVE',
      storyPoints: 5,
      businessValue: 8,
      labels: ['api', 'sync'],
      acceptanceCriteria: null,
      goalId: UUID,
    };
    expect(parseBody(createPbiSchema, pbi)).toEqual(pbi);
    expect(parseBody(createPbiSchema, { title: 'Minimal' })).toEqual({ title: 'Minimal' });
    expect(() => parseBody(createPbiSchema, undefined)).toThrow('Validation failed');
    expect(() => parseBody(createPbiSchema, { title: '' })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x'.repeat(201) })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', description: null, extra: 1 })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', priority: 'URGENT' })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', storyPoints: 0 })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', storyPoints: 101 })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', storyPoints: 1.5 })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', businessValue: 101 })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', goalId: 'not-a-uuid' })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', labels: ['bad\u0007label'] })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', labels: [''] })).toThrow();
    expect(() => parseBody(createPbiSchema, { title: 'x', labels: ['x'.repeat(51)] })).toThrow();
    expect(() =>
      parseBody(createPbiSchema, { title: 'x', labels: Array.from({ length: 21 }, () => 'a') }),
    ).toThrow();
    expectValidationMessage(() => parseBody(updatePbiSchema, {}), 'At least one field is required');
    expect(parseBody(updatePbiSchema, { storyPoints: null })).toEqual({ storyPoints: null });
  });

  it('validates sprint creation and update, including dates and goalId', () => {
    const sprint = {
      name: 'Sprint 1',
      startDate: '2027-01-01',
      endDate: '2027-01-14',
      sprintGoal: null,
      goalId: UUID,
    };
    expect(parseBody(createSprintSchema, sprint)).toEqual(sprint);
    expect(
      parseBody(createSprintSchema, { name: 'S', startDate: '2027-01-01', endDate: '2027-01-14' }),
    ).toEqual({
      name: 'S',
      startDate: '2027-01-01',
      endDate: '2027-01-14',
    });
    expect(() =>
      parseBody(createSprintSchema, { name: '', startDate: 'x', endDate: 'y' }),
    ).toThrow();
    expect(() =>
      parseBody(createSprintSchema, { name: 'S', startDate: 'not-a-date', endDate: '2027-01-14' }),
    ).toThrow();
    expect(() => parseBody(createSprintSchema, { ...sprint, goalId: 'bad' })).toThrow();
    expect(() => parseBody(createSprintSchema, { ...sprint, unknown: true })).toThrow();
    expectValidationMessage(
      () => parseBody(updateSprintSchema, {}),
      'At least one field is required',
    );
    expect(parseBody(updateSprintSchema, { name: 'Renamed' })).toEqual({ name: 'Renamed' });
    expect(() => parseBody(updateSprintSchema, { sprintGoal: 'x'.repeat(501) })).toThrow();
  });

  it('validates sprint backlog item and task replacement payloads', () => {
    expect(parseBody(replaceItemsSchema, { items: [{ pbiId: UUID }] })).toEqual({
      items: [{ pbiId: UUID }],
    });
    expect(() => parseBody(replaceItemsSchema, { items: [{ pbiId: 'bad' }] })).toThrow();
    expect(() => parseBody(replaceItemsSchema, { items: [{ pbiId: UUID, extra: 1 }] })).toThrow();
    expect(() =>
      parseBody(replaceItemsSchema, {
        items: Array.from({ length: 201 }, () => ({ pbiId: UUID })),
      }),
    ).toThrow();

    const task = {
      pbiId: UUID,
      title: 'Implement endpoint',
      description: null,
      assigneeId: SECOND_UUID,
      estimatedHours: 3.5,
      remainingHours: 0,
    };
    expect(parseBody(replaceTasksSchema, { tasks: [task] })).toEqual({ tasks: [task] });
    expect(() =>
      parseBody(replaceTasksSchema, { tasks: [{ ...task, estimatedHours: 1001 }] }),
    ).toThrow();
    expect(() =>
      parseBody(replaceTasksSchema, { tasks: [{ ...task, assigneeId: null }] }),
    ).not.toThrow();
    expect(() => parseBody(replaceTasksSchema, { tasks: [{ ...task, extra: 1 }] })).toThrow();

    expect(parseBody(createTaskSchema, task)).toEqual(task);
    expect(() => parseBody(createTaskSchema, { ...task, remainingHours: -1 })).toThrow();
    expect(() => parseBody(createTaskSchema, { ...task, title: '' })).toThrow();
    expectValidationMessage(
      () => parseBody(updateTaskSchema, {}),
      'At least one field is required',
    );
    expect(parseBody(updateTaskSchema, { status: 'DONE' })).toEqual({ status: 'DONE' });
    expect(() => parseBody(updateTaskSchema, { status: 'ARCHIVED' })).toThrow();
  });

  it('validates impediment creation and update fields', () => {
    const impediment = {
      title: 'Build agent offline',
      description: 'Runner lost connection',
      priority: 'CRITICAL',
      sprintId: UUID,
      ownerId: null,
      targetDate: '2027-01-10',
    };
    expect(parseBody(createImpedimentSchema, impediment)).toEqual(impediment);
    expect(() => parseBody(createImpedimentSchema, { title: 'x', description: '' })).toThrow();
    expect(() =>
      parseBody(createImpedimentSchema, { title: 'x', description: 'y', priority: 'LOWEST' }),
    ).toThrow();
    expect(() =>
      parseBody(createImpedimentSchema, { title: 'x', description: 'y', targetDate: '2027-1-1' }),
    ).toThrow();
    expect(() =>
      parseBody(createImpedimentSchema, { title: 'x', description: 'y', sprintId: 'bad' }),
    ).toThrow();
    expect(() =>
      parseBody(createImpedimentSchema, { title: 'x', description: 'y', ownerId: 'bad' }),
    ).toThrow();
    expect(() => parseBody(createImpedimentSchema, { ...impediment, extra: true })).toThrow();

    expect(parseBody(updateImpedimentSchema, { status: 'RESOLVED', resolution: 'Fixed' })).toEqual({
      status: 'RESOLVED',
      resolution: 'Fixed',
    });
    expectValidationMessage(
      () => parseBody(updateImpedimentSchema, {}),
      'At least one field is required',
    );
    expect(() => parseBody(updateImpedimentSchema, { status: 'UNKNOWN' })).toThrow();
    expect(() => parseBody(updateImpedimentSchema, { resolution: 'x'.repeat(5001) })).toThrow();
    expect(() => parseBody(updateImpedimentSchema, { targetDate: '2027/01/10' })).toThrow();
  });
});
