import { Injectable } from '@nestjs/common';
import {
  accountClosed,
  accountNotFound,
  accountSuspended,
} from '../accounts/accounts.errors.js';
import { formatAmount, parseAmount } from '../common/money.js';
import {
  paginated,
  toSkipTake,
  type Paginated,
  type PaginationQueryDto,
  ONE_SNAPSHOT,
} from '../common/pagination.js';
import {
  AccountStatus,
  OperationChannel,
  OperationDirection,
  OperationStatus,
  OperationType,
  GoalMovementReason,
  GoalStatus,
  Prisma,
} from '../generated/prisma/client.js';
import type { AuthenticatedUser } from '../mobile-auth/authenticated-user.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CurrentStoreContext } from '../store-access/current-store.js';
import { lockVerifiedStore } from '../store-access/verified-store.js';
import {
  RECEIPT_INCLUDE,
  toOperationReceipt,
  type OperationReceipt,
} from './dto/operation-receipt.js';
import type { RecordCarryOverDto } from './dto/record-carry-over.dto.js';
import type { RecordDepositDto } from './dto/record-deposit.dto.js';
import {
  belowMinDeposit,
  CARRY_OVER_REFUSAL,
  carryOverAboveMaxBalance,
  carryOverNotAllowed,
  DEPOSIT_REFUSAL,
  idempotencyKeyReused,
  maxBalanceExceeded,
  operationNotFound,
  ownAccountCarryOver,
  ownAccountDeposit,
} from './ledger.errors.js';
import {
  formatCarryOverReference,
  formatDepositReference,
} from './operation-reference.js';
import { nextGoalState } from '../goals/goal-state.js';
import { debtOf } from '../orders/order-credit.js';
import { goalClosed, goalNotFound } from '../goals/goals.errors.js';

export interface DepositResult {
  receipt: OperationReceipt;
  /** True when the key had already recorded this deposit: nothing new was written. */
  replayed: boolean;
}

/** What makes a retry the same deposit as the one its key recorded. */
interface DepositRequest {
  storeId: string;
  accountId: string;
  amount: bigint;
  authorId: string;
  /** The chosen goal; undefined means the Unassigned goal. */
  goalId: string | undefined;
}

/** What makes a retry the same carry-over as the one its key recorded. */
interface CarryOverRequest {
  storeId: string;
  accountId: string;
  amount: bigint;
  /** `YYYY-MM-DD`. */
  notebookDate: string;
  authorId: string;
}

/**
 * The ledger: operations are the source of truth, balances are projections
 * changed in the same transaction. Lock order, always: the store row
 * (`FOR SHARE`), then the account row (`FOR UPDATE`). Every money-moving
 * feature takes them in this order, so two transactions never wait on each
 * other in reverse.
 */
