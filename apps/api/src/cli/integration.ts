#!/usr/bin/env node
import os from 'node:os';

import { config } from '../config/index.js';
import type { IntegrationEventType, IntegrationScope, Prisma } from '../generated/prisma/client.js';
import { generateUUIDv7 } from '../utils/uuid.js';
import prisma from '../utils/prisma.js';
import {
  API_SCOPE_BY_ENUM,
  EVENT_READ_SCOPE,
  EVENT_TYPE_BY_API,
  SCOPE_MAP,
  hasScopeClassConflict,
  parseApiScope,
  type ApiScope,
} from '../integration/constants.js';
import { createIntegrationToken } from '../integration/crypto.js';
import { validateWebhookPolicy } from '../integration/webhooks/ssrf.js';
import {
  encryptWebhookSecret,
  generateWebhookSecretMaterial,
} from '../integration/webhooks/worker.js';

const args = process.argv.slice(2);
const command = `${args[0] ?? ''} ${args[1] ?? ''}`.trim();
const rest = args.slice(2);

const flags = new Map<string, string | true>();
for (let i = 0; i < rest.length; i += 1) {
  const token = rest[i];
  if (!token?.startsWith('--')) continue;
  const name = token.slice(2);
  const next = rest[i + 1];
  if (next && !next.startsWith('--')) {
    flags.set(name, next);
    i += 1;
  } else {
    flags.set(name, true);
  }
}

const required = (name: string): string => {
  const value = flags.get(name);
  if (typeof value !== 'string' || !value) throw new Error(`--${name} is required`);
  return value;
};

const optional = (name: string): string | undefined => {
  const value = flags.get(name);
  return typeof value === 'string' ? value : undefined;
};

const operator = (): string => optional('operator') ?? `${os.userInfo().username}@${os.hostname()}`;

const printJson = (value: unknown, indent?: number): void => {
  process.stdout.write(`${JSON.stringify(value, null, indent)}\n`);
};

const parseScopes = (value: string): ApiScope[] => {
  const scopes = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseApiScope);
  if (scopes.some((scope) => scope === null)) throw new Error('Unknown integration scope');
  const unique = [...new Set(scopes as ApiScope[])];
  if (unique.length === 0) throw new Error('At least one scope is required');
  if (hasScopeClassConflict(unique)) {
    throw new Error('A credential cannot combine Product Owner and Developer scope classes');
  }
  return unique;
};

const parseExpiryDays = (value: string | undefined, fallbackDays: number): number => {
  if (!value) return fallbackDays;
  const match = /^(\d+)d$/.exec(value);
  if (!match) throw new Error('--expires-in must use the form 30d');
  const days = Number(match[1]);
  if (!Number.isInteger(days) || days < 1 || days > config.integration.maxCredentialTtlDays) {
    throw new Error(
      `Credential lifetime must be between 1 and ${config.integration.maxCredentialTtlDays} days`,
    );
  }
  return days;
};

const credentialScopes = (scopes: IntegrationScope[]): ApiScope[] =>
  scopes.map((scope) => API_SCOPE_BY_ENUM[scope]);

const audit = async (
  tx: Prisma.TransactionClient,
  operation: string,
  teamId: string | null,
  credentialId: string | null,
  resourceType: string,
  resourceId: string,
) => {
  await tx.integrationAuditLog.create({
    data: {
      id: generateUUIDv7(),
      credentialId,
      teamId,
      operation,
      resourceType,
      resourceId,
      outcome: 'SUCCESS',
      statusCode: null,
      requestId: null,
      idempotencyKey: null,
    },
  });
};

const createCredential = async (): Promise<void> => {
  const teamId = required('team');
  const name = required('name');
  const scopes = parseScopes(required('scopes'));
  const days = parseExpiryDays(optional('expires-in'), config.integration.maxCredentialTtlDays);
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
  if (!team) throw new Error('Team not found');
  const token = createIntegrationToken();
  const id = generateUUIDv7();
  const expiresAt = new Date(Date.now() + days * 86400000);
  await prisma.$transaction(async (tx) => {
    await tx.integrationCredential.create({
      data: {
        id,
        teamId,
        name,
        keyId: token.keyId,
        secretHash: token.secretHash,
        scopes: scopes.map((scope) => SCOPE_MAP[scope]),
        createdBy: operator(),
        expiresAt,
      },
    });
    await audit(tx, 'credential.create', teamId, id, 'credential', id);
  });
  printJson(
    { id, teamId, name, scopes, expiresAt: expiresAt.toISOString(), token: token.token },
    2,
  );
};

