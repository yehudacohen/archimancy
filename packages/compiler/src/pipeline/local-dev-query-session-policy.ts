/** Private Local DEV host policy. A persistent session is not a cold compiler
 * job. Startup and individual request budgets remain independently bounded;
 * parent EOF, RSS and the finite session wall still retire the same own group.
 * No caller-selected executable/root/PID, public option or effect authority. */
export const minimumLocalDevQuerySessionBudgetMs = 30 * 60 * 1000;
export function localDevQuerySessionBudgetMs(startupBudgetMs: number): number {
  if (!Number.isSafeInteger(startupBudgetMs) || startupBudgetMs < 1 || startupBudgetMs > 2147483647) {
    throw new Error('LOCAL_DEV_QUERY_SESSION_POLICY_INVALID');
  }
  return Math.max(startupBudgetMs, minimumLocalDevQuerySessionBudgetMs);
}
