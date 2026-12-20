/** Remaining time from the already decoded original cold request or warm boot. This grants no
 * startup authority and never restarts the parent's absolute deadline. */
export function localDevRuntimeStartupHandoffRemaining(budgetMs:number,monotonicElapsedMs:number,wallElapsedMs:number):number{
  if(!Number.isSafeInteger(budgetMs)||budgetMs<1||budgetMs>2147483647||!Number.isFinite(monotonicElapsedMs)||monotonicElapsedMs<0||!Number.isFinite(wallElapsedMs)||wallElapsedMs<0||Math.max(monotonicElapsedMs,wallElapsedMs)>=budgetMs)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
  const remaining=Math.floor(budgetMs-Math.max(monotonicElapsedMs,wallElapsedMs));
  if(remaining<1)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');return remaining;
}