@Injectable()
export class LedgerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Records cash handed over at the counter, in one transaction: the store
   * must be verified, the limits hold, the operation is inserted with the
   * balance before and after, and the account and its Unassigned goal gain
   * the amount.
   *
   * Idempotent: the app sends one key per deposit and the same key again when
   * it retries (a lost answer, a timeout). A key that already recorded this
   * deposit gives back its receipt and writes nothing; a key that recorded
   * anything else is refused.
   */
  async deposit(
    store: CurrentStoreContext,
    actor: AuthenticatedUser,
    accountId: string,
    dto: RecordDepositDto,
    idempotencyKey: string,
  ): Promise<DepositResult> {
    const amount = parseAmount(dto.amount);
    const request: DepositRequest = {
      storeId: store.storeId,
      // Lowercase like the goal id: the replay compares it with the stored
      // id, and the URL may carry capitals (F-02).
      accountId: accountId.toLowerCase(),
      amount,
      authorId: actor.userId,
      goalId: dto.goalId?.toLowerCase(),
    };

    // A retry of a recorded deposit gets its receipt, whatever changed since
    // (store suspended, maximum reached): the money is already in.
    const earlier = await this.replay(this.prisma, idempotencyKey, request);
    if (earlier) {
      return earlier;
    }

    try {
      const { result, toNotify } = await this.prisma.$transaction(
        async (tx) => {
          await lockVerifiedStore(tx, store.storeId, DEPOSIT_REFUSAL);

          // FOR UPDATE: deposits on one account run one after the other, so each
          // reads the balance the previous one wrote.
          const [account] = await tx.$queryRaw<
            {
              customerId: string;
              balance: bigint;
              currencyCode: string;
              status: AccountStatus;
            }[]
          >`SELECT "customerId", "balance", "currencyCode", "status" FROM "accounts"
          WHERE "id" = ${accountId}::uuid AND "storeId" = ${store.storeId}::uuid
          FOR UPDATE`;
          if (!account) {
            throw accountNotFound();
          }

          // Asked again under the lock: a retry sent in parallel waited here for
          // the first request, which may have just recorded the deposit.
          const parallel = await this.replay(tx, idempotencyKey, request);
          if (parallel) {
            // Already notified by the request that recorded it.
            return { result: parallel, toNotify: [] };
          }

          if (account.customerId === actor.userId) {
            throw ownAccountDeposit();
          }
          // Under the account lock, which a suspension (16b) and a closing
          // (28) also take.
          if (account.status === AccountStatus.CLOSED) {
            throw accountClosed();
          }
          if (account.status === AccountStatus.SUSPENDED) {
            throw accountSuspended();
          }

          // FOR SHARE: an admin's change to the limits waits for this deposit.
          const [settings] = await tx.$queryRaw<
            { minDeposit: bigint; maxBalance: bigint }[]
          >`SELECT "minDeposit", "maxBalance" FROM "store_settings"
          WHERE "storeId" = ${store.storeId}::uuid
          FOR SHARE`;
          const currency = account.currencyCode;
          if (amount < settings.minDeposit) {
            throw belowMinDeposit(formatAmount(settings.minDeposit), currency);
          }
          // Computed from the locked row, never from a client value.
          const balanceAfter = account.balance + amount;
          if (balanceAfter > settings.maxBalance) {
            const room = settings.maxBalance - account.balance;
            throw maxBalanceExceeded(
              formatAmount(settings.maxBalance),
              formatAmount(room > 0n ? room : 0n),
              currency,
            );
          }

          // The chosen goal of this account, or the Unassigned goal. Read
          // under the account lock: goal balances only change under it.
          const goal = await this.depositGoal(tx, accountId, request.goalId);
          // A debt on Unassigned (29) is repaid first, whatever goal the
          // deposit is for.
          const unassigned = goal.isSystem
            ? goal
            : await tx.goal.findFirstOrThrow({
                where: { accountId, isSystem: true },
              });
          const owedBefore = debtOf(unassigned.balance);
          const repaid = amount < owedBefore ? amount : owedBefore;
          const [{ value }] = await tx.$queryRaw<{ value: bigint }[]>`
          SELECT nextval('operation_reference_deposit_seq') AS value
        `;

          const operation = await tx.operation.create({
            data: {
              reference: formatDepositReference(value),
              accountId,
              storeId: store.storeId,
              goalId: goal.id,
              type: OperationType.DEPOSIT,
              amount,
              direction: OperationDirection.CREDIT,
              currencyCode: currency,
              balanceBefore: account.balance,
              balanceAfter,
              // The cash is in hand: confirmed at once.
              status: OperationStatus.CONFIRMED,
              channel: OperationChannel.CASH,
              // Stored: the receipt keeps it when balances move later.
              debtRepaid: repaid > 0n ? repaid : null,
              authorId: actor.userId,
              idempotencyKey,
              device: actor.deviceId,
            },
            include: RECEIPT_INCLUDE,
          });
          await tx.account.update({
            where: { id: accountId },
            data: { balance: balanceAfter },
          });
          // The goal gains the amount, less what repaid the debt; crossing
          // its target makes it REACHED. Unassigned itself simply rises.
          const goalBalance =
            goal.balance + amount - (goal.isSystem ? 0n : repaid);
          const state = nextGoalState(goal, goalBalance);
          await tx.goal.update({
            where: { id: goal.id },
            data: {
              balance: goalBalance,
              status: state.status,
              reachedAt: state.reachedAt,
            },
          });
          // Another goal's deposit: the repaid part goes on to Unassigned.
          if (!goal.isSystem && repaid > 0n) {
            await tx.goalMovement.create({
              data: {
                accountId,
                sourceGoalId: goal.id,
                targetGoalId: unassigned.id,
                amount: repaid,
                reason: GoalMovementReason.DEBT_REPAYMENT,
                authorId: actor.userId,
                device: actor.deviceId,
              },
            });
            await tx.goal.update({
              where: { id: unassigned.id },
              data: { balance: { increment: repaid } },
            });
          }
          // In this transaction: the deposit and its notifications commit, or
          // roll back, together.
          const notificationIds = await this.notifications.recordDeposit(
            tx,
            operation,
          );
          if (state.justReached) {
            notificationIds.push(
              ...(await this.notifications.recordGoalReached(tx, {
                customerId: operation.account.customerId,
                storeId: operation.storeId,
                storeName: operation.store.name,
                accountNumber: operation.account.number,
                currencyCode: operation.currencyCode,
                operationId: operation.id,
                goal: { ...goal, balance: goalBalance },
              })),
            );
          }
          return {
            result: { receipt: toOperationReceipt(operation), replayed: false },
            toNotify: notificationIds,
          };
        },
      );
      // After the commit, without waiting: the answer never depends on an SMS
      // or push provider (dispatch never throws).
      void this.notifications.dispatch(toNotify);
      return result;
    } catch (error) {
      // The same key sent in parallel for another account: the account locks
      // did not serialize the two, so the unique index refused the second
      // insert. The winner decides: the same deposit, or a reused key.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await this.replay(this.prisma, idempotencyKey, request);
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  }

  /**
   * Records the balance a customer already had in the paper notebook (30), in
   * one transaction, on the Unassigned goal. Only before any other operation:
   * the account holds nothing but carry-overs and their corrections, and its
   * balance is back to zero (a wrong carry-over corrected in full can be
   * replaced). Not cash: channel NOTEBOOK, so no cash closing counts it, and
   * the store's minimum deposit does not apply; its maximum balance does.
   *
   * Idempotent like a deposit: the same key and request give back the receipt.
   */
  async carryOver(
    store: CurrentStoreContext,
    actor: AuthenticatedUser,
    accountId: string,
    dto: RecordCarryOverDto,
    idempotencyKey: string,
  ): Promise<DepositResult> {
    const request: CarryOverRequest = {
      storeId: store.storeId,
      // Lowercase: the replay compares it with the stored id (F-02).
      accountId: accountId.toLowerCase(),
      amount: parseAmount(dto.amount),
      notebookDate: dto.notebookDate,
      authorId: actor.userId,
    };

    // A retry of a recorded carry-over gets its receipt, whatever changed since.
    const earlier = await this.replayCarryOver(
      this.prisma,
      idempotencyKey,
      request,
    );
    if (earlier) {
      return earlier;
    }

    try {
      const { result, toNotify } = await this.prisma.$transaction(
        async (tx) => {
          await lockVerifiedStore(tx, store.storeId, CARRY_OVER_REFUSAL);

          // FOR UPDATE: every operation on this account waits here, so the
          // "nothing else yet" check below holds until the commit.
          const [account] = await tx.$queryRaw<
            {
              customerId: string;
              balance: bigint;
              currencyCode: string;
              status: AccountStatus;
            }[]
          >`SELECT "customerId", "balance", "currencyCode", "status" FROM "accounts"
          WHERE "id" = ${accountId}::uuid AND "storeId" = ${store.storeId}::uuid
          FOR UPDATE`;
          if (!account) {
            throw accountNotFound();
          }

          const parallel = await this.replayCarryOver(
            tx,
            idempotencyKey,
            request,
          );
          if (parallel) {
            return { result: parallel, toNotify: [] };
          }

          if (account.customerId === actor.userId) {
            throw ownAccountCarryOver();
          }
          if (account.status === AccountStatus.CLOSED) {
            throw accountClosed();
          }
          if (account.status === AccountStatus.SUSPENDED) {
            throw accountSuspended();
          }

          // Anything but carry-overs and their corrections, or a carry-over
          // still standing (balance above zero): too late.
          const others = await tx.operation.count({
            where: {
              accountId,
              NOT: [
                { type: OperationType.CARRY_OVER },
                {
                  type: OperationType.CORRECTION,
                  correctedOperation: { type: OperationType.CARRY_OVER },
                },
              ],
            },
          });
          if (others > 0 || account.balance !== 0n) {
            throw carryOverNotAllowed();
          }

          // FOR SHARE: an admin's change to the limit waits for this write.
          const [settings] = await tx.$queryRaw<{ maxBalance: bigint }[]>`
          SELECT "maxBalance" FROM "store_settings"
          WHERE "storeId" = ${store.storeId}::uuid
          FOR SHARE`;
          const currency = account.currencyCode;
          const balanceAfter = account.balance + request.amount;
          if (balanceAfter > settings.maxBalance) {
            throw carryOverAboveMaxBalance(
              formatAmount(settings.maxBalance),
              currency,
            );
          }

          const goal = await tx.goal.findFirstOrThrow({
            where: { accountId, isSystem: true },
          });
          const [{ value }] = await tx.$queryRaw<{ value: bigint }[]>`
          SELECT nextval('operation_reference_carry_over_seq') AS value
        `;

          const operation = await tx.operation.create({
            data: {
              reference: formatCarryOverReference(value),
              accountId,
              storeId: store.storeId,
              goalId: goal.id,
              type: OperationType.CARRY_OVER,
              amount: request.amount,
              direction: OperationDirection.CREDIT,
              currencyCode: currency,
              balanceBefore: account.balance,
              balanceAfter,
              status: OperationStatus.CONFIRMED,
              channel: OperationChannel.NOTEBOOK,
              notebookDate: new Date(`${request.notebookDate}T00:00:00.000Z`),
              authorId: actor.userId,
              idempotencyKey,
              device: actor.deviceId,
            },
            include: RECEIPT_INCLUDE,
          });
          await tx.account.update({
            where: { id: accountId },
            data: { balance: balanceAfter },
          });
          await tx.goal.update({
            where: { id: goal.id },
            data: { balance: goal.balance + request.amount },
          });
          const notificationIds = await this.notifications.recordCarryOver(
            tx,
            operation,
          );
          return {
            result: { receipt: toOperationReceipt(operation), replayed: false },
            toNotify: notificationIds,
          };
        },
      );
      void this.notifications.dispatch(toNotify);
      return result;
    } catch (error) {
      // The same key sent in parallel for another account (see deposit).
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await this.replayCarryOver(
          this.prisma,
          idempotencyKey,
          request,
        );
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  }

  /**
   * An account's operations, newest first, as receipts. The account is looked
   * up with the guard's store, so another store's account is a 404. Readable in
   * every store status.
   */
  async history(
    storeId: string,
    accountId: string,
    query: PaginationQueryDto,
  ): Promise<Paginated<OperationReceipt>> {
    const account = await this.prisma.account.findFirst({
      where: { id: accountId, storeId },
      select: { id: true },
    });
    if (!account) {
      throw accountNotFound();
    }
    return this.operationsOf({ accountId }, query);
  }

  /**
   * The signed-in customer's own account history. The user comes from the
   * session: any account that is not theirs is a 404 (never a 403, so account
   * ids cannot be probed), in every store.
   */
  async myHistory(
    userId: string,
    accountId: string,
    query: PaginationQueryDto,
  ): Promise<Paginated<OperationReceipt>> {
    const account = await this.prisma.account.findFirst({
      where: { id: accountId, customerId: userId },
      select: { id: true },
    });
    if (!account) {
      throw accountNotFound();
    }
    return this.operationsOf({ accountId }, query);
  }

  /** One operation of the signed-in customer's own account: its receipt. */
  async myReceipt(
    userId: string,
    accountId: string,
    operationId: string,
  ): Promise<OperationReceipt> {
    return this.receiptWhere({
      id: operationId,
      accountId,
      account: { customerId: userId },
    });
  }

  /** One operation of this store's account: its receipt. */
  async receipt(
    storeId: string,
    accountId: string,
    operationId: string,
  ): Promise<OperationReceipt> {
    return this.receiptWhere({ id: operationId, accountId, storeId });
  }

  /** A page of operations, newest first; the total from the same snapshot (REPEATABLE READ). */
  async operationsOf(
    where: Prisma.OperationWhereInput,
    query: PaginationQueryDto,
  ): Promise<Paginated<OperationReceipt>> {
    const [operations, total] = await this.prisma.$transaction(
      [
        this.prisma.operation.findMany({
          where,
          include: RECEIPT_INCLUDE,
          // id breaks ties within one millisecond (uuid v7 is time-ordered).
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          ...toSkipTake(query),
        }),
        this.prisma.operation.count({ where }),
      ],
      ONE_SNAPSHOT,
    );
    return paginated(operations.map(toOperationReceipt), total, query);
  }

  /** The one operation matching `where`, or 404 `Opération introuvable`. */
  async receiptWhere(
    where: Prisma.OperationWhereInput,
  ): Promise<OperationReceipt> {
    const operation = await this.prisma.operation.findFirst({
      where,
      include: RECEIPT_INCLUDE,
    });
    if (!operation) {
      throw operationNotFound();
    }
    return toOperationReceipt(operation);
  }

  /**
   * The goal a deposit goes to: the chosen goal of this account (404 when it
   * is not one, 409 when closed), or the Unassigned goal.
   */
  private async depositGoal(
    tx: Prisma.TransactionClient,
    accountId: string,
    goalId: string | undefined,
  ) {
    if (goalId === undefined) {
      return tx.goal.findFirstOrThrow({
        where: { accountId, isSystem: true },
      });
    }
    const goal = await tx.goal.findFirst({ where: { id: goalId, accountId } });
    if (!goal) {
      throw goalNotFound();
    }
    if (goal.status === GoalStatus.CLOSED) {
      throw goalClosed();
    }
    return goal;
  }

  /**
   * The deposit this key already recorded, if any. Null: the key is new. The
   * same store, account, amount, and author: that deposit's receipt. Anything
   * else: 409 IDEMPOTENCY_KEY_REUSED.
   */
  private async replay(
    client: Prisma.TransactionClient,
    idempotencyKey: string,
    request: DepositRequest,
  ): Promise<DepositResult | null> {
    const operation = await client.operation.findUnique({
      where: { idempotencyKey },
      include: RECEIPT_INCLUDE,
    });
    if (!operation) {
      return null;
    }
    const sameDeposit =
      operation.type === OperationType.DEPOSIT &&
      operation.storeId === request.storeId &&
      operation.accountId === request.accountId &&
      operation.amount === request.amount &&
      operation.authorId === request.authorId &&
      // No goal in the request means the Unassigned goal.
      (request.goalId === undefined
        ? operation.goal.isSystem
        : operation.goalId === request.goalId);
    if (!sameDeposit) {
      throw idempotencyKeyReused();
    }
    return { receipt: toOperationReceipt(operation), replayed: true };
  }

  /**
   * The carry-over this key already recorded, if any: the same store, account,
   * amount, notebook day, and author give its receipt; anything else is 409
   * IDEMPOTENCY_KEY_REUSED.
   */
  private async replayCarryOver(
    client: Prisma.TransactionClient,
    idempotencyKey: string,
    request: CarryOverRequest,
  ): Promise<DepositResult | null> {
    const operation = await client.operation.findUnique({
      where: { idempotencyKey },
      include: RECEIPT_INCLUDE,
    });
    if (!operation) {
      return null;
    }
    const same =
      operation.type === OperationType.CARRY_OVER &&
      operation.storeId === request.storeId &&
      operation.accountId === request.accountId &&
      operation.amount === request.amount &&
      operation.authorId === request.authorId &&
      operation.notebookDate?.toISOString().slice(0, 10) ===
        request.notebookDate;
    if (!same) {
      throw idempotencyKeyReused();
    }
    return { receipt: toOperationReceipt(operation), replayed: true };
  }
}
