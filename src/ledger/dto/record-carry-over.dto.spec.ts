import { isValidNotebookDate } from './record-carry-over.dto.js';

const NOW = new Date('2026-11-30T10:00:00.000Z');

describe('isValidNotebookDate', () => {
  it.each(['2026-11-30', '2026-11-29', '2024-02-29', '2000-01-01'])(
    'accepts %s',
    (value) => {
      expect(isValidNotebookDate(value, NOW)).toBe(true);
    },
  );

  it.each([
    ['tomorrow', '2026-12-01'],
    ['the day before the floor', '1999-12-31'],
    ['year 0000, unknown to PostgreSQL (F-107)', '0000-01-01'],
    ['a mistyped year', '0202-11-20'],
    ['an impossible day', '2026-02-30'],
    ['a non-leap 29 February', '2025-02-29'],
    ['month 13', '2026-13-01'],
    ['another format', '30/11/2026'],
    ['a date and time', '2026-11-20T00:00:00Z'],
    ['an empty string', ''],
    ['a number', 20261120],
    ['null', null],
  ])('refuses %s', (_, value) => {
    expect(isValidNotebookDate(value, NOW)).toBe(false);
  });

  it('takes today from the UTC date', () => {
    // 23:30 UTC on the 30th: the 30th is today, the 1st is not yet.
    const lateEvening = new Date('2026-11-30T23:30:00.000Z');
    expect(isValidNotebookDate('2026-11-30', lateEvening)).toBe(true);
    expect(isValidNotebookDate('2026-12-01', lateEvening)).toBe(false);
  });
});
