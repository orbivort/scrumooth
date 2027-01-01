-- CreateEnum
CREATE TYPE "IntegrationScope" AS ENUM ('backlog:read', 'backlog:write', 'backlog:sizing:write', 'backlog:priority:write', 'sprints:read', 'sprints:write', 'sprint_backlog:write', 'tasks:write', 'impediments:read', 'impediments:write', 'increments:read', 'goals:read', 'outcomes:read', 'team:read', 'team:email:read', 'reports:read');

-- CreateEnum
CREATE TYPE "IntegrationEventType" AS ENUM ('backlog.item.created', 'backlog.item.updated', 'backlog.item.deleted', 'sprint.created', 'sprint.updated', 'sprint.started', 'sprint.completed', 'sprint.cancelled', 'sprint.backlog.updated', 'task.created', 'task.updated', 'task.deleted', 'impediment.created', 'impediment.updated', 'impediment.resolved', 'impediment.escalated', 'increment.created', 'increment.updated', 'increment.verified', 'increment.delivered', 'increment.archived', 'goal.created', 'goal.updated', 'goal.status_changed', 'sprint_review.created', 'sprint_review.updated', 'retrospective.created', 'retrospective.updated', 'retro.action_item.created', 'retro.action_item.updated');

-- CreateEnum
CREATE TYPE "IntegrationActorType" AS ENUM ('user', 'integration');

-- CreateEnum
CREATE TYPE "IntegrationDeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'RETRY', 'DEAD_LETTER');

-- CreateEnum
CREATE TYPE "IntegrationRateKind" AS ENUM ('READ', 'WRITE');

