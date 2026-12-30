// Right after a browser starts, or right after a tab is created, its debugging socket can refuse a connection for a moment. A test
// should not have to know that: the connection is tried again a few times before the failure is reported.

/** Calls `attempt` until it works, waiting `delaysMs[i]` before attempt `i + 2`; the last error is thrown when every attempt failed. */
export async function retryAttempts<T>(
  attempt: () => Promise<T>,
  options: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const delays = options.delaysMs ?? [50, 100, 200, 400, 800, 1000];
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: unknown;
  for (let i = 0; i <= delays.length; i++) {
    try {
      return await attempt();
    } catch (err) {
      last = err;
      if (i < delays.length) await sleep(delays[i]!);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}
