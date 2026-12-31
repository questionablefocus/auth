const MINUTE = 60_000;

/** Time for a burst up to a rate limit (under a second on CI), short enough to wait within a test's 5 seconds. */
const BURST_ALLOWANCE = 2_500;

/**
 * Waits, if need be, until the current minute has time left for a burst of requests. The local rate limiter counts
 * in windows aligned to the wall clock's minutes (Miniflare's ratelimit object), so a burst that straddles one is
 * split between two and never reaches the limit.
 */
export async function waitForTimeInThisRateLimitMinute(): Promise<void> {
  const leftInThisMinute = MINUTE - (Date.now() % MINUTE);
  if (leftInThisMinute < BURST_ALLOWANCE) await new Promise((resolve) => setTimeout(resolve, leftInThisMinute + 50));
}
