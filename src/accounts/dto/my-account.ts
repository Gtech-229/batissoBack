import { ApiProperty, OmitType } from '@nestjs/swagger';
import type {
  Account,
  HardwareStore,
  Project,
  User,
} from '../../generated/prisma/client.js';
import {
  AccountDetail,
  toAccountFields,
  type GoalWithArticle,
} from './account-detail.js';

export class MyAccountStore {
  @ApiProperty({
    description: 'Identifiant de la quincaillerie',
    example: '0192f0a4-7b1c-7c3e-9d2a-5e6f7a8b9c0d',
  })
  id: string;

  @ApiProperty({
    description: 'Nom de la quincaillerie',
    example: 'Quincaillerie du Carrefour',
  })
  name: string;
}

/** One of the signed-in customer's accounts: the detail, with its store, without who opened it. */
export class MyAccount extends OmitType(AccountDetail, [
  'openedBy',
  'hasIdPhoto',
  // Staff only: the customer is told the account is suspended, never why.
  'statusReason',
  // Staff only too (28): the customer sees who closed it, never why.
  'closedReason',
  // Staff only (31): when the manager last sent a debt reminder.
  'lastDebtReminderAt',
] as const) {
  @ApiProperty({
    description: 'Quincaillerie du compte',
    type: MyAccountStore,
  })
  store: MyAccountStore;
}

export function toMyAccount(
  account: Account & {
    customer: User;
    goals: GoalWithArticle[];
    projects: Project[];
    store: Pick<HardwareStore, 'id' | 'name'>;
  },
): MyAccount {
  return {
    ...toAccountFields(account),
    store: { id: account.store.id, name: account.store.name },
  };
}
