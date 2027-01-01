import { z } from 'zod';

import { validationError } from './errors.js';

const uuid = z.string().uuid();
const dateString = z
  .string()
  .refine((value) => !Number.isNaN(new Date(value).getTime()), 'Invalid date');
const nullableText = (max: number) => z.string().max(max).nullable();

export const pagingFields = {
  limit: z.string().optional(),
  cursor: z.string().optional(),
  updatedSince: z.string().optional(),
};

export const idleQuery = z.object({ ...pagingFields }).strict();

const priority = z.enum(['MUST_HAVE', 'SHOULD_HAVE', 'COULD_HAVE', 'WONT_HAVE']);
const labels = z
  .array(
    z
      .string()
      .min(1)
      .max(50)
      .refine((value) => {
        for (let index = 0; index < value.length; index += 1) {
          const code = value.charCodeAt(index);
          if (code < 32 || code === 127) {
            return false;
          }
        }
        return true;
      }, 'Control characters are not allowed'),
  )
  .max(20);

export const pbiFields = {
  title: z.string().min(1).max(200),
  description: nullableText(5000),
  priority,
  storyPoints: z.number().int().min(1).max(100).nullable(),
  businessValue: z.number().int().min(1).max(100).nullable(),
  labels,
  acceptanceCriteria: nullableText(5000),
  goalId: uuid,
};

export const createPbiSchema = z
  .object({
    title: pbiFields.title,
    description: pbiFields.description.optional(),
    priority: pbiFields.priority.optional(),
    storyPoints: pbiFields.storyPoints.optional(),
    businessValue: pbiFields.businessValue.optional(),
    labels: pbiFields.labels.optional(),
    acceptanceCriteria: pbiFields.acceptanceCriteria.optional(),
    goalId: pbiFields.goalId.optional(),
  })
  .strict();

export const updatePbiSchema = z
  .object({
    title: pbiFields.title.optional(),
    description: pbiFields.description.optional(),
    priority: pbiFields.priority.optional(),
    storyPoints: pbiFields.storyPoints.optional(),
    businessValue: pbiFields.businessValue.optional(),
    labels: pbiFields.labels.optional(),
    acceptanceCriteria: pbiFields.acceptanceCriteria.optional(),
    goalId: pbiFields.goalId.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

export const createSprintSchema = z
  .object({
    name: z.string().min(1).max(200),
    startDate: dateString,
    endDate: dateString,
    sprintGoal: z.string().max(500).nullable().optional(),
    goalId: uuid.optional(),
  })
  .strict();

export const updateSprintSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    startDate: dateString.optional(),
    endDate: dateString.optional(),
    sprintGoal: z.string().max(500).nullable().optional(),
    goalId: uuid.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

export const replaceItemsSchema = z
  .object({
    items: z.array(z.object({ pbiId: uuid }).strict()).max(200),
  })
  .strict();

const taskInput = {
  pbiId: uuid,
  title: z.string().min(1).max(200),
  description: nullableText(2000),
  assigneeId: uuid.nullable(),
  estimatedHours: z.number().min(0).max(1000).nullable(),
  remainingHours: z.number().min(0).max(1000).nullable(),
};

export const replaceTasksSchema = z
  .object({
    tasks: z.array(z.object({ ...taskInput, pbiId: taskInput.pbiId }).strict()).max(200),
  })
  .strict();

export const createTaskSchema = z
  .object({
    pbiId: taskInput.pbiId,
    title: taskInput.title,
    description: taskInput.description.optional(),
    assigneeId: taskInput.assigneeId.optional(),
    estimatedHours: taskInput.estimatedHours.optional(),
    remainingHours: taskInput.remainingHours.optional(),
  })
  .strict();

export const updateTaskSchema = z
  .object({
    title: taskInput.title.optional(),
    description: taskInput.description.optional(),
    assigneeId: taskInput.assigneeId.optional(),
    status: z.enum(['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE']).optional(),
    estimatedHours: taskInput.estimatedHours.optional(),
    remainingHours: taskInput.remainingHours.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

const impedimentPriority = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);

export const createImpedimentSchema = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().min(1).max(5000),
    priority: impedimentPriority.optional(),
    sprintId: uuid.nullable().optional(),
    ownerId: uuid.nullable().optional(),
    targetDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
  })
  .strict();

export const updateImpedimentSchema = z
  .object({
    status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']).optional(),
    resolution: z.string().max(5000).nullable().optional(),
    ownerId: uuid.nullable().optional(),
    priority: impedimentPriority.optional(),
    targetDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');

export const parseBody = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw validationError(
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
};

export const parseQuery = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw validationError(
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'query',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
};
