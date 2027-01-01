# Integration API

`/api/v1/integration` is a team-scoped, credential-authenticated API for n8n and other operator-managed automation. It is disabled by default (`INTEGRATION_API_ENABLED=false`); disabled and unknown paths both return `404`.

## Authentication

Create a credential with the operator CLI:

```bash
pnpm --filter @scrumooth/api integration:cli credential create \
  --team <team-uuid> --name "n8n-backlog" \
  --scopes backlog:read,backlog:write,goals:read,sprints:read
```

The token is printed once. Send it only as `Authorization: Bearer scrum_int_<keyId>_<secret>`. Integration requests must not carry cookies, and human JWTs are rejected. The credential fixes the team; a `teamId` path/query/body parameter is rejected with `400 TEAM_FIXED_BY_CREDENTIAL`. Cross-team resources return `404 RESOURCE_NOT_FOUND`.

Credentials expire (maximum `INTEGRATION_MAX_CREDENTIAL_TTL_DAYS`, default 90), can be revoked, and are disabled when their team is deleted. The Product Owner scope `backlog:priority:write` and Developer scopes `backlog:sizing:write`, `sprint_backlog:write`, `tasks:write` cannot be combined on one credential.

## Scopes

| Area                        | Scopes                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Product Backlog             | `backlog:read`, `backlog:write` (neutral fields), `backlog:sizing:write` (`storyPoints`), `backlog:priority:write` (`priority`) |
| Sprints and plan            | `sprints:read`, `sprints:write`, `sprint_backlog:write` (items only), `tasks:write` (tasks only)                                |
| Impediments                 | `impediments:read`, `impediments:write`                                                                                         |
| Increments, goals, outcomes | `increments:read`, `goals:read`, `outcomes:read`                                                                                |
| Team                        | `team:read`; emails require `team:email:read` with `?include=email`                                                             |
| Reports                     | `reports:read`                                                                                                                  |

Write scopes never imply read scopes. A write is checked per supplied field: `backlog:write` cannot set `priority` or `storyPoints`.

## Operations

| Area        | Read                                                                                               | Write                                                                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backlog     | `GET /backlog-items`, `GET /backlog-items/:id`                                                     | `POST /backlog-items`, `PATCH /backlog-items/:id`                                                                                                                        |
| Sprints     | `GET /sprints`, `GET /sprints/:id`, `GET /sprints/:id/backlog`, `GET /sprints/:id/tasks`           | `POST /sprints`, `PATCH /sprints/:id`, `PUT /sprints/:id/backlog/items`, `PUT /sprints/:id/backlog/tasks`, `POST /sprints/:id/tasks`, `PATCH /sprints/:id/tasks/:taskId` |
| Impediments | `GET /impediments`, `GET /impediments/:id`                                                         | `POST /impediments`, `PATCH /impediments/:id`                                                                                                                            |
| Increments  | `GET /increments`, `GET /increments/:id`                                                           | None                                                                                                                                                                     |
| Goals       | `GET /goals`, `GET /goals/:id`                                                                     | None                                                                                                                                                                     |
| Outcomes    | `GET /sprint-reviews`, `GET /sprint-reviews/:id`, `GET /retrospectives`, `GET /retrospectives/:id` | None                                                                                                                                                                     |
| Team        | `GET /team`, `GET /team/members`                                                                   | None                                                                                                                                                                     |
| Reports     | `GET /reports/velocity`, `/sprint-history`, `/metrics`, `/insights`                                | None                                                                                                                                                                     |

Sprint lifecycle transitions, active-Sprint Backlog changes, DoR/DoD, Increment verification/delivery, Goal changes, team roles, and outcomes are intentionally unavailable. Task `DONE` is only a task status; it never verifies the Definition of Done or delivers an Increment.

