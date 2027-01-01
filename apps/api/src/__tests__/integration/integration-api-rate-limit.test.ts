import crypto from 'node:crypto';

import type { Application } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type * as CryptoModule from '../../integration/crypto.js';

let app: Application;
let prisma: PrismaClient;
let tokenModule: typeof CryptoModule;

let teamId: string;
let secondCredentialId: string;
let firstToken: string;
let secondToken: string;

const ids: { teams: string[]; credentials: string[] } = { teams: [], credentials: [] };

describe('Integration API per-credential rate limits', () => {
  beforeAll(async () => {
    process.env.INTEGRATION_API_ENABLED = 'true';
    process.env.INTEGRATION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64url');
    process.env.INTEGRATION_WEBHOOK_ALLOWED_HOSTS = 'hooks.example.com';
    // Deliberately tiny limits: they are read from config when the module loads.
    process.env.INTEGRATION_RATE_LIMIT_READ_PER_MIN = '3';
    process.env.INTEGRATION_RATE_LIMIT_WRITE_PER_MIN = '2';

    const [appModule, prismaModule, uuidModule, tokens] = await Promise.all([
      import('../../app.js'),
      import('../../utils/prisma.js'),
      import('../../utils/uuid.js'),
      import('../../integration/crypto.js'),
    ]);
    app = appModule.default;
    prisma = prismaModule.default;
    tokenModule = tokens;

    const { generateUUIDv7 } = uuidModule;

    teamId = generateUUIDv7();
    await prisma.team.create({ data: { id: teamId, name: `Rate limit team ${Date.now()}` } });
    ids.teams.push(teamId);

    await prisma.productGoal.create({
      data: {
        id: generateUUIDv7(),
        teamId,
        title: 'Rate limit goal',
        status: 'ACTIVE',
      },
    });

    const makeCredential = async (name: string) => {
      const generated = tokenModule.createIntegrationToken();
      const id = generateUUIDv7();
      await prisma.integrationCredential.create({
        data: {
          id,
          teamId,
          name,
          keyId: generated.keyId,
          secretHash: generated.secretHash,
          scopes: ['backlog_read', 'impediments_write', 'impediments_read'],
          createdBy: 'integration-test',
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      ids.credentials.push(id);
      return { id, token: generated.token };
    };

    const first = await makeCredential('Rate n8n A');
    firstToken = first.token;
    const second = await makeCredential('Rate n8n B');
    secondCredentialId = second.id;
    secondToken = second.token;
  });

  afterAll(async () => {
    await prisma.integrationOutboxEvent.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.integrationAuditLog.deleteMany({ where: { teamId: { in: ids.teams } } });
    await prisma.integrationIdempotencyRecord.deleteMany({
      where: { credentialId: { in: ids.credentials } },
    });
    await prisma.integrationRateWindow.deleteMany({
      where: { credentialId: { in: ids.credentials } },
    });
    await prisma.team.deleteMany({ where: { id: { in: ids.teams } } });
    await prisma.integrationCredential.deleteMany({ where: { id: { in: ids.credentials } } });
    await prisma.$disconnect();
  });

  it('returns 429 with Retry-After when the read limit is exceeded, isolated per credential', async () => {
    const readPath = '/api/v1/integration/backlog-items';
    for (let index = 0; index < 3; index += 1) {
      const ok = await request(app).get(readPath).set('Authorization', `Bearer ${firstToken}`);
      expect(ok.status).toBe(200);
    }

    const limited = await request(app).get(readPath).set('Authorization', `Bearer ${firstToken}`);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(limited.headers['cache-control']).toBe('no-store');

    const otherCredential = await request(app)
      .get(readPath)
      .set('Authorization', `Bearer ${secondToken}`);
    expect(otherCredential.status).toBe(200);
  });

  it('applies a separate write limit per credential', async () => {
    for (let index = 0; index < 2; index += 1) {
      const ok = await request(app)
        .post('/api/v1/integration/impediments')
        .set('Authorization', `Bearer ${firstToken}`)
        .set('Idempotency-Key', `rate-write-${index}-${Date.now()}`)
        .send({ title: `Rate incident ${index}`, description: 'Write limit probe' });
      expect(ok.status).toBe(201);
    }

    const limited = await request(app)
      .post('/api/v1/integration/impediments')
      .set('Authorization', `Bearer ${firstToken}`)
      .set('Idempotency-Key', `rate-write-limited-${Date.now()}`)
      .send({ title: 'Denied by rate limit', description: 'Third write in the window' });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');

    const otherCredential = await request(app)
      .post('/api/v1/integration/impediments')
      .set('Authorization', `Bearer ${secondToken}`)
      .set('Idempotency-Key', `rate-write-other-${Date.now()}`)
      .send({ title: 'Other credential write', description: 'Independent window' });
    expect(otherCredential.status).toBe(201);
    expect(otherCredential.body.data.reportedBy.id).toBe(secondCredentialId);
  });
});
