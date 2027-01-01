# Integration Boundary Architecture

The n8n boundary is implemented as an isolated HTTP pipeline plus shared domain commands. It is not a second persistence API.

## Trust and request flow

`apps/api/src/integration/routes.ts` is mounted directly under `/api/v1/integration` in `app.ts` before cookies, CSRF, the human body parsers, and human routers. It has its own 1 MB strict JSON parser, bearer authentication, team derivation, validation, rate limiting, terminal 404, and error envelope. Requests carrying any `Cookie` header are rejected; bearer credentials are opaque and are rejected by human authentication. A disabled feature and an unknown path both return `404`.

The credential identifies `{credentialId, teamId, scopes}`. No synthetic `User` or `TeamMember` is created. Scope classes are checked when credentials are created/rotated and again on every authenticated request. Product Owner and Developer scopes cannot coexist.

## Shared writes

Write routes call transaction-bound commands in `apps/api/src/domain/commands.ts`. They share Scrum preconditions (active Product Goal, Sprint container rules, planned/active lifecycle, READY PBIs, task membership, terminal impediment resolution) instead of writing tables from controllers. Planned Sprint Backlog replacement is split by collection: item replacement never touches tasks and refuses removal while tasks remain; task replacement never changes item membership.

A write command runs inside the idempotency transaction. `withDomainTransaction` shares that transaction through async-local context, so a command does not open a nested transaction. The transaction-scoped idempotency runner holds an advisory lock for `(credential, key)`, checks the stored fingerprint, executes the command behind a savepoint, and stores the response, audit record, and outbox events in one commit. A deterministic domain failure rolls back only the savepoint and stores the failure response; `5xx` and `429` leave no record.

The fingerprint includes method, concrete path, `If-Match`, and raw JSON. Idempotent replay returns the original status/resource headers with the current request ID. `5xx`/`429` are never replayed.

## Versions and locking

PBIs, Sprints, Tasks, and Impediments have a version. Database triggers increment it on every update, including human UI and background writes, so an integration ETag cannot miss a concurrent human change. Triggers on Sprint Backlog items and tasks increment the owning Sprint's version and `updatedAt`; Sprint plan writes therefore invalidate both plan collections.

Integration plan writes lock the Sprint row before changing children. Task updates lock the Sprint then the task. Mutations serialize on the row version; stale `If-Match` values return `412`. The triggers and reporter check are in `apps/api/prisma/migrations/20270101000100_add_n8n_integration`.

## Reads and minimisation

Read adapters in `integration/reads.ts` project explicit fields rather than returning Prisma rows. List summaries omit descriptions; SM notes, vote identities, and member emails are not selected. Emails require both `team:email:read` and `include=email`. Reports use the existing report computations through an internal integration capability that bypasses only the human membership admission after the API has checked the credential's team and scope.

Lists are ordered by `(updatedAt, id)` and use a validated keyset cursor. A cursor supersedes `updatedSince`. Scans are not snapshots: records can move or reappear while paging; clients upsert by ID and reconcile deletions separately.

## Events and delivery

Domain commands append outbox events in the same transaction as the domain write. The dispatcher claims undispatched events, matches active subscriptions for the event's team and type whose credential can still deliver, and creates unique deliveries. Delivery claims use a time-limited lease, so replicas do not send the same attempt concurrently; a crash allows an at-least-once retry.

Each attempt validates the endpoint against the exact host allowlist, resolves all addresses, rejects private/link-local/transition ranges, pins a validated IP for the TLS connection, keeps the original hostname for Host/SNI, follows no redirects, and revalidates on retries. Secrets are AES-256-GCM encrypted with the subscription ID as authenticated data. During rotation the signature header carries both active signatures. `410` disables a subscription; temporary failures back off; exhausted or permanent failures dead-letter and can be replayed from the CLI. Retention cleanup removes expired idempotency/rate records, old dispatched events with their deliveries, and audit records older than configured retention.

## Known operational limits

- Delivery runs inside the API process with database leases. It can be extracted to a separate worker without changing the tables or sender.
- Human-triggered writes for backlog items, Sprints (create/update/start/complete/cancel), Sprint Backlog and tasks, impediments, increments, goals, reviews, retrospectives, and action items append outbox events from the existing services, attributed to the acting user. These legacy service hooks run after their own writes and log-and-continue on failure, whereas integration writes commit domain state, idempotency, audit, and outbox atomically. Remaining secondary human paths (for example bulk planning drafts, retrospective item voting, attendee edits, and background reconciliation) do not yet emit events. Unifying all human mutations behind the shared command layer remains follow-up work; the tables and dispatcher do not need to change.
