import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './utils/app.js';
import { createMali, createStoreRecord } from './utils/countries.js';
import { resetDatabase } from './utils/reset-database.js';
import { signedInStaff, type MobileStaff } from './utils/staff.js';
import { TEST_PIN } from './utils/users.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// The account holds 30 000 in Unassigned; a credit order of 80 000 leaves
// 50 000 owed.
describe('Debt reminders (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storeId: string;
  let manager: MobileStaff;
  let seller: MobileStaff;
  let customer: MobileStaff;
  let accountId: string;
  let cementId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await createMali(prisma);
    storeId = (
      await createStoreRecord(prisma, {
        name: 'Quincaillerie du Carrefour',
        status: 'VERIFIED',
      })
    ).id;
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
    customer = await signedInStaff(app, prisma, {
      phone: '+22376445566',
      firstName: 'Fanta',
    });
    accountId = await openAccount(customer.phone);
    await api()
      .post(`/api/v1/stores/${storeId}/accounts/${accountId}/deposits`)
      .set('Authorization', seller.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '30000' })
      .expect(201);
    const categoryId = (
      await prisma.articleCategory.create({
        data: { storeId, name: 'Ciment' },
      })
    ).id;
    cementId = (
      await prisma.article.create({
        data: {
          storeId,
          categoryId,
          name: 'Ciment CPA 45',
          unit: 'sac de 50 kg',
          currentPrice: 5000n,
        },
      })
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  const api = () => request(app.getHttpServer());
  const openAccount = async (phone: string, as = seller) =>
    (
      await api()
        .post(`/api/v1/stores/${storeId}/accounts`)
        .set('Authorization', as.authorization)
        .send({
          customer: { phone, firstName: 'Fanta', lastName: 'Keita' },
          termsAccepted: true,
        })
        .expect(201)
    ).body.id as string;
  /** A confirmed credit order of 80 000: 50 000 owed. */
  const owe = async () => {
    const order = (
      await api()
        .post(`/api/v1/stores/${storeId}/accounts/${accountId}/orders`)
        .set('Authorization', manager.authorization)
        .send({
          lines: [{ articleId: cementId, quantity: 16 }],
          onCredit: true,
        })
        .expect(201)
    ).body as { id: string };
    await api()
      .post(`/api/v1/me/accounts/${accountId}/orders/${order.id}/confirm`)
      .set('Authorization', customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ pin: TEST_PIN })
      .expect(201);
  };
  const remind = (
    options: { as?: MobileStaff; account?: string; store?: string } = {},
  ) =>
    api()
      .post(
        `/api/v1/stores/${options.store ?? storeId}/accounts/${options.account ?? accountId}/debt-reminder`,
      )
      .set('Authorization', (options.as ?? manager).authorization);
  const reminders = () =>
    prisma.notification.findMany({ where: { type: 'DEBT_REMINDER' } });
  const lastReminder = async () =>
    (
      await prisma.account.findUniqueOrThrow({
        where: { id: accountId },
        select: { lastDebtReminderAt: true },
      })
    ).lastDebtReminderAt;

  it('reminds a debtor: result, notices, stored time, activity row', async () => {
    await owe();
    const before = Date.now();

    const response = await remind().expect(200);

    expect(response.body).toEqual({
      sentAt: expect.any(String),
      amountOwed: '50000',
      nextReminderAt: expect.any(String),
    });
    const sentAt = new Date(response.body.sentAt).getTime();
    expect(sentAt).toBeGreaterThanOrEqual(before - 1000);
    expect(new Date(response.body.nextReminderAt).getTime() - sentAt).toBe(
      DAY_MS,
    );
    expect((await lastReminder())?.getTime()).toBe(sentAt);

    const account = await prisma.account.findUniqueOrThrow({
      where: { id: accountId },
    });
    const notices = await reminders();
    expect(notices.map((notice) => notice.channel).sort()).toEqual([
      'APP',
      'SMS',
    ]);
    for (const notice of notices) {
      expect(notice).toMatchObject({
        userId: customer.userId,
        storeId,
        operationId: null,
        title: 'Rappel de remboursement',
        body: `Bonjour Fanta Diallo, votre compte ${account.number} chez Quincaillerie du Carrefour doit encore 50 000 XOF après un achat à crédit. Vous pouvez rembourser en déposant en magasin. Contact : +22320220000.`,
      });
    }
    const [log] = await prisma.activityLog.findMany({
      where: { action: 'DEBT_REMINDER_SENT' },
    });
    expect(log).toMatchObject({
      storeId,
      userId: manager.userId,
      device: manager.deviceId,
      newValue: { accountId, number: account.number, amountOwed: '50000' },
    });

    // The staff detail shows it; the customer's view never does.
    const detail = await api()
      .get(`/api/v1/stores/${storeId}/accounts/${accountId}`)
      .set('Authorization', manager.authorization)
      .expect(200);
    expect(new Date(detail.body.lastDebtReminderAt).getTime()).toBe(sentAt);
    const mine = await api()
      .get('/api/v1/me/accounts')
      .set('Authorization', customer.authorization)
      .expect(200);
    expect(mine.body[0]).not.toHaveProperty('lastDebtReminderAt');
  });

  it('refuses a second reminder within 24 hours, then allows it', async () => {
    await owe();
    await remind().expect(200);
    const first = (await lastReminder())!;

    const refused = await remind().expect(409);

    const next = new Date(first.getTime() + DAY_MS);
    const two = (value: number) => String(value).padStart(2, '0');
    expect(refused.body).toMatchObject({
      error: 'REMINDER_TOO_SOON',
      message: `Un rappel a déjà été envoyé à ce client dans les dernières 24 heures : le prochain est possible à partir du ${two(next.getUTCDate())}/${two(next.getUTCMonth() + 1)}/${next.getUTCFullYear()} à ${two(next.getUTCHours())}:${two(next.getUTCMinutes())} (UTC)`,
    });
    expect(await reminders()).toHaveLength(2); // APP + SMS of the first only

    // 24 hours later (moved back in the database), a new one goes out.
    await prisma.account.update({
      where: { id: accountId },
      data: { lastDebtReminderAt: new Date(first.getTime() - DAY_MS) },
    });
    await remind().expect(200);
    expect(await reminders()).toHaveLength(4);
  });

  it('sends exactly one of two reminders sent together', async () => {
    await owe();

    const results = await Promise.all([remind(), remind()]);

    expect(
      results.map((result) => result.status).sort((a, b) => a - b),
    ).toEqual([200, 409]);
    expect(await reminders()).toHaveLength(2);
  });

  it('refuses a customer who owes nothing with 409 NO_DEBT', async () => {
    const response = await remind().expect(409);

    expect(response.body).toMatchObject({
      error: 'NO_DEBT',
      message:
        'Ce client ne doit rien à la quincaillerie : aucun rappel à envoyer',
    });
    expect(await lastReminder()).toBeNull();
    expect(await reminders()).toEqual([]);
  });

  it('refuses a seller with 403 STORE_ROLE_REQUIRED', async () => {
    await owe();

    const response = await remind({ as: seller }).expect(403);

    expect(response.body).toMatchObject({ error: 'STORE_ROLE_REQUIRED' });
    expect(await reminders()).toEqual([]);
  });

  it('refuses the manager’s own account with 409 OWN_ACCOUNT', async () => {
    const ownAccount = await openAccount(manager.phone);

    const response = await remind({ account: ownAccount }).expect(409);

    expect(response.body).toMatchObject({
      error: 'OWN_ACCOUNT',
      message: 'Vous ne pouvez pas vous envoyer un rappel de dette',
    });
  });

  it('refuses a closed account and a closed store', async () => {
    await prisma.account.update({
      where: { id: accountId },
      data: { status: 'CLOSED' },
    });
    const closedAccount = await remind().expect(409);
    expect(closedAccount.body).toMatchObject({ error: 'ACCOUNT_CLOSED' });

    await prisma.account.update({
      where: { id: accountId },
      data: { status: 'ACTIVE' },
    });
    await prisma.hardwareStore.update({
      where: { id: storeId },
      data: { status: 'CLOSED' },
    });
    const closedStore = await remind().expect(409);
    expect(closedStore.body).toMatchObject({ error: 'STORE_CLOSED' });
    expect(await reminders()).toEqual([]);
  });

  it('still reminds a suspended account that owes', async () => {
    await owe();
    await prisma.account.update({
      where: { id: accountId },
      data: { status: 'SUSPENDED', statusReason: 'Fraude suspectée' },
    });

    await remind().expect(200);

    expect(await reminders()).toHaveLength(2);
  });

  it('answers 404 for another store’s account and to a member of another store', async () => {
    await owe();
    const otherStoreId = (
      await createStoreRecord(prisma, { status: 'VERIFIED' })
    ).id;
    const otherManager = await signedInStaff(app, prisma, {
      phone: '+22376000002',
      store: { id: otherStoreId, role: 'MANAGER' },
    });

    await remind({ as: otherManager, store: otherStoreId }).expect(404);
    await remind({ as: otherManager }).expect(404);
    expect(await reminders()).toEqual([]);
  });
});
