import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { BalanceCheckService } from '../src/admin-alerts/balance-check.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './utils/app.js';
import { createMali, createStoreRecord } from './utils/countries.js';
import { resetDatabase } from './utils/reset-database.js';
import { CapturingSmsSender } from './utils/sms.js';
import { signedInStaff, type MobileStaff } from './utils/staff.js';
import { TEST_PIN } from './utils/users.js';

// A sack of cement costs 5 000. The account holds 30 000 in Unassigned and
// 20 000 in the Ciment goal.
describe('Credit orders (e2e)', () => {
  const sms = new CapturingSmsSender();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storeId: string;
  let manager: MobileStaff;
  let seller: MobileStaff;
  let customer: MobileStaff;
  let accountId: string;
  let unassignedId: string;
  let cementGoalId: string;
  let cementId: string;

  beforeAll(async () => {
    app = await createTestApp({ sms });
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
    customer = await signedInStaff(app, prisma, { phone: '+22376445566' });
    accountId = (
      await api()
        .post(`/api/v1/stores/${storeId}/accounts`)
        .set('Authorization', seller.authorization)
        .send({
          customer: {
            phone: customer.phone,
            firstName: 'Fanta',
            lastName: 'Keita',
          },
          termsAccepted: true,
        })
        .expect(201)
    ).body.id as string;
    unassignedId = (
      await prisma.goal.findFirstOrThrow({
        where: { accountId, isSystem: true },
      })
    ).id;
    cementGoalId = (
      await api()
        .post(`/api/v1/me/accounts/${accountId}/goals`)
        .set('Authorization', customer.authorization)
        .send({ label: 'Ciment', targetAmount: '500000' })
        .expect(201)
    ).body.id as string;
    await deposit('30000');
    await deposit('20000', cementGoalId);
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
    sms.clear();
  });

  afterAll(async () => {
    await app.close();
  });

  const api = () => request(app.getHttpServer());
  const deposit = (amount: string, goalId?: string) =>
    api()
      .post(`/api/v1/stores/${storeId}/accounts/${accountId}/deposits`)
      .set('Authorization', seller.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ amount, goalId })
      .expect(201);
  const prepare = (
    bags: number,
    options: { as?: MobileStaff; goalId?: string; onCredit?: unknown } = {},
  ) =>
    api()
      .post(`/api/v1/stores/${storeId}/accounts/${accountId}/orders`)
      .set('Authorization', (options.as ?? manager).authorization)
      .send({
        goalId: options.goalId,
        lines: [{ articleId: cementId, quantity: bags }],
        onCredit: options.onCredit,
      });
  const confirmWithPin = (orderId: string) =>
    api()
      .post(`/api/v1/me/accounts/${accountId}/orders/${orderId}/confirm`)
      .set('Authorization', customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ pin: TEST_PIN });
  const goals = async () => {
    const rows = await prisma.goal.findMany({ where: { accountId } });
    return {
      unassigned: rows.find((goal) => goal.id === unassignedId)!.balance,
      cement: rows.find((goal) => goal.id === cementGoalId)!.balance,
    };
  };
  const owed = async () =>
    (
      await api()
        .get('/api/v1/me/accounts')
        .set('Authorization', customer.authorization)
        .expect(200)
    ).body.find((account: { id: string }) => account.id === accountId)
      .amountOwed as string;
  /** Puts the account in debt directly: what a confirmed credit order leaves. */
  const inDebt = async (debt: bigint) => {
    await prisma.goal.update({
      where: { id: unassignedId },
      data: { balance: -debt },
    });
    await prisma.account.update({
      where: { id: accountId },
      data: { balance: 20000n - debt },
    });
  };

  describe('preparing a credit order', () => {
    it('lets a manager prepare an order beyond the balance, with the estimated debt', async () => {
      // 100 000 on the Ciment goal: it pays 20 000, Unassigned 30 000, and
      // 50 000 will be owed.
      const response = await prepare(20, {
        goalId: cementGoalId,
        onCredit: true,
      }).expect(201);

      expect(response.body).toMatchObject({
        status: 'AWAITING_CUSTOMER',
        total: '100000',
        onCredit: true,
        creditAmount: '50000',
      });
      const notice = await prisma.notification.findFirstOrThrow({
        where: { userId: customer.userId, type: 'ORDER_AWAITING_CUSTOMER' },
      });
      expect(notice.body).toBe(
        `Le bon ${response.body.reference} de 100 000 XOF chez Quincaillerie du Carrefour attend votre confirmation. Achat à crédit : environ 50 000 XOF resteront à rembourser. Rien n’est débité avant.`,
      );
      // Nothing moves before the customer confirms.
      expect(await goals()).toEqual({ unassigned: 30000n, cement: 20000n });
      expect(await owed()).toBe('0');
    });

    it('shows the customer the credit and its estimate', async () => {
      const order = (
        await prepare(20, { goalId: cementGoalId, onCredit: true }).expect(201)
      ).body as { id: string };

      const mine = await api()
        .get(`/api/v1/me/accounts/${accountId}/orders/${order.id}`)
        .set('Authorization', customer.authorization)
        .expect(200);

      expect(mine.body).toMatchObject({
        onCredit: true,
        creditAmount: '50000',
      });
    });

    it('updates the estimate when money comes in before the confirmation', async () => {
      const order = (
        await prepare(20, { goalId: cementGoalId, onCredit: true }).expect(201)
      ).body as { id: string };
      await deposit('45000');

      const view = await api()
        .get(`/api/v1/stores/${storeId}/orders/${order.id}`)
        .set('Authorization', manager.authorization)
        .expect(200);

      expect(view.body).toMatchObject({ onCredit: true, creditAmount: '5000' });
    });

    it('gives no estimate for a credit order the balance already covers', async () => {
      const response = await prepare(4, { onCredit: true }).expect(201);

      expect(response.body).toMatchObject({
        onCredit: true,
        creditAmount: null,
      });
      const notice = await prisma.notification.findFirstOrThrow({
        where: { userId: customer.userId, type: 'ORDER_AWAITING_CUSTOMER' },
      });
      expect(notice.body).not.toMatch(/crédit/);
    });

    it('names the estimated debt in the confirmation code SMS', async () => {
      const order = (
        await prepare(20, { goalId: cementGoalId, onCredit: true }).expect(201)
      ).body as { id: string; reference: string };

      await api()
        .post(`/api/v1/stores/${storeId}/orders/${order.id}/confirmation-code`)
        .set('Authorization', manager.authorization)
        .expect(201);

      const [message] = sms.messages.filter(
        (m) => m.phone === customer.phone && /code/.test(m.text),
      );
      expect(message.text).toContain(
        `pour confirmer le bon ${order.reference} de 100 000 XOF chez Quincaillerie du Carrefour. Achat à crédit : environ 50 000 XOF à rembourser. Valable 10 minutes.`,
      );
    });

    it('refuses credit from a seller with 403 CREDIT_MANAGER_ONLY', async () => {
      const response = await prepare(20, {
        as: seller,
        goalId: cementGoalId,
        onCredit: true,
      }).expect(403);

      expect(response.body).toMatchObject({
        error: 'CREDIT_MANAGER_ONLY',
        message: 'Seul le gérant peut accorder un achat à crédit',
      });
      expect(await prisma.materialOrder.count()).toBe(0);
    });

    it.each([
      ['the manager', () => manager],
      ['a seller', () => seller],
    ])(
      'still refuses %s an ordinary order beyond the balance with 409 INSUFFICIENT_BALANCE',
      async (_, who) => {
        const response = await prepare(20, {
          as: who(),
          goalId: cementGoalId,
        }).expect(409);

        expect(response.body).toMatchObject({ error: 'INSUFFICIENT_BALANCE' });
      },
    );

    it.each([
      ['a string', 'true'],
      ['a number', 1],
    ])('refuses onCredit as %s with a French 400', async (_, onCredit) => {
      const response = await prepare(20, { onCredit }).expect(400);

      expect(response.body.details).toContainEqual({
        field: 'onCredit',
        errors: ['onCredit doit valoir true ou false'],
      });
    });

    it('keeps an ordinary order the default: onCredit false, no amount', async () => {
      const response = await prepare(4, { as: seller }).expect(201);

      expect(response.body).toMatchObject({
        onCredit: false,
        creditAmount: null,
      });
    });
  });

  describe('spending while in debt', () => {
    it('lets the chosen goal pay by itself despite a debt on Unassigned', async () => {
      await inDebt(10000n);

      const order = (
        await prepare(4, { as: seller, goalId: cementGoalId }).expect(201)
      ).body as { id: string };
      await confirmWithPin(order.id).expect(201);

      expect(await goals()).toEqual({ unassigned: -10000n, cement: 0n });
    });

    it('counts none of the debt as spendable', async () => {
      await inDebt(10000n);

      // The goal holds 20 000; Unassigned nothing to spend.
      const response = await prepare(5, {
        as: seller,
        goalId: cementGoalId,
      }).expect(409);

      expect(response.body).toMatchObject({
        error: 'INSUFFICIENT_BALANCE',
        message:
          'Ce bon de 25000 XOF dépasse ce qui est disponible : 20000 XOF (objectif choisi et « Non affecté »)',
      });
    });
  });

  describe('confirming a credit order', () => {
    const creditOrder = async (bags: number, goalId?: string) =>
      (await prepare(bags, { goalId, onCredit: true }).expect(201)).body as {
        id: string;
        reference: string;
      };
    const staffView = async (orderId: string) =>
      (
        await api()
          .get(`/api/v1/stores/${storeId}/orders/${orderId}`)
          .set('Authorization', manager.authorization)
          .expect(200)
      ).body as Record<string, unknown>;

    it('debits it in full by PIN: Unassigned goes below zero, the debt is stored and told', async () => {
      const order = await creditOrder(20, cementGoalId);

      await confirmWithPin(order.id).expect(201);

      expect(await goals()).toEqual({ unassigned: -50000n, cement: 0n });
      const account = await prisma.account.findUniqueOrThrow({
        where: { id: accountId },
      });
      expect(account.balance).toBe(-50000n);
      expect(await owed()).toBe('50000');
      expect(await staffView(order.id)).toMatchObject({
        status: 'CONFIRMED',
        onCredit: true,
        creditAmount: '50000',
      });
      const debit = await prisma.operation.findFirstOrThrow({
        where: { accountId, type: 'MATERIAL_DEBIT' },
      });
      expect(debit).toMatchObject({
        amount: 100000n,
        balanceBefore: 50000n,
        balanceAfter: -50000n,
      });
      const notice = await prisma.notification.findFirstOrThrow({
        where: { operationId: debit.id, channel: 'APP' },
      });
      expect(notice.body).toBe(
        `Achat de 100 000 XOF (bon ${order.reference}) chez Quincaillerie du Carrefour sur votre compte ${account.number}. Nouveau solde : -50 000 XOF. Vous devez maintenant 50 000 XOF à Quincaillerie du Carrefour. Réf. ${debit.reference}.`,
      );
    });

    it('debits it by SMS code the same way', async () => {
      const order = await creditOrder(20, cementGoalId);
      await api()
        .post(`/api/v1/stores/${storeId}/orders/${order.id}/confirmation-code`)
        .set('Authorization', manager.authorization)
        .expect(201);

      await api()
        .post(`/api/v1/stores/${storeId}/orders/${order.id}/confirm`)
        .set('Authorization', seller.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ code: sms.lastCodeFor(customer.phone) })
        .expect(201);

      expect(await goals()).toEqual({ unassigned: -50000n, cement: 0n });
      expect(await staffView(order.id)).toMatchObject({
        confirmedVia: 'SMS_CODE',
        creditAmount: '50000',
      });
    });

    it('debits a credit order on Unassigned itself, leaving the other goals', async () => {
      const order = await creditOrder(10);

      await confirmWithPin(order.id).expect(201);

      expect(await goals()).toEqual({ unassigned: -20000n, cement: 20000n });
      expect(await owed()).toBe('20000');
      expect(await staffView(order.id)).toMatchObject({
        creditAmount: '20000',
      });
    });

    it('adds a second credit order to the debt', async () => {
      await confirmWithPin((await creditOrder(20, cementGoalId)).id).expect(
        201,
      );
      const second = await creditOrder(2);

      expect(await staffView(second.id)).toMatchObject({
        creditAmount: '10000',
      });
      await confirmWithPin(second.id).expect(201);

      expect(await goals()).toEqual({ unassigned: -60000n, cement: 0n });
      expect(await owed()).toBe('60000');
      expect(await staffView(second.id)).toMatchObject({
        creditAmount: '10000',
      });
    });

    it('creates no debt when the money came in before the confirmation', async () => {
      const order = await creditOrder(20, cementGoalId);
      await deposit('60000');

      await confirmWithPin(order.id).expect(201);

      expect(await goals()).toEqual({ unassigned: 10000n, cement: 0n });
      expect(await owed()).toBe('0');
      expect(await staffView(order.id)).toMatchObject({
        onCredit: true,
        creditAmount: null,
      });
      const debit = await prisma.operation.findFirstOrThrow({
        where: { accountId, type: 'MATERIAL_DEBIT' },
      });
      const notice = await prisma.notification.findFirstOrThrow({
        where: { operationId: debit.id, channel: 'APP' },
      });
      expect(notice.body).not.toMatch(/Vous devez/);
    });

    it('moves nothing when the customer refuses a credit order', async () => {
      const order = await creditOrder(20, cementGoalId);

      await api()
        .post(`/api/v1/me/accounts/${accountId}/orders/${order.id}/refuse`)
        .set('Authorization', customer.authorization)
        .send({})
        .expect(200);

      expect(await goals()).toEqual({ unassigned: 30000n, cement: 20000n });
      expect(await owed()).toBe('0');
      expect(await staffView(order.id)).toMatchObject({
        status: 'REFUSED_BY_CUSTOMER',
        creditAmount: null,
      });
    });

    it.each([
      ['on the Ciment goal', () => cementGoalId],
      ['on Unassigned', () => undefined],
    ])(
      'cancels the debt when a paid credit order %s is cancelled (11b)',
      async (_, goalId) => {
        const order = await creditOrder(20, goalId());
        await confirmWithPin(order.id).expect(201);

        await api()
          .post(
            `/api/v1/stores/${storeId}/orders/${order.id}/cancel-after-debit`,
          )
          .set('Authorization', manager.authorization)
          .set('Idempotency-Key', randomUUID())
          .send({ reason: 'Rupture de stock' })
          .expect(201);

        expect(await goals()).toEqual({ unassigned: 30000n, cement: 20000n });
        expect(await owed()).toBe('0');
        const account = await prisma.account.findUniqueOrThrow({
          where: { id: accountId },
        });
        expect(account.balance).toBe(50000n);
        // The history keeps the debt the debit created.
        expect(await staffView(order.id)).toMatchObject({
          status: 'CANCELLED_AFTER_DEBIT',
          creditAmount: goalId() === undefined ? '70000' : '50000',
        });
      },
    );
  });

  describe('repaying the debt', () => {
    /** A confirmed credit order of `bags` on `goalId`: what it leaves owed. */
    const owe = async (bags: number, goalId?: string) => {
      const order = (
        await prepare(bags, { goalId, onCredit: true }).expect(201)
      ).body as { id: string };
      await confirmWithPin(order.id).expect(201);
      return order.id;
    };
    const depositReceipt = async (amount: string, goalId?: string) =>
      (await deposit(amount, goalId)).body as {
        id: string;
        reference: string;
        goal: { id: string };
        debtRepaid: string | null;
        balanceAfter: string;
      };
    const repayments = () =>
      prisma.goalMovement.findMany({ where: { reason: 'DEBT_REPAYMENT' } });
    const move = (sourceGoalId: string, targetGoalId: string, amount: string) =>
      api()
        .post(`/api/v1/me/accounts/${accountId}/goal-movements`)
        .set('Authorization', customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ sourceGoalId, targetGoalId, amount });
    const correct = (operationId: string, amount: string) =>
      api()
        .post(
          `/api/v1/stores/${storeId}/accounts/${accountId}/operations/${operationId}/corrections`,
        )
        .set('Authorization', manager.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ amount, reason: 'Argent non remis' });

    it('repays part of the debt with a deposit to Unassigned, and says so', async () => {
      await owe(20, cementGoalId); // Unassigned -50 000

      const receipt = await depositReceipt('20000');

      expect(receipt).toMatchObject({
        goal: { id: unassignedId },
        debtRepaid: '20000',
        balanceAfter: '-30000',
      });
      expect(await goals()).toEqual({ unassigned: -30000n, cement: 0n });
      expect(await owed()).toBe('30000');
      expect(await repayments()).toEqual([]);
      const account = await prisma.account.findUniqueOrThrow({
        where: { id: accountId },
      });
      const notice = await prisma.notification.findFirstOrThrow({
        where: { operationId: receipt.id, channel: 'APP' },
      });
      expect(notice.body).toBe(
        `Dépôt de 20 000 XOF reçu par Quincaillerie du Carrefour sur votre compte ${account.number}. Dont 20 000 XOF pour rembourser votre dette. Nouveau solde : -30 000 XOF. Réf. ${receipt.reference}.`,
      );
    });

    it('repays the whole debt and keeps the rest in Unassigned', async () => {
      await owe(20, cementGoalId);

      const receipt = await depositReceipt('70000');

      expect(receipt.debtRepaid).toBe('50000');
      expect(await goals()).toEqual({ unassigned: 20000n, cement: 0n });
      expect(await owed()).toBe('0');
    });

    it('repays the debt first with a deposit meant for another goal', async () => {
      await owe(20, cementGoalId);

      const receipt = await depositReceipt('20000', cementGoalId);

      expect(receipt).toMatchObject({
        goal: { id: cementGoalId },
        debtRepaid: '20000',
      });
      expect(await goals()).toEqual({ unassigned: -30000n, cement: 0n });
      expect(await repayments()).toMatchObject([
        {
          sourceGoalId: cementGoalId,
          targetGoalId: unassignedId,
          amount: 20000n,
          authorId: seller.userId,
        },
      ]);
    });

    it('gives the goal what is left once the debt is repaid', async () => {
      await owe(20, cementGoalId);

      const receipt = await depositReceipt('70000', cementGoalId);

      expect(receipt.debtRepaid).toBe('50000');
      expect(await goals()).toEqual({ unassigned: 0n, cement: 20000n });
      expect(await owed()).toBe('0');
    });

    it('gives a deposit without debt no repaid part', async () => {
      const receipt = await depositReceipt('5000');

      expect(receipt.debtRepaid).toBeNull();
      expect(await repayments()).toEqual([]);
    });

    it('repays the debt with a move into Unassigned and with a goal closing', async () => {
      await owe(20); // On Unassigned: -70 000, the Ciment goal keeps 20 000.
      expect(await goals()).toEqual({ unassigned: -70000n, cement: 20000n });

      await move(cementGoalId, unassignedId, '15000').expect(201);
      expect(await owed()).toBe('55000');

      await api()
        .post(`/api/v1/me/accounts/${accountId}/goals/${cementGoalId}/close`)
        .set('Authorization', customer.authorization)
        .expect(200);
      expect(await goals()).toEqual({ unassigned: -50000n, cement: 0n });
      expect(await owed()).toBe('50000');
    });

    it('refuses a move out of Unassigned while it owes', async () => {
      await owe(20);

      await move(unassignedId, cementGoalId, '1000').expect(409);

      expect(await goals()).toEqual({ unassigned: -70000n, cement: 20000n });
    });

    it('brings the debt back when a repaying deposit is corrected', async () => {
      await owe(20, cementGoalId);
      const receipt = await depositReceipt('20000');

      await correct(receipt.id, '20000').expect(201);

      expect(await goals()).toEqual({ unassigned: -50000n, cement: 0n });
      expect(await owed()).toBe('50000');
    });

    it('lets a correction bring back no more than the deposit repaid', async () => {
      await owe(20, cementGoalId);
      const receipt = await depositReceipt('70000'); // repaid 50 000
      // The customer puts the 20 000 left aside in the Ciment goal.
      await move(unassignedId, cementGoalId, '20000').expect(201);

      // The Ciment goal is not the deposit's: Unassigned gives 0 + 50 000.
      const refused = await correct(receipt.id, '70000').expect(409);
      expect(refused.body).toMatchObject({ error: 'INSUFFICIENT_BALANCE' });

      await correct(receipt.id, '50000').expect(201);
      expect(await goals()).toEqual({ unassigned: -50000n, cement: 20000n });
    });

    it('never lets partial corrections bring back more debt than the deposit repaid (F-109)', async () => {
      await owe(12, cementGoalId); // Ciment 0, Unassigned -10 000
      const receipt = await depositReceipt('100000'); // repaid 10 000
      expect(receipt.debtRepaid).toBe('10000');
      // The customer spends the 90 000 left: Unassigned back at 0.
      await move(unassignedId, cementGoalId, '90000').expect(201);

      await correct(receipt.id, '6000').expect(201);
      expect(await owed()).toBe('6000');
      // 4 000 of the repaid debt are left to bring back, not 10 000 again.
      const refused = await correct(receipt.id, '6000').expect(409);
      expect(refused.body).toMatchObject({
        error: 'INSUFFICIENT_BALANCE',
        message:
          'Le compte ne contient que 4000 XOF dans l’objectif du dépôt et « Non affecté », dette remboursée par ce dépôt comprise : le client peut y remettre de l’argent depuis ses autres objectifs',
      });
      await correct(receipt.id, '4000').expect(201);
      expect(await owed()).toBe('10000');
      await correct(receipt.id, '1').expect(409);
      expect(await goals()).toEqual({ unassigned: -10000n, cement: 90000n });
    });

    it('brings back the exact repaid debt after a correction the goal paid (F-112)', async () => {
      await owe(12, cementGoalId); // Ciment 0, Unassigned -10 000
      const receipt = await depositReceipt('30000', cementGoalId);
      expect(receipt.debtRepaid).toBe('10000');
      expect(await goals()).toEqual({ unassigned: 0n, cement: 20000n });

      // Paid by the Ciment goal's own money: no debt comes back.
      const first = await correct(receipt.id, '20000').expect(201);
      expect(await owed()).toBe('0');
      // The last 10 000 never came either: the repaid debt comes back.
      const second = await correct(receipt.id, '10000').expect(201);
      expect(await owed()).toBe('10000');
      expect(await goals()).toEqual({ unassigned: -10000n, cement: 0n });

      const restored = await prisma.operation.findMany({
        where: { id: { in: [first.body.id, second.body.id] } },
        select: { id: true, debtRestored: true },
      });
      expect(
        Object.fromEntries(restored.map((op) => [op.id, op.debtRestored])),
      ).toEqual({ [first.body.id]: null, [second.body.id]: 10000n });
    });

    it('stores the debt each partial correction restored (F-109, F-112)', async () => {
      await owe(12, cementGoalId); // Unassigned -10 000
      const receipt = await depositReceipt('100000'); // repaid 10 000
      await move(unassignedId, cementGoalId, '90000').expect(201);

      const first = await correct(receipt.id, '6000').expect(201);
      const second = await correct(receipt.id, '4000').expect(201);

      const rows = await prisma.operation.findMany({
        where: { correctedOperationId: receipt.id },
        orderBy: { createdAt: 'asc' },
        select: { id: true, debtRestored: true },
      });
      expect(rows).toEqual([
        { id: first.body.id, debtRestored: 6000n },
        { id: second.body.id, debtRestored: 4000n },
      ]);
    });

    it('refuses leaving and closing while the account owes, then allows them once repaid', async () => {
      const orderId = await owe(20, cementGoalId);
      await api()
        .post(`/api/v1/stores/${storeId}/orders/${orderId}/deliver`)
        .set('Authorization', seller.authorization)
        .expect(200);

      const leave = await api()
        .post(`/api/v1/me/accounts/${accountId}/leave`)
        .set('Authorization', customer.authorization)
        .expect(409);
      expect(leave.body).toMatchObject({
        error: 'ACCOUNT_IN_DEBT',
        message:
          'Ce compte doit encore 50000 XOF à la quincaillerie : il ne peut pas être fermé avant le remboursement',
      });
      const close = await api()
        .post(`/api/v1/stores/${storeId}/accounts/${accountId}/close`)
        .set('Authorization', manager.authorization)
        .send({ reason: 'Client parti' })
        .expect(409);
      expect(close.body).toMatchObject({ error: 'ACCOUNT_IN_DEBT' });

      await deposit('50000');
      await api()
        .post(`/api/v1/me/accounts/${accountId}/leave`)
        .set('Authorization', customer.authorization)
        .expect(200);
    });

    it('leaves no gap for the nightly balance check', async () => {
      await owe(20, cementGoalId);
      const receipt = await depositReceipt('20000', cementGoalId);
      await correct(receipt.id, '5000').expect(201);
      await owe(2);

      const result = await app.get(BalanceCheckService).run();

      expect(result).toEqual({ accountsChecked: 1, alertsCreated: 0 });
    });
  });
});