List endpoints use `limit` (1–100), opaque `cursor`, and `updatedSince` (exclusive). Ordering is `updatedAt ASC, id ASC`. A cursor takes precedence over `updatedSince`. Reads are scans rather than snapshots: a record changed during a scan can appear again, and clients must upsert by ID. Poll with a small overlap and periodically reconcile deletions.

## Writes, concurrency, and retries

- Every `POST`, `PATCH`, and `PUT` requires `Idempotency-Key` (`[A-Za-z0-9._:-]{8,128}`). A successful request and deterministic `4xx` responses are replayed with the original status and resource headers plus `Idempotent-Replayed: true`. The same key with a different method, path, body, or `If-Match` gives `409 IDEMPOTENCY_KEY_REUSED`. `5xx` and `429` are not stored.
- Writable resources return `ETag: "v<n>"`. Updates and replacements require `If-Match`; missing gives `428`, stale gives `412`. Use a new idempotency key after re-reading and recomputing a `412`.
- `Sprint.version` covers metadata and both plan collections. Item and task writes increment it. Replace items and tasks separately; removing an item that still has tasks returns `409 BACKLOG_ITEM_HAS_TASKS`.
- No delete handlers are exposed. Product Backlog rank, status, sprint assignment, deletion, and Definition of Done verification stay in Scrumooth.

## Errors

Failures use `{ "success": false, "error": { "code", "message", "details?", "requestId" } }`. Common codes include `INVALID_CREDENTIAL`, `INVALID_AUTH_CONTEXT`, `SCOPE_REQUIRED`, `CREDENTIAL_SCOPE_CONFLICT`, `TEAM_UNAVAILABLE`, `RESOURCE_NOT_FOUND`, `PRECONDITION_REQUIRED`, `PRECONDITION_FAILED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_IN_PROGRESS`, `RATE_LIMIT_EXCEEDED`, and domain/gate codes such as `ACTIVE_GOAL_REQUIRED`, `PBI_NOT_READY`, and `SPRINT_GOAL_LOCKED`. Retry `429` using `Retry-After`; retry `5xx` with backoff. Do not retry other `4xx` without changing the workflow or reconciling.

## Webhooks

Subscriptions are operator-created and bound to a credential/team. Events carry IDs, versions, actor type, and `changedFields` only; consumers fetch resource details. Delivery is at-least-once and unordered. Deduplicate by event ID and fetch current state after an event.

Verify `X-Scrumooth-Signature` with `HMAC-SHA256(secret, "<timestamp>.<raw body>")` using a constant-time comparison and reject timestamps older than five minutes. During secret rotation the header contains two `v1=` signatures; either active secret may verify.

Webhook hosts must exactly match `INTEGRATION_WEBHOOK_ALLOWED_HOSTS` (optional explicit port) and use HTTPS. Delivery resolves and validates every address, rejects private/link-local/transition ranges, pins the validated address, does not follow redirects, retries transient failures with backoff, and dead-letters exhausted or permanent failures. A `410` disables the subscription. Secrets are encrypted with AES-256-GCM using `INTEGRATION_ENCRYPTION_KEY`.

## Operations

```bash
pnpm --filter @scrumooth/api integration:cli credential list
pnpm --filter @scrumooth/api integration:cli credential rotate --id <uuid>
pnpm --filter @scrumooth/api integration:cli credential revoke --id <uuid>
pnpm --filter @scrumooth/api integration:cli subscription create \
  --credential <uuid> --url https://n8n.example.com/webhook/scrumooth \
  --events impediment.created,impediment.escalated
pnpm --filter @scrumooth/api integration:cli subscription rotate-secret --id <uuid>
pnpm --filter @scrumooth/api integration:cli delivery list --dead-letter
pnpm --filter @scrumooth/api integration:cli delivery replay --id <uuid>
```

In production run the compiled CLI: `node dist/cli/integration.js ...` inside the backend container. Rotation creates a replacement token, shortens the old token to an overlap window, and moves subscriptions to the replacement so revoking the old token does not stop webhook delivery.
