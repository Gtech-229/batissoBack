/**
 * Credit orders (29). The debt is the Unassigned goal below zero; no other
 * goal ever goes below zero. These functions work on locked balances.
 */

/** The goal an order pays first: its balance, and whether it is Unassigned. */
export interface PayingGoal {
  balance: bigint;
  isSystem: boolean;
}

/**
 * What an ordinary order can spend: the chosen goal, plus what Unassigned
 * holds above zero. A debt on Unassigned never blocks an order the chosen
 * goal can pay by itself.
 */
export function spendable(goal: PayingGoal, unassignedBalance: bigint): bigint {
  const unassigned = unassignedBalance > 0n ? unassignedBalance : 0n;
  return goal.isSystem ? unassigned : goal.balance + unassigned;
}

/** The debt carried by an Unassigned balance: what lies below zero. */
export function debtOf(unassignedBalance: bigint): bigint {
  return unassignedBalance < 0n ? -unassignedBalance : 0n;
}

/**
 * The debt a debit of `total` adds: the goal pays what it holds, Unassigned
 * the rest (the shortfall), going below zero when it holds less. 0 when the
 * money is there.
 */
export function debtIncrease(
  total: bigint,
  goal: PayingGoal,
  unassignedBalance: bigint,
): bigint {
  const fromUnassigned = goal.isSystem
    ? total
    : total > goal.balance
      ? total - goal.balance
      : 0n;
  return debtOf(unassignedBalance - fromUnassigned) - debtOf(unassignedBalance);
}
