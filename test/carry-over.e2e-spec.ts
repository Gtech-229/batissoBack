import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { BalanceCheckService } from '../src/admin-alerts/balance-check.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './utils/app.js';
import { createMali, createStoreRecord } from './utils/countries.js';
import { resetDatabase } from './utils/reset-database.js';
import { signedInStaff, type MobileStaff } from './utils/staff.js';

const REFERENCE = /^K-\d{5,}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

// createStoreRecord's settings: minimum deposit 500, maximum balance 2 000 000.
describe('Notebook carry-over (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storeId: string;
  let manager: MobileStaff;
  let seller: MobileStaff;
  let customer: MobileStaff;
  let accountId: string;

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
    // The customer already uses the app: the opening keeps their names.
    customer = await signedInStaff(app, prisma, {
      phone: '+22376445566',
      firstName: 'Fanta',
    });
    accountId = await openAccount('76 44 55 66', 'Fanta');
  });

  afterAll(async () => {
    await app.close();
  });

  const api = () => request(app.getHttpServer());
  const openAccount = async (phone: string, firstName: string, as = seller) =>
    (
      await api()
        .post(`/api/v1/stores/${storeId}/accounts`)
        .set('Authorization', as.authorization)
        .send({
          customer: { phone, firstName, lastName: 'Keita' },
          termsAccepted: true,
        })
        .expect(201)
    ).body.id as string;
  const carryOver = (
    amount: unknown,
    notebookDate: unknown = '2026-11-20',
    options: {
      as?: MobileStaff;
      account?: string;
      store?: string;
      key?: string | null;
    } = {},
  ) => {
    const call = api()
      .post(
        `/api/v1/stores/${options.store ?? storeId}/accounts/${options.account ?? accountId}/carry-over`,
      )
      .set('Authorization', (options.as ?? manager).authorization);
    if (options.key !== null) {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    return call.send({ amount, notebookDate });
  };
  const deposit = (amount: string) =>
    api()
      .post(`/api/v1/stores/${storeId}/accounts/${accountId}/deposits`)
      .set('Authorization', seller.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ amount });
  const balances = async (account = accountId) => {
    const row = await prisma.account.findUniqueOrThrow({
      where: { id: account },
      include: { goals: true },
    });
    return {
      account: row.balance,
      unassigned: row.goals.find((goal) => goal.isSystem)!.balance,
    };
  };
  const operations = () =>
    prisma.operation.findMany({ orderBy: { createdAt: 'asc' } });

  describe('POST /stores/:storeId/accounts/:accountId/carry-over', () => {
    it('records the notebook balance: receipt, balances, operation, notice', async () => {
      const key = randomUUID();
      const before = new Date();

      const response = await carryOver('150000', '2026-11-05', { key }).expect(
        201,
      );

      const account = await prisma.account.findUniqueOrThrow({
        where: { id: accountId },
        include: { goals: true },
      });
      expect(response.body).toEqual({
        id: expect.any(String),
        reference: expect.stringMatching(REFERENCE),
        type: 'CARRY_OVER',
        direction: 'CREDIT',
        status: 'CONFIRMED',
        channel: 'NOTEBOOK',
        amount: '150000',
        currencyCode: 'XOF',
        balanceBefore: '0',
        balanceAfter: '150000',
        goal: { id: account.goals[0].id, label: 'Non affecté' },
        account: { id: accountId, number: account.number },
        customer: { firstName: 'Fanta', lastName: expect.any(String) },
        store: {
          id: storeId,
          name: 'Quincaillerie du Carrefour',
          address: 'Rue 12',
          city: 'Bamako',
          phone: '+22320220000',
        },
        recordedBy: { firstName: 'Awa', lastName: 'Diallo' },
        reason: null,
        correctedReference: null,
        notebookDate: '2026-11-05',
        debtRepaid: null,
        createdAt: expect.any(String),
      });
      // The real entry time, not the notebook's day.
      expect(
        new Date(response.body.createdAt).getTime(),
      ).toBeGreaterThanOrEqual(before.getTime() - 1000);
      expect(JSON.stringify(response.body)).not.toContain(key);
      expect(await balances()).toEqual({
        account: 150000n,
        unassigned: 150000n,
      });
      const [operation] = await operations();
      expect(operation).toMatchObject({
        type: 'CARRY_OVER',
        channel: 'NOTEBOOK',
        authorId: manager.userId,
        device: manager.deviceId,
        idempotencyKey: key,
        notebookDate: new Date('2026-11-05T00:00:00.000Z'),
      });

      const notices = await prisma.notification.findMany({
        where: { operationId: response.body.id },
      });
      expect(notices.map((notice) => notice.channel).sort()).toEqual([
        'APP',
        'SMS',
      ]);
      for (const notice of notices) {
        expect(notice).toMatchObject({
          userId: customer.userId,
          storeId,
          type: 'CARRY_OVER_RECORDED',
          title: 'Solde du carnet reporté',
          body: `Quincaillerie du Carrefour a reporté sur votre compte ${account.number} le solde de votre carnet au 05/11/2026 : 150 000 XOF. Nouveau solde : 150 000 XOF. Réf. ${response.body.reference}.`,
        });
      }
    });

    it('ignores the minimum deposit and accepts today, 2000-01-01, and the exact maximum balance', async () => {
      await carryOver('1', day(0)).expect(201);

      const other = await openAccount('76 77 88 99', 'Ali');
      await carryOver('2000000', '2000-01-01', { account: other }).expect(201);
      expect(await balances(other)).toEqual({
        account: 2000000n,
        unassigned: 2000000n,
      });
    });

    it('refuses an amount over the maximum balance with 409 MAX_BALANCE_EXCEEDED', async () => {
      const response = await carryOver('2000001').expect(409);

      expect(response.body).toMatchObject({
        error: 'MAX_BALANCE_EXCEEDED',
        message:
          'Ce report dépasserait le solde maximal du compte (2000000 XOF) : relevez d’abord le solde maximal de la quincaillerie',
      });
      expect(await operations()).toEqual([]);
    });

    it('refuses an account that already has a deposit with 409 CARRY_OVER_NOT_ALLOWED', async () => {
      await deposit('5000').expect(201);

      const response = await carryOver('150000').expect(409);

      expect(response.body).toMatchObject({
        error: 'CARRY_OVER_NOT_ALLOWED',
        message:
          'Ce compte a déjà des opérations : le solde du carnet ne peut être reporté qu’avant toute autre opération',
      });
      expect(await balances()).toEqual({ account: 5000n, unassigned: 5000n });
    });

    it('refuses a second carry-over', async () => {
      await carryOver('150000').expect(201);

      const response = await carryOver('20000').expect(409);

      expect(response.body).toMatchObject({ error: 'CARRY_OVER_NOT_ALLOWED' });
      expect(await operations()).toHaveLength(1);
    });

    it('lets two parallel carry-overs on one account record only one', async () => {
      const results = await Promise.all([
        carryOver('150000'),
        carryOver('150000'),
      ]);

      expect(
        results.map((result) => result.status).sort((a, b) => a - b),
      ).toEqual([201, 409]);
      expect(await balances()).toEqual({
        account: 150000n,
        unassigned: 150000n,
      });
    });

    it('answers a retry with the original receipt and writes nothing new', async () => {
      const key = randomUUID();
      const first = await carryOver('150000', '2026-11-05', { key }).expect(
        201,
      );

      const retry = await carryOver('150000', '2026-11-05', { key }).expect(
        200,
      );

      expect(retry.body).toEqual(first.body);
      expect(await operations()).toHaveLength(1);
    });

    it.each([
      ['another amount', '150001', '2026-11-05'],
      ['another notebook day', '150000', '2026-11-06'],
    ])(
      'refuses the same key with %s with 409 IDEMPOTENCY_KEY_REUSED',
      async (_, amount, notebookDate) => {
        const key = randomUUID();
        await carryOver('150000', '2026-11-05', { key }).expect(201);

        const response = await carryOver(amount, notebookDate, { key }).expect(
          409,
        );

        expect(response.body).toMatchObject({
          error: 'IDEMPOTENCY_KEY_REUSED',
        });
        expect(await operations()).toHaveLength(1);
      },
    );

    it('refuses a key that already recorded a deposit', async () => {
      const key = randomUUID();
      await api()
        .post(`/api/v1/stores/${storeId}/accounts/${accountId}/deposits`)
        .set('Authorization', manager.authorization)
        .set('Idempotency-Key', key)
        .send({ amount: '5000' })
        .expect(201);

      const response = await carryOver('150000', '2026-11-05', { key }).expect(
        409,
      );

      expect(response.body).toMatchObject({ error: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('refuses a seller with 403 STORE_ROLE_REQUIRED', async () => {
      const response = await carryOver('150000', '2026-11-05', {
        as: seller,
      }).expect(403);

      expect(response.body).toMatchObject({ error: 'STORE_ROLE_REQUIRED' });
      expect(await operations()).toEqual([]);
    });

    it('refuses the manager’s own account with 409 OWN_ACCOUNT', async () => {
      const ownAccount = await openAccount(manager.phone, 'Awa');

      const response = await carryOver('150000', '2026-11-05', {
        account: ownAccount,
      }).expect(409);

      expect(response.body).toMatchObject({
        error: 'OWN_ACCOUNT',
        message:
          'Vous ne pouvez pas reporter le solde du carnet sur votre propre compte : demandez à un autre gérant',
      });
      expect(await operations()).toEqual([]);
    });

    it.each([
      ['CLOSED', 'ACCOUNT_CLOSED'],
      ['SUSPENDED', 'ACCOUNT_SUSPENDED'],
    ] as const)('refuses a %s account with 409 %s', async (status, error) => {
      await prisma.account.update({
        where: { id: accountId },
        data: { status, statusReason: 'Motif' },
      });

      const response = await carryOver('150000').expect(409);

      expect(response.body).toMatchObject({ error });
      expect(await operations()).toEqual([]);
    });

    it.each([
      ['PENDING', 'en attente de vérification'],
      ['SUSPENDED', 'suspendue'],
      ['CLOSED', 'fermée'],
    ] as const)(
      'refuses a %s store with 409 STORE_NOT_VERIFIED',
      async (status, label) => {
        await prisma.hardwareStore.update({
          where: { id: storeId },
          data: { status },
        });

        const response = await carryOver('150000').expect(409);

        expect(response.body).toMatchObject({
          error: 'STORE_NOT_VERIFIED',
          message: `Cette quincaillerie est ${label} : elle ne peut recevoir aucun report du carnet`,
        });
        expect(await operations()).toEqual([]);
      },
    );

    it('answers 404 for another store’s account and to a member of another store', async () => {
      const otherStoreId = (
        await createStoreRecord(prisma, { status: 'VERIFIED' })
      ).id;
      const otherManager = await signedInStaff(app, prisma, {
        phone: '+22376000002',
        store: { id: otherStoreId, role: 'MANAGER' },
      });

      const wrongStore = await carryOver('150000', '2026-11-05', {
        as: otherManager,
        store: otherStoreId,
      }).expect(404);
      expect(wrongStore.body.message).toBe('Compte introuvable');
      await carryOver('150000', '2026-11-05', { as: otherManager }).expect(404);
      expect(await operations()).toEqual([]);
    });

    it.each([
      ['zero', '0'],
      ['negative', '-500'],
      ['decimal', '500.5'],
      ['a number instead of text', 5000],
      ['missing', undefined],
    ])('refuses an amount that is %s with a French 400', async (_, amount) => {
      const response = await carryOver(amount).expect(400);

      expect(response.body.details).toContainEqual(
        expect.objectContaining({ field: 'amount' }),
      );
      expect(await operations()).toEqual([]);
    });

    it.each([
      ['tomorrow', () => day(1)],
      ['before 2000', () => '1999-12-31'],
      ['in year 0000 (F-107)', () => '0000-01-01'],
      ['an impossible day', () => '2026-02-30'],
      ['another format', () => '20/11/2026'],
      ['a date and time', () => '2026-11-20T00:00:00Z'],
      ['null', () => null],
    ])(
      'refuses a notebook date that is %s with a French 400',
      async (_, notebookDate) => {
        const response = await carryOver('150000', notebookDate()).expect(400);

        expect(response.body.details).toContainEqual({
          field: 'notebookDate',
          errors: [
            'La date du carnet doit être une date réelle au format AAAA-MM-JJ, entre le 01/01/2000 et aujourd’hui',
          ],
        });
        expect(await operations()).toEqual([]);
      },
    );

    it('refuses a missing notebook date with a French 400', async () => {
      const response = await api()
        .post(`/api/v1/stores/${storeId}/accounts/${accountId}/carry-over`)
        .set('Authorization', manager.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ amount: '150000' })
        .expect(400);

      expect(response.body.details).toContainEqual(
        expect.objectContaining({ field: 'notebookDate' }),
      );
      expect(await operations()).toEqual([]);
    });

    it('answers 400 without an Idempotency-Key and 401 without a session', async () => {
      await carryOver('150000', '2026-11-05', { key: null }).expect(400);
      await api()
        .post(`/api/v1/stores/${storeId}/accounts/${accountId}/carry-over`)
        .send({ amount: '150000', notebookDate: '2026-11-05' })
        .expect(401);
      expect(await operations()).toEqual([]);
    });

    it('shows the carry-over in the customer’s history and receipt', async () => {
      const recorded = await carryOver('150000', '2026-11-05').expect(201);

      const history = await api()
        .get(`/api/v1/me/accounts/${accountId}/operations`)
        .set('Authorization', customer.authorization)
        .expect(200);
      expect(history.body.items).toEqual([recorded.body]);
      const receipt = await api()
        .get(`/api/v1/me/accounts/${accountId}/operations/${recorded.body.id}`)
        .set('Authorization', customer.authorization)
        .expect(200);
      expect(receipt.body).toMatchObject({
        type: 'CARRY_OVER',
        notebookDate: '2026-11-05',
      });
    });
  });

  describe('corrections, cash closing, reports, disputes, nightly check', () => {
    const correct = (operationId: string, amount: string) =>
      api()
        .post(
          `/api/v1/stores/${storeId}/accounts/${accountId}/operations/${operationId}/corrections`,
        )
        .set('Authorization', manager.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ amount, reason: 'Erreur de saisie' });

    it('corrects a carry-over in part: NOTEBOOK channel, balances, notice', async () => {
      const recorded = await carryOver('150000').expect(201);

      const corrected = await correct(recorded.body.id, '50000').expect(201);

      expect(corrected.body).toMatchObject({
        type: 'CORRECTION',
        direction: 'DEBIT',
        channel: 'NOTEBOOK',
        amount: '50000',
        balanceBefore: '150000',
        balanceAfter: '100000',
        correctedReference: recorded.body.reference,
        notebookDate: null,
      });
      expect(await balances()).toEqual({
        account: 100000n,
        unassigned: 100000n,
      });
      const [notice] = await prisma.notification.findMany({
        where: { operationId: corrected.body.id, channel: 'APP' },
      });
      expect(notice.body).toBe(
        `Correction de 50 000 XOF retirée de votre compte ${recorded.body.account.number} chez Quincaillerie du Carrefour (report du carnet ${recorded.body.reference}) : « Erreur de saisie ». Nouveau solde : 100 000 XOF. Réf. ${corrected.body.reference}.`,
      );
      // Never more than what is left of the carry-over.
      const over = await correct(recorded.body.id, '100001').expect(409);
      expect(over.body).toMatchObject({
        error: 'CORRECTION_EXCEEDS_DEPOSIT',
        message: `Il reste au plus 100000 XOF à corriger sur le report du carnet ${recorded.body.reference}`,
      });
    });

    it('still refuses a new carry-over after a partial correction', async () => {
      const recorded = await carryOver('150000').expect(201);
      await correct(recorded.body.id, '50000').expect(201);

      const response = await carryOver('100000').expect(409);

      expect(response.body).toMatchObject({ error: 'CARRY_OVER_NOT_ALLOWED' });
    });

    it('takes a new carry-over once the wrong one is corrected in full', async () => {
      const wrong = await carryOver('150000').expect(201);
      await correct(wrong.body.id, '150000').expect(201);

      const right = await carryOver('15000', '2026-11-06').expect(201);

      expect(right.body).toMatchObject({
        balanceBefore: '0',
        balanceAfter: '15000',
        notebookDate: '2026-11-06',
      });
      expect(await balances()).toEqual({ account: 15000n, unassigned: 15000n });
      // A deposit after it closes the window for good.
      await deposit('5000').expect(201);
      await correct(right.body.id, '15000').expect(201);
      await carryOver('15000').expect(409);
    });

    it('keeps a carry-over and its correction out of the cash closing', async () => {
      const recorded = await carryOver('150000').expect(201);
      await correct(recorded.body.id, '50000').expect(201);
      await deposit('5000').expect(201);

      const pending = await api()
        .get(`/api/v1/stores/${storeId}/cash-closings/pending`)
        .set('Authorization', manager.authorization)
        .expect(200);

      expect(pending.body).toMatchObject({
        depositsTotal: '5000',
        correctionsTotal: '0',
        expectedTotal: '5000',
        operationCount: 1,
      });
    });

    it('leaves a carry-over and its correction out of the report totals', async () => {
      const recorded = await carryOver('150000').expect(201);
      await correct(recorded.body.id, '50000').expect(201);
      await deposit('5000').expect(201);

      const totals = await api()
        .get(`/api/v1/stores/${storeId}/reports/totals`)
        .set('Authorization', manager.authorization)
        .query({ from: day(0), to: day(0) })
        .expect(200);

      expect(totals.body).toMatchObject({
        deposits: { count: 1, total: '5000' },
        corrections: { count: 0, total: '0' },
        netCash: '5000',
      });
    });

    it('lets the customer open a dispute on a carry-over', async () => {
      const recorded = await carryOver('150000').expect(201);

      const dispute = await api()
        .post(
          `/api/v1/me/accounts/${accountId}/operations/${recorded.body.id}/disputes`,
        )
        .set('Authorization', customer.authorization)
        .send({ message: 'Mon carnet disait 200 000' })
        .expect(201);

      expect(dispute.body).toMatchObject({
        operation: { reference: recorded.body.reference, type: 'CARRY_OVER' },
      });
    });

    it('finds no gap in the nightly balance check', async () => {
      const recorded = await carryOver('150000').expect(201);
      await correct(recorded.body.id, '50000').expect(201);
      await deposit('5000').expect(201);

      const result = await app.get(BalanceCheckService).run();

      expect(result).toEqual({ accountsChecked: 1, alertsCreated: 0 });
    });
  });
});
