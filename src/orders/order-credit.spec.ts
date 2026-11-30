import { debtIncrease, debtOf, spendable } from './order-credit.js';

const goal = (balance: bigint) => ({ balance, isSystem: false });
const unassigned = (balance: bigint) => ({ balance, isSystem: true });

describe('spendable', () => {
  it('adds what Unassigned holds to the chosen goal', () => {
    expect(spendable(goal(30000n), 20000n)).toBe(50000n);
  });

  it('ignores a debt on Unassigned: the goal’s own money stays usable', () => {
    expect(spendable(goal(30000n), -10000n)).toBe(30000n);
  });

  it('is what Unassigned holds above zero when it is the paying goal', () => {
    expect(spendable(unassigned(20000n), 20000n)).toBe(20000n);
    expect(spendable(unassigned(-5000n), -5000n)).toBe(0n);
  });
});

describe('debtOf', () => {
  it.each([
    [-20000n, 20000n],
    [0n, 0n],
    [15000n, 0n],
  ])('gives %s -> %s', (balance, debt) => {
    expect(debtOf(balance)).toBe(debt);
  });
});

describe('debtIncrease', () => {
  it('is 0 when the goal and Unassigned hold enough', () => {
    expect(debtIncrease(40000n, goal(30000n), 20000n)).toBe(0n);
  });

  it('is what neither the goal nor Unassigned holds', () => {
    // The goal pays 30 000, Unassigned 20 000 then 50 000 below zero.
    expect(debtIncrease(100000n, goal(30000n), 20000n)).toBe(50000n);
  });

  it('is the whole rest when Unassigned is already in debt', () => {
    expect(debtIncrease(100000n, goal(30000n), -10000n)).toBe(70000n);
  });

  it('counts the total against Unassigned when it is the paying goal', () => {
    expect(debtIncrease(50000n, unassigned(20000n), 20000n)).toBe(30000n);
    expect(debtIncrease(50000n, unassigned(-10000n), -10000n)).toBe(50000n);
  });
});
