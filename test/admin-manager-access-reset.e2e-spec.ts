import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { Admin } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createAdmin, TEST_PASSWORD } from './utils/admins.js';
import { accessCookieFor, createTestApp } from './utils/app.js';
import { createMali, createStoreRecord } from './utils/countries.js';
import { resetDatabase } from './utils/reset-database.js';
import { CapturingSmsSender } from './utils/sms.js';
import { signedInStaff, type MobileStaff } from './utils/staff.js';
import { newDeviceKey } from './utils/users.js';

const REASON = 'Téléphone perdu, identité vérifiée par appel';
const NEW_PIN = '730164';
const UNKNOWN_ID = '0192f0a4-7b1c-7c3e-9d2a-5e6f7a8b9c0d';
const NOTICE =
  'L’équipe Ikasso a réinitialisé votre accès à Ikasso à votre demande. Connectez-vous avec un code SMS et choisissez un nouveau code PIN. Si vous n’avez rien demandé, contactez le support Ikasso.';

describe('Manager access reset by an admin (e2e, 32)', () => {
  const sms = new CapturingSmsSender();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storeId: string;
  let otherStoreId: string;
  let manager: MobileStaff;
  let seller: MobileStaff;
  let otherManager: MobileStaff;
  let customer: MobileStaff;
  let resetter: Admin;
  let cookie: string;

  beforeAll(async () => {
    app = await createTestApp({ sms });
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    sms.clear();
    await resetDatabase(prisma);
    await createMali(prisma);
    storeId = (
      await createStoreRecord(prisma, {
        name: 'Quincaillerie du Carrefour',
        status: 'VERIFIED',
      })
    ).id;
    otherStoreId = (await createStoreRecord(prisma, { status: 'VERIFIED' })).id;
    manager = await signedInStaff(app, prisma, {
      phone: '+22376000000',
      firstName: 'Awa',
      store: { id: storeId, role: 'MANAGER' },
    });
    seller = await signedInStaff(app, prisma, {
      phone: '+22376000001',
      firstName: 'Moussa',
      store: { id: storeId, role: 'SELLER' },
    });
    otherManager = await signedInStaff(app, prisma, {
      phone: '+22376000002',
      store: { id: otherStoreId, role: 'MANAGER' },
    });
    customer = await signedInStaff(app, prisma, { phone: '+22376445566' });
    resetter = await createAdmin(prisma, {
      email: 'resetter@batisso.test',
      permissions: ['managers.access-reset'],
    });
    cookie = await accessCookieFor(app, resetter.email);
  });

  afterAll(async () => {
    await app.close();
  });

  const api = () => request(app.getHttpServer());
  const reset = (
    body: Record<string, unknown> = {
      currentPassword: TEST_PASSWORD,
      reason: REASON,
    },
    options: { user?: string; store?: string; cookie?: string | null } = {},
  ) => {
    const call = api().post(
      `/api/v1/admin/stores/${options.store ?? storeId}/managers/${options.user ?? manager.userId}/access-reset`,
    );
    if (options.cookie !== null) {
      call.set('Cookie', options.cookie ?? cookie);
    }
    return call.send(body);
  };
  const stored = (userId = manager.userId) =>
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { devices: true, sessions: true, securityAnswers: true },
    });
  const giveSecurityAnswers = async (userId = manager.userId) => {
    const question = await prisma.securityQuestion.create({
      data: { text: `Question ${Math.random()}` },
    });
    await prisma.userSecurityAnswer.create({
      data: { userId, questionId: question.id, answerHash: 'scrypt$x' },
    });
  };

  it('resets the manager everywhere, records it, and tells them', async () => {
    const response = await reset().expect(200);

    expect(response.body).toEqual({
      firstName: 'Awa',
      lastName: expect.any(String),
      resetAt: expect.any(String),
      sessionsRevoked: 1,
      devicesUntrusted: 1,
      securityQuestionsCleared: false,
    });
    const user = await stored();
    expect(user.pinHash).toBeNull();
    expect(user.sessions.every((session) => session.revokedAt !== null)).toBe(
      true,
    );
    expect(user.devices.every((device) => device.publicKey === null)).toBe(
      true,
    );
    expect(await prisma.managerAccessReset.findMany()).toMatchObject([
      {
        adminId: resetter.id,
        userId: manager.userId,
        storeId,
        reason: REASON,
        securityQuestionsCleared: false,
        sessionsRevoked: 1,
        devicesUntrusted: 1,
      },
    ]);
    const notices = await prisma.notification.findMany({
      where: { userId: manager.userId, type: 'ACCESS_RESET' },
    });
    expect(notices.map((notice) => notice.channel).sort()).toEqual([
      'APP',
      'SMS',
    ]);
    for (const notice of notices) {
      expect(notice).toMatchObject({
        storeId,
        title: 'Accès réinitialisé',
        body: NOTICE,
      });
    }
    // Nothing secret in the answer.
    expect(JSON.stringify(response.body)).not.toContain(manager.phone);
  });

  it('keeps the security questions unless asked, then clears them', async () => {
    await giveSecurityAnswers();

    await reset().expect(200);
    expect((await stored()).securityAnswers).toHaveLength(1);

    const cleared = await reset({
      currentPassword: TEST_PASSWORD,
      reason: REASON,
      clearSecurityQuestions: true,
    }).expect(200);
    expect(cleared.body.securityQuestionsCleared).toBe(true);
    expect((await stored()).securityAnswers).toEqual([]);
    expect(
      (
        await prisma.managerAccessReset.findMany({
          orderBy: { createdAt: 'asc' },
        })
      ).map((row) => row.securityQuestionsCleared),
    ).toEqual([false, true]);
  });

  it('lets the manager back in with an SMS code and a new PIN', async () => {
    await reset().expect(200);
    await vi.waitFor(async () => {
      expect(
        await prisma.notification.count({ where: { status: 'PENDING' } }),
      ).toBe(0);
    });

    await api()
      .post('/api/v1/auth/code')
      .send({ countryCode: 'ML', phone: manager.phone })
      .expect(202);
    const verified = await api()
      .post('/api/v1/auth/code/verify')
      .send({
        countryCode: 'ML',
        phone: manager.phone,
        code: sms.lastCodeFor(manager.phone),
        deviceId: 'device-new-phone-01',
      })
      .expect(200);
    expect(verified.body.pinSet).toBe(false);
    const session = await api()
      .post('/api/v1/auth/pin')
      .send({
        verificationToken: verified.body.verificationToken,
        pin: NEW_PIN,
        publicKey: newDeviceKey().publicKey,
      })
      .expect(200);
    await api()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${session.body.accessToken}`)
      .expect(200);
  });

  it('refuses a wrong password (401), counts it, and resets nothing', async () => {
    const response = await reset({
      currentPassword: 'Wrong#Pass1',
      reason: REASON,
    }).expect(401);

    expect(response.body.error).toBe('INVALID_CREDENTIALS');
    const admin = await prisma.admin.findUniqueOrThrow({
      where: { id: resetter.id },
    });
    expect(admin.failedLoginAttempts).toBe(1);
    expect((await stored()).pinHash).not.toBeNull();
    expect(await prisma.managerAccessReset.count()).toBe(0);
  });

  it('refuses an admin without the permission (403) and no session (401)', async () => {
    const plain = await createAdmin(prisma, {
      email: 'plain@batisso.test',
    });
    const plainCookie = await accessCookieFor(app, plain.email);

    await reset(undefined, { cookie: plainCookie }).expect(403);
    await reset(undefined, { cookie: null }).expect(401);
    expect((await stored()).pinHash).not.toBeNull();
  });

  it('lets the super admin reset without a role', async () => {
    await createAdmin(prisma, {
      email: 'super@batisso.test',
      role: 'SUPER_ADMIN',
    });
    const superCookie = await accessCookieFor(app, 'super@batisso.test');

    await reset(undefined, { cookie: superCookie }).expect(200);
  });

  it.each([
    ['a seller of the store', () => ({ user: seller.userId })],
    ['a customer', () => ({ user: customer.userId })],
    ['a manager of another store', () => ({ user: otherManager.userId })],
    ['an unknown user', () => ({ user: UNKNOWN_ID })],
    ['the manager, through another store', () => ({ store: otherStoreId })],
  ])('answers the same 404 for %s', async (_, target) => {
    const response = await reset(undefined, target()).expect(404);

    expect(response.body).toMatchObject({
      error: 'MANAGER_NOT_FOUND',
      message: 'Gérant introuvable dans cette quincaillerie',
    });
    expect(await prisma.managerAccessReset.count()).toBe(0);
  });

  it('answers 404 for a manager who is no longer active', async () => {
    await prisma.storeMember.updateMany({
      where: { userId: manager.userId, storeId },
      data: { active: false },
    });

    await reset().expect(404);
  });

  it.each([
    ['no reason', { currentPassword: TEST_PASSWORD }, 'reason'],
    [
      'a short reason',
      { currentPassword: TEST_PASSWORD, reason: 'ok' },
      'reason',
    ],
    [
      'a reason too long',
      { currentPassword: TEST_PASSWORD, reason: 'x'.repeat(501) },
      'reason',
    ],
    ['no password', { reason: REASON }, 'currentPassword'],
    [
      'a non-boolean option',
      {
        currentPassword: TEST_PASSWORD,
        reason: REASON,
        clearSecurityQuestions: 'yes',
      },
      'clearSecurityQuestions',
    ],
  ])('refuses %s with a French 400', async (_, body, field) => {
    const response = await reset(body).expect(400);

    expect(response.body.details).toContainEqual(
      expect.objectContaining({ field }),
    );
    expect(await prisma.managerAccessReset.count()).toBe(0);
  });

  it('refuses malformed ids with a French 400', async () => {
    const store = await reset(undefined, { store: 'not-a-uuid' }).expect(400);
    const user = await reset(undefined, { user: 'not-a-uuid' }).expect(400);

    expect(store.body.message).toBe('Identifiant de quincaillerie invalide');
    expect(user.body.message).not.toMatch(/uuid/i);
  });

  it('still refuses a manager at the counter (403)', async () => {
    const otherSameStoreManager = await signedInStaff(app, prisma, {
      phone: '+22376000003',
      store: { id: storeId, role: 'MANAGER' },
    });

    const response = await api()
      .post(`/api/v1/stores/${storeId}/sellers/${manager.userId}/access-reset`)
      .set('Authorization', otherSameStoreManager.authorization)
      .send({})
      .expect(403);

    expect(response.body.error).toBe('MANAGER_RESET_NOT_ALLOWED');
  });
});
