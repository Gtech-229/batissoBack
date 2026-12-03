import { ApiProperty } from '@nestjs/swagger';

/** What the manager gets back after reminding a customer of their debt (31). */
export class DebtReminderResult {
  @ApiProperty({
    description: 'Date et heure d’envoi du rappel (serveur, UTC)',
    example: '2026-12-03T10:00:00.000Z',
  })
  sentAt: Date;

  @ApiProperty({
    description:
      'Ce que le client doit encore, en unités de la devise, en texte (le montant du rappel)',
    example: '50000',
  })
  amountOwed: string;

  @ApiProperty({
    description:
      'À partir de quand un nouveau rappel est possible (24 h après)',
    example: '2026-12-04T10:00:00.000Z',
  })
  nextReminderAt: Date;
}

/** At most one reminder per account per 24 hours (31). */
export const DEBT_REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
