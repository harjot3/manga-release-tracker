/**
 * Exponential backoff with full jitter.
 *
 * Design decision #4 in CLAUDE.md: every external API call from a source
 * adapter is wrapped so a rate-limited or briefly failing upstream doesn't
 * blow up a polling run — and jitter keeps retries from all firing in lockstep.
 */

export interface RetryOptions {
  /** Number of retries after the first attempt. Default: 3. */
  retries?: number;
  /** Base delay in ms for the exponential curve. Default: 300. */
  baseDelayMs?: number;
  /** Upper bound on a single delay in ms. Default: 10_000. */
  maxDelayMs?: number;
  /** Return true if the error is worth retrying. Default: retry everything. */
  isRetryable?: (error: unknown) => boolean;
  /** Called before each backoff sleep; handy for logging in tests. */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  /** Injectable for tests. Default: real setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests. Default: Math.random. */
  random?: () => number;
}

const DEFAULTS = {
  retries: 3,
  baseDelayMs: 300,
  maxDelayMs: 10_000,
} as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compute the delay before the given retry attempt (1-indexed).
 *
 * `capped = min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1))`, then full
 * jitter: a uniform random value in `[0, capped]`.
 */
export function backoffDelay(
  attempt: number,
  opts: Pick<RetryOptions, "baseDelayMs" | "maxDelayMs" | "random"> = {},
): number {
  const baseDelayMs = opts.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const maxDelayMs = opts.maxDelayMs ?? DEFAULTS.maxDelayMs;
  const random = opts.random ?? Math.random;

  const exponential = baseDelayMs * 2 ** (attempt - 1);
  const capped = Math.min(maxDelayMs, exponential);
  return Math.floor(random() * capped);
}

/**
 * Run `fn`, retrying on failure with exponential backoff + jitter.
 *
 * Throws the last error once retries are exhausted or `isRetryable` returns
 * false for a thrown error.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const retries = options.retries ?? DEFAULTS.retries;
  const isRetryable = options.isRetryable ?? (() => true);
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const hasAttemptsLeft = attempt < retries;
      if (!hasAttemptsLeft || !isRetryable(error)) {
        throw error;
      }
      const delayMs = backoffDelay(attempt + 1, options);
      options.onRetry?.({ attempt: attempt + 1, delayMs, error });
      await sleep(delayMs);
    }
  }
  // Unreachable: the loop either returns or throws.
  throw lastError;
}
