# n8n Integration

n8n is an external automation client. It must use `/api/v1/integration` with a scoped credential and must never connect directly to PostgreSQL or reuse a human login.

## 1. Configure Scrumooth

```dotenv
INTEGRATION_API_ENABLED=true
INTEGRATION_ENCRYPTION_KEY=<64 hex characters from: openssl rand -hex 32>
INTEGRATION_WEBHOOK_ALLOWED_HOSTS=n8n.example.com
```

An active webhook subscription makes the encryption key and a non-empty exact host allowlist mandatory. Keep the API disabled until credentials and subscriptions are ready. Restart after changing environment settings.

```bash
node dist/cli/integration.js credential create \
  --team <team-uuid> --name "n8n-backlog-sync" \
  --scopes backlog:read,backlog:write,goals:read,sprints:read
```

Store the printed token in n8n's encrypted credential store as a Header Auth credential: `Authorization: Bearer <token>`. Do not put it in a URL, workflow export, or log. Create separate credentials when a workflow needs Product Owner priority (`backlog:priority:write`) and Developer sizing (`backlog:sizing:write`) because those scope classes cannot be combined.

To receive events, create a token with the matching read scope and register the webhook:

```bash
node dist/cli/integration.js subscription create \
  --credential <credential-uuid> --url https://n8n.example.com/webhook/scrumooth \
  --events impediment.created,impediment.escalated
```

Use the printed signing secret in the n8n workflow. The n8n production webhook must be reachable over HTTPS from Scrumooth; loopback, private, link-local, and metadata addresses are blocked by design. For a local n8n, expose it through an allowlisted HTTPS hostname that resolves to a public address, or use the polling fallback.

## 2. n8n workflow patterns

Importable reference workflows live under [`docs/integration/n8n-workflows`](../integration/n8n-workflows/). They contain no secrets; after import, replace `REPLACE_WITH_SCRUMOOTH_CREDENTIAL_ID` and the other placeholder IDs, and configure the HTTP Header Auth credential in n8n.

- [W1 — Issue tracker to backlog](../integration/n8n-workflows/w1-issue-tracker-to-backlog.json)
- [W2 — Impediment alerting](../integration/n8n-workflows/w2-impediment-alerting.json)
- [W3 — Sprint calendar projection](../integration/n8n-workflows/w3-sprint-calendar-projection.json)
- [W4 — CI failure to impediment](../integration/n8n-workflows/w4-ci-failure-to-impediment.json)
- [Polling fallback](../integration/n8n-workflows/polling-fallback.json)

Use an HTTP Request node with the Scrumooth credential for API calls. For writes, always send `Idempotency-Key` and use the current `ETag` as `If-Match`. Generate the key from the logical attempt (for example, the external issue ID plus update version), not randomly on retries. Fetch the resource again after any `412` and use a new key for the recomputed write.

**Issue tracker to Product Backlog.** Use an app trigger or scheduled read. Look up the issue in an n8n data table; if unmapped, create a PBI with `POST /backlog-items`. Persist the returned Scrumooth ID. On `backlog.item.updated`, fetch the PBI, ignore fields owned by n8n, and update only mapped fields. Do not copy priority and story points through one workflow credential; split those branches with separate credentials. Never delete a PBI from Scrumooth.

**Impediment alerting.** Use a Webhook node for `impediment.created`/`impediment.escalated`. Verify the signature over the raw request body, deduplicate by event ID, fetch the impediment with `GET /impediments/{id}`, and post a concise card to Slack/Teams. Do not PATCH the impediment in the same branch.

**Sprint calendar projection.** On `sprint.created`/`sprint.updated`, fetch the Sprint and upsert a calendar event. Keep the external event ID in n8n. Calendar edits do not write back to Sprint dates.

**CI failure to impediment.** On a failed build, check the mapping table; if none exists, `POST /impediments` with an idempotency key derived from the build ID. Existing impediments use `PATCH` with `If-Match`. When the build recovers, resolve with written `resolution`. CI cannot verify or deliver an Increment.

**Polling fallback.** Use a Schedule Trigger every five minutes. Read lists with `updatedSince` set to five minutes before the last successful run and follow `nextCursor`. Upsert by ID. Run a full reconciliation scan daily to detect deletions. Do not treat one page as a snapshot.

## 3. Webhook verification

n8n receives the raw JSON body and headers:

- `X-Scrumooth-Event-Id`, `X-Scrumooth-Event-Type`, `X-Scrumooth-Timestamp`
- `X-Scrumooth-Signature`: one or two `v1=<hex>` values separated by commas during rotation

Compute `HMAC-SHA256(secret, timestamp + "." + rawBody)` and compare in constant time. Reject timestamps outside five minutes. During rotation accept either configured secret. Deduplicate event IDs for at least 24 hours (seven days recommended). Events contain identifiers and `changedFields`, not descriptions, SM notes, emails, or secrets; fetch the current resource for details. Delivery is at-least-once and not ordered.

Acknowledge the webhook quickly and hand slow actions to a sub-workflow or queue. A receiver outage does not block Scrumooth writes. If delivery is dead-lettered, fix the receiver or signing configuration, then replay:

```bash
node dist/cli/integration.js delivery list --dead-letter
node dist/cli/integration.js delivery replay --id <delivery-uuid>
```

Use `credential rotate` to replace an expiring or exposed token without interrupting webhook delivery. Revoke a compromised credential immediately; its subscriptions are disabled.
