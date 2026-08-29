/**
 * Thrown when an upstream HTTP request returns a non-2xx status.
 *
 * `retryable` is derived from the status code so {@link withRetry} can decide
 * whether to back off and try again (429 / 5xx) or fail fast (4xx).
 */
export class HttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly url: string;

  constructor(status: number, url: string, body?: string) {
    super(
      `HTTP ${status} for ${url}` + (body ? `: ${body.slice(0, 200)}` : ""),
    );
    this.name = "HttpError";
    this.status = status;
    this.url = url;
    this.retryable = status === 429 || status >= 500;
  }
}

/** Default retryability check shared by the source adapters. */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof HttpError) return error.retryable;
  // Network-level failures from fetch (DNS, connection reset, timeouts) surface
  // as TypeError / AbortError and are worth retrying.
  if (error instanceof Error) {
    return error.name === "TypeError" || error.name === "AbortError";
  }
  return false;
}
