/** Whether the iPhone's retry of waiting journal deliveries should run now: something waits and no delivery is running. */
export function outboxRetryDue(pending: number, running: boolean): boolean {
  return pending > 0 && !running;
}
