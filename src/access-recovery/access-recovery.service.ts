import { Injectable } from '@nestjs/common';
import { accountNotFound } from '../accounts/accounts.errors.js';
import { AdminAuthService } from '../admin-auth/admin-auth.service.js';
import { ActivityAction, type Prisma } from '../generated/prisma/client.js';
import { sellerNotFound } from '../staff/staff.errors.js';
import type { AuthenticatedUser } from '../mobile-auth/authenticated-user.js';
import { revokeAccess } from '../mobile-auth/revoke-access.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CurrentStoreContext } from '../store-access/current-store.js';
import {
  managerNotFound,
  managerResetNotAllowed,
} from './access-recovery.errors.js';
import type { AccessResetView } from './dto/access-reset-view.js';
import type { AdminResetManagerDto } from './dto/admin-reset-manager.dto.js';
import type { ManagerAccessResetView } from './dto/manager-access-reset-view.js';

/**
 * A manager resets a person's access after a lost phone or a forgotten PIN
 * (14a). The reset applies to the person everywhere: they sign in again with an
 * SMS code and choose a new PIN, as at activation.
 */
@Injectable()
export class AccessRecoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly adminAuth: AdminAuthService,
  ) {}

  /**
   * A platform admin resets a store manager's access (32): the one path for a
   * manager, whom another manager never resets. The admin's password is
   * re-confirmed first, so a wrong one counts in the login lockout even when
   * nothing is reset. The target must be an active MANAGER of this store; any
   * other user answers the same 404. The reset applies everywhere, like the
   * counter reset, and is recorded with the admin and the reason.
   */
  async resetManager(
    adminId: string,
    storeId: string,
    userId: string,
    dto: AdminResetManagerDto,
  ): Promise<ManagerAccessResetView> {
    await this.adminAuth.confirmPassword(adminId, dto.currentPassword);
    const clearSecurityQuestions = dto.clearSecurityQuestions === true;

    const { view, notificationIds } = await this.prisma.$transaction(
      async (tx) => {
        const membership = await tx.storeMember.findFirst({
          where: { storeId, userId, role: 'MANAGER', active: true },
          select: {
            user: { select: { phone: true, firstName: true, lastName: true } },
          },
        });
        if (!membership) {
          throw managerNotFound();
        }
        const { user } = membership;

        const resetAt = new Date();
        const { sessionsRevoked, devicesUntrusted, securityQuestionsCleared } =
          await revokeAndClear(
            tx,
            { id: userId, phone: user.phone },
            clearSecurityQuestions,
            resetAt,
          );
        await tx.managerAccessReset.create({
          data: {
            adminId,
            userId,
            storeId,
            reason: dto.reason,
            securityQuestionsCleared,
            sessionsRevoked,
            devicesUntrusted,
            createdAt: resetAt,
          },
        });
        const notificationIds = await this.notifications.recordAdminAccessReset(
          tx,
          {
            userId,
            storeId,
          },
        );
        return {
          view: {
            firstName: user.firstName,
            lastName: user.lastName,
            resetAt,
            sessionsRevoked,
            devicesUntrusted,
            securityQuestionsCleared,
          },
          notificationIds,
        };
      },
    );
    void this.notifications.dispatch(notificationIds);
    return view;
  }

  /** Resets the holder of an account of this store. */
  async resetAccountHolder(
    store: CurrentStoreContext,
    actor: AuthenticatedUser,
    accountId: string,
    clearSecurityQuestions: boolean,
  ): Promise<AccessResetView> {
    const account = await this.prisma.account.findFirst({
      where: { id: accountId, storeId: store.storeId },
      select: { customerId: true },
    });
    if (!account) {
      throw accountNotFound();
    }
    return this.reset(store, actor, account.customerId, clearSecurityQuestions);
  }

  /**
   * Resets a member of this store's team, active or not. An active manager is
   * refused by `reset`, like every other path to one.
   */
  async resetSeller(
    store: CurrentStoreContext,
    actor: AuthenticatedUser,
    userId: string,
    clearSecurityQuestions: boolean,
  ): Promise<AccessResetView> {
    const member = await this.prisma.storeMember.findUnique({
      where: { userId_storeId: { userId, storeId: store.storeId } },
      select: { id: true },
    });
    if (!member) {
      throw sellerNotFound();
    }
    return this.reset(store, actor, userId, clearSecurityQuestions);
  }

  private async reset(
    store: CurrentStoreContext,
    actor: AuthenticatedUser,
    userId: string,
    clearSecurityQuestions: boolean,
  ): Promise<AccessResetView> {
    const { view, notificationIds } = await this.prisma.$transaction(
      async (tx) => {
        const managerships = await tx.storeMember.count({
          where: { userId, role: 'MANAGER', active: true },
        });
        if (managerships > 0) {
          throw managerResetNotAllowed();
        }
        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { phone: true, firstName: true, lastName: true },
        });
        const { name: storeName } = await tx.hardwareStore.findUniqueOrThrow({
          where: { id: store.storeId },
          select: { name: true },
        });

        const resetAt = new Date();
        const { sessionsRevoked, devicesUntrusted, securityQuestionsCleared } =
          await revokeAndClear(
            tx,
            { id: userId, phone: user.phone },
            clearSecurityQuestions,
            resetAt,
          );
        if (securityQuestionsCleared) {
          await tx.activityLog.create({
            data: {
              storeId: store.storeId,
              userId: actor.userId,
              action: ActivityAction.SECURITY_QUESTIONS_CLEARED,
              newValue: { targetUserId: userId },
              device: actor.deviceId,
            },
          });
        }

        await tx.activityLog.create({
          data: {
            storeId: store.storeId,
            userId: actor.userId,
            action: ActivityAction.ACCESS_RESET,
            newValue: {
              targetUserId: userId,
              sessionsRevoked,
              devicesUntrusted,
              securityQuestionsCleared,
            },
            device: actor.deviceId,
          },
        });
        const notificationIds = await this.notifications.recordAccessReset(tx, {
          userId,
          storeId: store.storeId,
          storeName,
        });
        return {
          view: {
            firstName: user.firstName,
            lastName: user.lastName,
            resetAt,
            sessionsRevoked,
            devicesUntrusted,
          },
          notificationIds,
        };
      },
    );
    void this.notifications.dispatch(notificationIds);
    return view;
  }
}

/**
 * Takes the person's access away everywhere (`revokeAccess`) and, only when
 * asked, clears their security answers and the recovery lockout: without
 * that, the SIM alone is not enough to choose a PIN (14b). Shared by the
 * counter reset (14a) and the admin reset of a manager (32).
 */
async function revokeAndClear(
  tx: Prisma.TransactionClient,
  user: { id: string; phone: string },
  clearSecurityQuestions: boolean,
  at: Date,
): Promise<{
  sessionsRevoked: number;
  devicesUntrusted: number;
  securityQuestionsCleared: boolean;
}> {
  const { sessionsRevoked, devicesUntrusted } = await revokeAccess(
    tx,
    user,
    at,
  );
  let securityQuestionsCleared = false;
  if (clearSecurityQuestions) {
    const { count } = await tx.userSecurityAnswer.deleteMany({
      where: { userId: user.id },
    });
    securityQuestionsCleared = count > 0;
    await tx.user.update({
      where: { id: user.id },
      data: { failedRecoveryAttempts: 0, recoveryLockedUntil: null },
    });
  }
  return { sessionsRevoked, devicesUntrusted, securityQuestionsCleared };
}