const listCredentials = async (): Promise<void> => {
  const teamId = optional('team');
  const rows = await prisma.integrationCredential.findMany({
    where: teamId ? { teamId } : {},
    select: {
      id: true,
      teamId: true,
      name: true,
      keyId: true,
      scopes: true,
      createdAt: true,
      expiresAt: true,
      revokedAt: true,
      disabledAt: true,
      lastUsedAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });
  printJson(
    rows.map((row) => ({ ...row, scopes: credentialScopes(row.scopes) })),
    2,
  );
};

const rotateCredential = async (): Promise<void> => {
  const id = required('id');
  const overlapHours = Number(optional('overlap-hours') ?? '24');
  const days = parseExpiryDays(optional('expires-in'), config.integration.maxCredentialTtlDays);
  const old = await prisma.integrationCredential.findUnique({
    where: { id },
    include: { subscriptions: true },
  });
  if (!old) throw new Error('Credential not found');
  if (old.revokedAt || old.disabledAt || !old.teamId) throw new Error('Credential is not active');
  const token = createIntegrationToken();
  const newId = generateUUIDv7();
  const now = new Date();
  const newExpiresAt = new Date(now.getTime() + days * 86400000);
  const oldExpiry = new Date(
    Math.min(old.expiresAt.getTime(), now.getTime() + Math.max(0, overlapHours) * 3600000),
  );
  await prisma.$transaction(async (tx) => {
    await tx.integrationCredential.create({
      data: {
        id: newId,
        teamId: old.teamId,
        name: old.name,
        keyId: token.keyId,
        secretHash: token.secretHash,
        scopes: old.scopes,
        createdBy: operator(),
        expiresAt: newExpiresAt,
      },
    });
    await tx.integrationCredential.update({
      where: { id: old.id },
      data: { expiresAt: oldExpiry },
    });
    await tx.integrationWebhookSubscription.updateMany({
      where: { credentialId: old.id },
      data: { credentialId: newId },
    });
    await audit(tx, 'credential.rotate', old.teamId, newId, 'credential', newId);
    await audit(tx, 'credential.rotate.previous', old.teamId, old.id, 'credential', old.id);
  });
  printJson(
    {
      id: newId,
      previousId: old.id,
      teamId: old.teamId,
      name: old.name,
      scopes: credentialScopes(old.scopes),
      expiresAt: newExpiresAt.toISOString(),
      previousExpiresAt: oldExpiry.toISOString(),
      token: token.token,
    },
    2,
  );
};

const revokeCredential = async (): Promise<void> => {
  const id = required('id');
  const existing = await prisma.integrationCredential.findUnique({
    where: { id },
    select: { id: true, teamId: true, revokedAt: true },
  });
  if (!existing) throw new Error('Credential not found');
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.integrationCredential.update({
      where: { id },
      data: { revokedAt: existing.revokedAt ?? now },
    });
    await tx.integrationWebhookSubscription.updateMany({
      where: { credentialId: id, disabledAt: null },
      data: { disabledAt: now },
    });
    await audit(tx, 'credential.revoke', existing.teamId, id, 'credential', id);
  });
  printJson({ id, revokedAt: (existing.revokedAt ?? now).toISOString() });
};

const createSubscription = async (): Promise<void> => {
  const credentialId = required('credential');
  const endpoint = required('url');
  const eventInputs = required('events')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (eventInputs.length === 0) throw new Error('At least one event type is required');
  const eventTypes = eventInputs
    .map((name) => EVENT_TYPE_BY_API[name])
    .filter((type): type is IntegrationEventType => Boolean(type));
  if (eventTypes.length !== eventInputs.length) throw new Error('Unknown event type');
  const credential = await prisma.integrationCredential.findUnique({ where: { id: credentialId } });
  if (!credential || credential.revokedAt || credential.disabledAt || !credential.teamId) {
    throw new Error('Credential is not active');
  }
  if (credential.expiresAt.getTime() <= Date.now()) throw new Error('Credential is expired');
  const scopes = credentialScopes(credential.scopes);
  for (const type of eventTypes) {
    const needed = EVENT_READ_SCOPE[type];
    if (!scopes.includes(needed)) throw new Error(`Credential lacks scope ${needed} for ${type}`);
  }
  const url = new URL(endpoint);
  validateWebhookPolicy(url, config.integration.webhookAllowedHosts);
  if (!config.integration.encryptionKey) throw new Error('INTEGRATION_ENCRYPTION_KEY is required');
  const id = generateUUIDv7();
  const material = generateWebhookSecretMaterial(id);
  await prisma.$transaction(async (tx) => {
    await tx.integrationWebhookSubscription.create({
      data: {
        id,
        credentialId,
        teamId: credential.teamId,
        endpointUrl: url.toString(),
        eventTypes,
        secretCiphertext: material.ciphertext,
      },
    });
    await audit(tx, 'subscription.create', credential.teamId, credentialId, 'subscription', id);
  });
  printJson(
    {
      id,
      credentialId,
      endpointUrl: url.toString(),
      eventTypes: eventInputs,
      secret: material.secret,
    },
    2,
  );
};

