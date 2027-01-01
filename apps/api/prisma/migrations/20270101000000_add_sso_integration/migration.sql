-- SSO (OpenID Connect) integration
-- Existing users keep their passwords; SSO-only users have password = NULL.

CREATE TYPE "AuthMethod" AS ENUM ('LOCAL', 'SSO');

ALTER TABLE "users" ALTER COLUMN "password" DROP NOT NULL;

ALTER TABLE "refresh_tokens"
  ADD COLUMN "authMethod" "AuthMethod" NOT NULL DEFAULT 'LOCAL',
  ADD COLUMN "ssoSessionId" UUID;

CREATE TABLE "sso_identities" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "subject" VARCHAR(255) NOT NULL,
  "userId" UUID NOT NULL,
  "emailAtLink" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "sso_identities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sso_login_states" (
  "stateHash" CHAR(64) NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "payloadIv" VARCHAR(32) NOT NULL,
  "payloadTag" VARCHAR(32) NOT NULL,
  "payloadCipher" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "sso_login_states_pkey" PRIMARY KEY ("stateHash")
);

CREATE TABLE "sso_sessions" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "sid" VARCHAR(255) NOT NULL,
  "userId" UUID NOT NULL,
  "revokedAt" TIMESTAMPTZ(3),
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "sso_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sso_identities_provider_subject_key"
  ON "sso_identities" ("provider", "subject");
CREATE UNIQUE INDEX "sso_identities_userId_provider_key"
  ON "sso_identities" ("userId", "provider");
CREATE INDEX "sso_identities_userId_idx" ON "sso_identities" ("userId");

CREATE INDEX "sso_login_states_expiresAt_idx" ON "sso_login_states" ("expiresAt");

CREATE UNIQUE INDEX "sso_sessions_provider_sid_key"
  ON "sso_sessions" ("provider", "sid");
CREATE INDEX "sso_sessions_userId_idx" ON "sso_sessions" ("userId");
CREATE INDEX "sso_sessions_revokedAt_idx" ON "sso_sessions" ("revokedAt");
CREATE INDEX "sso_sessions_expiresAt_idx" ON "sso_sessions" ("expiresAt");

CREATE INDEX "refresh_tokens_authMethod_idx" ON "refresh_tokens" ("authMethod");
CREATE INDEX "refresh_tokens_ssoSessionId_idx" ON "refresh_tokens" ("ssoSessionId");

ALTER TABLE "sso_identities"
  ADD CONSTRAINT "sso_identities_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sso_sessions"
  ADD CONSTRAINT "sso_sessions_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "refresh_tokens"
  ADD CONSTRAINT "refresh_tokens_ssoSessionId_fkey"
  FOREIGN KEY ("ssoSessionId") REFERENCES "sso_sessions" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
