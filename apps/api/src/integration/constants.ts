import {
  IntegrationActorType,
  type IntegrationEventType,
  IntegrationScope,
} from '../generated/prisma/client.js';

export type ApiScope =
  | 'backlog:read'
  | 'backlog:write'
  | 'backlog:sizing:write'
  | 'backlog:priority:write'
  | 'sprints:read'
  | 'sprints:write'
  | 'sprint_backlog:write'
  | 'tasks:write'
  | 'impediments:read'
  | 'impediments:write'
  | 'increments:read'
  | 'goals:read'
  | 'outcomes:read'
  | 'team:read'
  | 'team:email:read'
  | 'reports:read';

export const SCOPE_MAP: Record<ApiScope, IntegrationScope> = {
  'backlog:read': IntegrationScope.backlog_read,
  'backlog:write': IntegrationScope.backlog_write,
  'backlog:sizing:write': IntegrationScope.backlog_sizing_write,
  'backlog:priority:write': IntegrationScope.backlog_priority_write,
  'sprints:read': IntegrationScope.sprints_read,
  'sprints:write': IntegrationScope.sprints_write,
  'sprint_backlog:write': IntegrationScope.sprint_backlog_write,
  'tasks:write': IntegrationScope.tasks_write,
  'impediments:read': IntegrationScope.impediments_read,
  'impediments:write': IntegrationScope.impediments_write,
  'increments:read': IntegrationScope.increments_read,
  'goals:read': IntegrationScope.goals_read,
  'outcomes:read': IntegrationScope.outcomes_read,
  'team:read': IntegrationScope.team_read,
  'team:email:read': IntegrationScope.team_email_read,
  'reports:read': IntegrationScope.reports_read,
};

export const API_SCOPE_BY_ENUM: Record<IntegrationScope, ApiScope> = Object.fromEntries(
  Object.entries(SCOPE_MAP).map(([api, value]) => [value, api]),
) as Record<IntegrationScope, ApiScope>;

export const ALL_SCOPES = Object.keys(SCOPE_MAP) as ApiScope[];

export const PRODUCT_OWNER_SCOPES = new Set<ApiScope>(['backlog:priority:write']);
export const DEVELOPER_SCOPES = new Set<ApiScope>([
  'backlog:sizing:write',
  'sprint_backlog:write',
  'tasks:write',
]);

export const hasProductOwnerScope = (scopes: Iterable<ApiScope>): boolean => {
  for (const scope of scopes) {
    if (PRODUCT_OWNER_SCOPES.has(scope)) return true;
  }
  return false;
};

export const hasDeveloperScope = (scopes: Iterable<ApiScope>): boolean => {
  for (const scope of scopes) {
    if (DEVELOPER_SCOPES.has(scope)) return true;
  }
  return false;
};

export const hasScopeClassConflict = (scopes: Iterable<ApiScope>): boolean =>
  hasProductOwnerScope(scopes) && hasDeveloperScope(scopes);

export const parseApiScope = (value: string): ApiScope | null =>
  (ALL_SCOPES as string[]).includes(value) ? (value as ApiScope) : null;

const EVENT_TYPE_TO_API: Record<IntegrationEventType, string> = {
  backlog_item_created: 'backlog.item.created',
  backlog_item_updated: 'backlog.item.updated',
  backlog_item_deleted: 'backlog.item.deleted',
  sprint_created: 'sprint.created',
  sprint_updated: 'sprint.updated',
  sprint_started: 'sprint.started',
  sprint_completed: 'sprint.completed',
  sprint_cancelled: 'sprint.cancelled',
  sprint_backlog_updated: 'sprint.backlog.updated',
  task_created: 'task.created',
  task_updated: 'task.updated',
  task_deleted: 'task.deleted',
  impediment_created: 'impediment.created',
  impediment_updated: 'impediment.updated',
  impediment_resolved: 'impediment.resolved',
  impediment_escalated: 'impediment.escalated',
  increment_created: 'increment.created',
  increment_updated: 'increment.updated',
  increment_verified: 'increment.verified',
  increment_delivered: 'increment.delivered',
  increment_archived: 'increment.archived',
  goal_created: 'goal.created',
  goal_updated: 'goal.updated',
  goal_status_changed: 'goal.status_changed',
  sprint_review_created: 'sprint_review.created',
  sprint_review_updated: 'sprint_review.updated',
  retrospective_created: 'retrospective.created',
  retrospective_updated: 'retrospective.updated',
  retro_action_item_created: 'retro.action_item.created',
  retro_action_item_updated: 'retro.action_item.updated',
};

export const eventTypeToApi = (type: IntegrationEventType): string => EVENT_TYPE_TO_API[type];

export const EVENT_TYPE_BY_API: Record<string, IntegrationEventType> = Object.fromEntries(
  Object.entries(EVENT_TYPE_TO_API).map(([db, api]) => [api, db as IntegrationEventType]),
) as Record<string, IntegrationEventType>;

export const EVENT_READ_SCOPE: Record<IntegrationEventType, ApiScope> = {
  backlog_item_created: 'backlog:read',
  backlog_item_updated: 'backlog:read',
  backlog_item_deleted: 'backlog:read',
  sprint_created: 'sprints:read',
  sprint_updated: 'sprints:read',
  sprint_started: 'sprints:read',
  sprint_completed: 'sprints:read',
  sprint_cancelled: 'sprints:read',
  sprint_backlog_updated: 'sprints:read',
  task_created: 'sprints:read',
  task_updated: 'sprints:read',
  task_deleted: 'sprints:read',
  impediment_created: 'impediments:read',
  impediment_updated: 'impediments:read',
  impediment_resolved: 'impediments:read',
  impediment_escalated: 'impediments:read',
  increment_created: 'increments:read',
  increment_updated: 'increments:read',
  increment_verified: 'increments:read',
  increment_delivered: 'increments:read',
  increment_archived: 'increments:read',
  goal_created: 'goals:read',
  goal_updated: 'goals:read',
  goal_status_changed: 'goals:read',
  sprint_review_created: 'outcomes:read',
  sprint_review_updated: 'outcomes:read',
  retrospective_created: 'outcomes:read',
  retrospective_updated: 'outcomes:read',
  retro_action_item_created: 'outcomes:read',
  retro_action_item_updated: 'outcomes:read',
};

export const actorTypeForDb = (kind: 'user' | 'integration'): IntegrationActorType =>
  kind === 'user' ? IntegrationActorType.USER : IntegrationActorType.INTEGRATION;

export const TOKEN_PREFIX = 'scrum_int_';
export const TOKEN_PATTERN = /^scrum_int_([A-Za-z0-9_-]{16,64})_([A-Za-z0-9_-]{43})$/;
