import { Module } from '@nestjs/common';
import { AdminAuthModule } from '../admin-auth/admin-auth.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { AdminAccessRecoveryController } from './admin-access-recovery.controller.js';
import { AccessRecoveryController } from './access-recovery.controller.js';
import { AccessRecoveryService } from './access-recovery.service.js';

/**
 * Access resets after a lost phone or a forgotten PIN: by a manager at the
 * counter (14a), and a manager's own by a platform admin (32).
 */
@Module({
  // AdminAuthModule for the admin's password re-confirmation (32).
  imports: [NotificationsModule, AdminAuthModule],
  controllers: [AccessRecoveryController, AdminAccessRecoveryController],
  providers: [AccessRecoveryService],
})
export class AccessRecoveryModule {}