const listSubscriptions = async (): Promise<void> => {
  const rows = await prisma.integrationWebhookSubscription.findMany({
    select: {
      id: true,
      credentialId: true,
      teamId: true,
      endpointUrl: true,
      eventTypes: true,
      createdAt: true,
      disabledAt: true,
      previousSecretExpiresAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });
  printJson(rows, 2);
};

const disableSubscription = async (): Promise<void> => {
  const id = required('id');
  const existing = await prisma.integrationWebhookSubscription.findUnique({
    where: { id },
    select: { id: true, teamId: true, credentialId: true, disabledAt: true },
  });
  if (!existing) throw new Error('Subscription not found');
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.integrationWebhookSubscription.update({
      where: { id },
      data: { disabledAt: existing.disabledAt ?? now },
    });
    await audit(
      tx,
      'subscription.disable',
      existing.teamId,
      existing.credentialId,
      'subscription',
      id,
    );
  });
  printJson({ id, disabledAt: (existing.disabledAt ?? now).toISOString() });
};

const rotateSubscriptionSecret = async (): Promise<void> => {
  const id = required('id');
  const overlapHours = Number(optional('overlap-hours') ?? '24');
  const existing = await prisma.integrationWebhookSubscription.findUnique({
    where: { id },
    select: {
      id: true,
      teamId: true,
      credentialId: true,
      secretCiphertext: true,
      disabledAt: true,
    },
  });
  if (!existing) throw new Error('Subscription not found');
  if (existing.disabledAt) throw new Error('Subscription is disabled');
  if (!config.integration.encryptionKey) throw new Error('INTEGRATION_ENCRYPTION_KEY is required');
  const secret = (await import('../integration/crypto.js')).newWebhookSecret();
  const ciphertext = encryptWebhookSecret(id, secret);
  const previousExpiresAt = new Date(Date.now() + Math.max(0, overlapHours) * 3600000);
  await prisma.$transaction(async (tx) => {
    await tx.integrationWebhookSubscription.update({
      where: { id },
      data: {
        previousSecretCiphertext: existing.secretCiphertext,
        previousSecretExpiresAt: previousExpiresAt,
        secretCiphertext: ciphertext,
      },
    });
    await audit(
      tx,
      'subscription.rotate-secret',
      existing.teamId,
      existing.credentialId,
      'subscription',
      id,
    );
  });
  printJson({ id, secret, previousSecretExpiresAt: previousExpiresAt.toISOString() }, 2);
};

const listDeliveries = async (): Promise<void> => {
  const subscriptionId = optional('subscription');
  const deadOnly = flags.has('dead-letter');
  const rows = await prisma.integrationWebhookDelivery.findMany({
    where: {
      ...(subscriptionId ? { subscriptionId } : {}),
      ...(deadOnly ? { status: 'DEAD_LETTER' } : {}),
    },
    select: {
      id: true,
      eventId: true,
      subscriptionId: true,
      status: true,
      attemptCount: true,
      nextAttemptAt: true,
      lastStatusCode: true,
      lastError: true,
      deliveredAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  printJson(rows, 2);
};

const replayDelivery = async (): Promise<void> => {
  const id = required('id');
  const existing = await prisma.integrationWebhookDelivery.findUnique({
    where: { id },
    select: { id: true, subscriptionId: true, status: true },
  });
  if (!existing) throw new Error('Delivery not found');
  if (existing.status !== 'DEAD_LETTER')
    throw new Error('Only dead-letter deliveries can be replayed');
  await prisma.integrationWebhookDelivery.update({
    where: { id },
    data: {
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: new Date(),
      lockedUntil: null,
      deliveredAt: null,
      lastError: null,
    },
  });
  printJson({ id, status: 'PENDING' });
};

const main = async (): Promise<void> => {
  switch (command) {
    case 'credential create':
      return createCredential();
    case 'credential list':
      return listCredentials();
    case 'credential rotate':
      return rotateCredential();
    case 'credential revoke':
      return revokeCredential();
    case 'subscription create':
      return createSubscription();
    case 'subscription list':
      return listSubscriptions();
    case 'subscription disable':
      return disableSubscription();
    case 'subscription rotate-secret':
      return rotateSubscriptionSecret();
    case 'delivery list':
      return listDeliveries();
    case 'delivery replay':
      return replayDelivery();
    default:
      console.error(
        'Usage: integration <credential|subscription|delivery> <action> [options]\n' +
          '  credential create --team <uuid> --name <name> --scopes a,b [--expires-in 90d]\n' +
          '  credential list [--team <uuid>]\n' +
          '  credential rotate --id <uuid> [--overlap-hours 24] [--expires-in 90d]\n' +
          '  credential revoke --id <uuid>\n' +
          '  subscription create --credential <uuid> --url <https-url> --events a,b\n' +
          '  subscription list | disable --id <uuid> | rotate-secret --id <uuid>\n' +
          '  delivery list [--subscription <uuid>] [--dead-letter]\n' +
          '  delivery replay --id <uuid>',
      );
      process.exitCode = 1;
  }
};

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Integration CLI failed');
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
