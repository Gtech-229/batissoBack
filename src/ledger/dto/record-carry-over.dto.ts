import { ApiProperty } from '@nestjs/swagger';
import { ValidateBy } from 'class-validator';
import { IsAmount } from '../../common/money.js';

const NOTEBOOK_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The earliest notebook day accepted (user decision 2026-11-30, F-107). */
export const EARLIEST_NOTEBOOK_DATE = '2000-01-01';

export const NOTEBOOK_DATE_RULE_MESSAGE =
  'La date du carnet doit être une date réelle au format AAAA-MM-JJ, entre le 01/01/2000 et aujourd’hui';

/**
 * A real calendar day (`2026-02-30` is refused), from 2000-01-01 (which also
 * keeps out year 0000, unknown to PostgreSQL) to today's UTC date: the
 * notebook's last entry cannot be in the future.
 */
export function isValidNotebookDate(value: unknown, now: Date): boolean {
  if (typeof value !== 'string' || !NOTEBOOK_DATE_PATTERN.test(value)) {
    return false;
  }
  const day = new Date(`${value}T00:00:00.000Z`);
  // Round trip: an impossible day rolls over to another one (02-30 -> 03-02).
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    return false;
  }
  return (
    value >= EARLIEST_NOTEBOOK_DATE && value <= now.toISOString().slice(0, 10)
  );
}

export class RecordCarryOverDto {
  // The store's maximum balance is checked in the service, under the lock.
  @ApiProperty({
    description:
      'Solde du client dans le carnet, en unités de la devise, en texte (entier positif, sans décimales)',
    example: '150000',
  })
  @IsAmount()
  amount: string;

  @ApiProperty({
    description:
      'Date de la dernière inscription du carnet (`AAAA-MM-JJ`), du 2000-01-01 à aujourd’hui (date UTC)',
    example: '2026-11-20',
  })
  @ValidateBy(
    {
      name: 'isNotebookDate',
      validator: {
        validate: (value) => isValidNotebookDate(value, new Date()),
      },
    },
    { message: NOTEBOOK_DATE_RULE_MESSAGE },
  )
  notebookDate: string;
}
