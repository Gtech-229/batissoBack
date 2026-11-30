import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { CarryOversController } from './carry-overs.controller.js';
import { CorrectionsController } from './corrections.controller.js';
import { CorrectionsService } from './corrections.service.js';
import { DepositsController } from './deposits.controller.js';
import { MyOperationsController } from './my-operations.controller.js';
import { OperationsController } from './operations.controller.js';
import { LedgerService } from './ledger.service.js';

/**
 * The append-only ledger: deposits, notebook carry-overs (30), corrections
 * (11a), and history.
 */
@Module({
  imports: [NotificationsModule],
  controllers: [
    DepositsController,
    CarryOversController,
    CorrectionsController,
    OperationsController,
    MyOperationsController,
  ],
  providers: [LedgerService, CorrectionsService],
})
export class LedgerModule {}