-- AlterTable
ALTER TABLE "product_backlog_items" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "sprints" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "impediments" ADD COLUMN     "reportedByIntegrationId" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "reportedById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "integration_credentials" (
    "id" UUID NOT NULL,
    "teamId" UUID,
    "name" VARCHAR(100) NOT NULL,
    "keyId" VARCHAR(64) NOT NULL,
    "secretHash" CHAR(64) NOT NULL,
    "scopes" "IntegrationScope"[],
    "createdBy" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),

    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_idempotency_records" (
    "id" UUID NOT NULL,
    "credentialId" UUID NOT NULL,
    "key" VARCHAR(128) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "responseStatus" INTEGER NOT NULL,
    "responseHeaders" JSONB NOT NULL,
    "responseBody" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_audit_logs" (
    "id" UUID NOT NULL,
    "credentialId" UUID,
    "teamId" UUID,
    "operation" VARCHAR(100) NOT NULL,
    "resourceType" VARCHAR(64),
    "resourceId" UUID,
    "outcome" VARCHAR(32) NOT NULL,
    "statusCode" INTEGER,
    "requestId" VARCHAR(100),
    "idempotencyKey" VARCHAR(128),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_webhook_subscriptions" (
    "id" UUID NOT NULL,
    "credentialId" UUID NOT NULL,
    "teamId" UUID,
    "endpointUrl" TEXT NOT NULL,
    "eventTypes" "IntegrationEventType"[],
    "secretCiphertext" TEXT NOT NULL,
    "previousSecretCiphertext" TEXT,
    "previousSecretExpiresAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_webhook_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_outbox_events" (
    "id" VARCHAR(40) NOT NULL,
    "teamId" UUID NOT NULL,
    "type" "IntegrationEventType" NOT NULL,
    "resourceType" VARCHAR(64) NOT NULL,
    "resourceId" UUID NOT NULL,
    "resourceVersion" INTEGER,
    "actorType" "IntegrationActorType" NOT NULL,
    "actorId" UUID NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatchedAt" TIMESTAMPTZ(3),

    CONSTRAINT "integration_outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_webhook_deliveries" (
    "id" UUID NOT NULL,
    "eventId" VARCHAR(40) NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "status" "IntegrationDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMPTZ(3),
    "lastAttemptAt" TIMESTAMPTZ(3),
    "lastStatusCode" INTEGER,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_rate_windows" (
    "credentialId" UUID NOT NULL,
    "kind" "IntegrationRateKind" NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "integration_rate_windows_pkey" PRIMARY KEY ("credentialId","kind","windowStart")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_keyId_key" ON "integration_credentials"("keyId");

-- CreateIndex
CREATE INDEX "integration_credentials_teamId_idx" ON "integration_credentials"("teamId");

-- CreateIndex
CREATE INDEX "integration_credentials_expiresAt_idx" ON "integration_credentials"("expiresAt");

-- CreateIndex
CREATE INDEX "integration_idempotency_records_expiresAt_idx" ON "integration_idempotency_records"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "integration_idempotency_records_credentialId_key_key" ON "integration_idempotency_records"("credentialId", "key");

-- CreateIndex
CREATE INDEX "integration_audit_logs_teamId_createdAt_idx" ON "integration_audit_logs"("teamId", "createdAt");

-- CreateIndex
CREATE INDEX "integration_audit_logs_credentialId_createdAt_idx" ON "integration_audit_logs"("credentialId", "createdAt");

-- CreateIndex
CREATE INDEX "integration_audit_logs_createdAt_idx" ON "integration_audit_logs"("createdAt");

-- CreateIndex
CREATE INDEX "integration_webhook_subscriptions_credentialId_idx" ON "integration_webhook_subscriptions"("credentialId");

-- CreateIndex
CREATE INDEX "integration_webhook_subscriptions_teamId_idx" ON "integration_webhook_subscriptions"("teamId");

-- CreateIndex
CREATE INDEX "integration_webhook_subscriptions_disabledAt_idx" ON "integration_webhook_subscriptions"("disabledAt");

-- CreateIndex
CREATE INDEX "integration_outbox_events_dispatchedAt_occurredAt_idx" ON "integration_outbox_events"("dispatchedAt", "occurredAt");

-- CreateIndex
CREATE INDEX "integration_outbox_events_teamId_occurredAt_idx" ON "integration_outbox_events"("teamId", "occurredAt");

-- CreateIndex
CREATE INDEX "integration_webhook_deliveries_status_nextAttemptAt_idx" ON "integration_webhook_deliveries"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "integration_webhook_deliveries_subscriptionId_idx" ON "integration_webhook_deliveries"("subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_webhook_deliveries_eventId_subscriptionId_key" ON "integration_webhook_deliveries"("eventId", "subscriptionId");

-- CreateIndex
CREATE INDEX "integration_rate_windows_windowStart_idx" ON "integration_rate_windows"("windowStart");

-- CreateIndex
CREATE INDEX "product_backlog_items_teamId_updatedAt_id_idx" ON "product_backlog_items"("teamId", "updatedAt", "id");

-- CreateIndex
CREATE INDEX "sprints_teamId_updatedAt_id_idx" ON "sprints"("teamId", "updatedAt", "id");

-- CreateIndex
CREATE INDEX "tasks_sprintId_updatedAt_id_idx" ON "tasks"("sprintId", "updatedAt", "id");

-- CreateIndex
CREATE INDEX "impediments_reportedByIntegrationId_idx" ON "impediments"("reportedByIntegrationId");

-- CreateIndex
CREATE INDEX "impediments_teamId_updatedAt_id_idx" ON "impediments"("teamId", "updatedAt", "id");

-- AddForeignKey
ALTER TABLE "impediments" ADD CONSTRAINT "impediments_reportedByIntegrationId_fkey" FOREIGN KEY ("reportedByIntegrationId") REFERENCES "integration_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_idempotency_records" ADD CONSTRAINT "integration_idempotency_records_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "integration_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_webhook_subscriptions" ADD CONSTRAINT "integration_webhook_subscriptions_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "integration_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_webhook_subscriptions" ADD CONSTRAINT "integration_webhook_subscriptions_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_webhook_deliveries" ADD CONSTRAINT "integration_webhook_deliveries_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "integration_outbox_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_webhook_deliveries" ADD CONSTRAINT "integration_webhook_deliveries_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "integration_webhook_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_rate_windows" ADD CONSTRAINT "integration_rate_windows_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "integration_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Domain invariants Prisma cannot express.

ALTER TABLE "impediments"
  ADD CONSTRAINT "chk_impediments_exactly_one_reporter"
  CHECK ((("reportedById" IS NOT NULL)::int + ("reportedByIntegrationId" IS NOT NULL)::int) = 1);

ALTER TABLE "product_backlog_items" ADD CONSTRAINT "chk_pbi_version_positive" CHECK ("version" >= 1);
ALTER TABLE "sprints" ADD CONSTRAINT "chk_sprint_version_positive" CHECK ("version" >= 1);
ALTER TABLE "tasks" ADD CONSTRAINT "chk_task_version_positive" CHECK ("version" >= 1);
ALTER TABLE "impediments" ADD CONSTRAINT "chk_impediment_version_positive" CHECK ("version" >= 1);

-- Every writer advances a resource version. Application code checks the old version
-- in its WHERE clause and lets this trigger produce the new value; it never sets the
-- new version itself. Existing UI and background writes therefore invalidate ETags too.
CREATE FUNCTION integration_increment_version() RETURNS trigger AS $$
BEGIN
  IF NEW."version" IS NOT DISTINCT FROM OLD."version" THEN
    NEW."version" = OLD."version" + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pbi_increment_version BEFORE UPDATE ON "product_backlog_items"
  FOR EACH ROW EXECUTE FUNCTION integration_increment_version();
CREATE TRIGGER trg_sprint_increment_version BEFORE UPDATE ON "sprints"
  FOR EACH ROW EXECUTE FUNCTION integration_increment_version();
CREATE TRIGGER trg_task_increment_version BEFORE UPDATE ON "tasks"
  FOR EACH ROW EXECUTE FUNCTION integration_increment_version();
CREATE TRIGGER trg_impediment_increment_version BEFORE UPDATE ON "impediments"
  FOR EACH ROW EXECUTE FUNCTION integration_increment_version();

-- The Sprint ETag protects Sprint metadata and both plan collections. A child write
-- bumps the owning Sprint in the same transaction and takes the Sprint row lock, so
-- every plan writer must take that lock first to keep lock order consistent.
CREATE FUNCTION integration_bump_sprint_version(p_sprint_id uuid) RETURNS void AS $$
BEGIN
  UPDATE "sprints"
     SET "version" = "version" + 1,
         "updatedAt" = CURRENT_TIMESTAMP
   WHERE "id" = p_sprint_id;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION integration_sprint_child_changed() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM integration_bump_sprint_version(OLD."sprintId");
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD."sprintId" IS DISTINCT FROM NEW."sprintId" THEN
      PERFORM integration_bump_sprint_version(OLD."sprintId");
    END IF;
    PERFORM integration_bump_sprint_version(NEW."sprintId");
    RETURN NEW;
  ELSE
    PERFORM integration_bump_sprint_version(NEW."sprintId");
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_sprint_backlog_item_changed
  AFTER INSERT OR UPDATE OR DELETE ON "sprint_backlog_items"
  FOR EACH ROW EXECUTE FUNCTION integration_sprint_child_changed();

CREATE TRIGGER trg_task_plan_changed
  AFTER INSERT OR UPDATE OR DELETE ON "tasks"
  FOR EACH ROW EXECUTE FUNCTION integration_sprint_child_changed();

-- A deleted team leaves its credentials and audit history intact but permanently
-- unusable. The foreign keys then detach the team reference; auth treats detached or
-- disabled credentials as TEAM_UNAVAILABLE and delivery stops.
CREATE FUNCTION integration_disable_team_access() RETURNS trigger AS $$
BEGIN
  UPDATE "integration_credentials"
     SET "disabledAt" = CURRENT_TIMESTAMP
   WHERE "teamId" = OLD."id" AND "disabledAt" IS NULL;
  UPDATE "integration_webhook_subscriptions"
     SET "disabledAt" = CURRENT_TIMESTAMP
   WHERE "teamId" = OLD."id" AND "disabledAt" IS NULL;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_team_disable_integration BEFORE DELETE ON "teams"
  FOR EACH ROW EXECUTE FUNCTION integration_disable_team_access();
