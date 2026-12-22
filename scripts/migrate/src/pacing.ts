/** Clock and sleep are injected so tests run instantly. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
  random(): number;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  random: () => Math.random(),
};

/** Spaces calls at least `intervalMs` apart (≈2 writes/s at 500 ms). */
export class Pacer {
  private next = 0;
  constructor(
    private readonly clock: Clock,
    private readonly intervalMs: number
  ) {}

  async wait(): Promise<void> {
    const now = this.clock.now();
    if (now < this.next) {
      await this.clock.sleep(this.next - now);
    }
    this.next = Math.max(now, this.next) + this.intervalMs;
  }

  /** After a rate-limit answer, hold every later call back as well. */
  pushBack(ms: number): void {
    this.next = Math.max(this.next, this.clock.now() + ms);
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | undefined,
    readonly method: string,
    readonly path: string
  ) {
    super(`Google answered ${status}${reason ? ` (${reason})` : ''} to ${method} ${path}`);
  }
}

const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded']);

/** Worth retrying: rate limits (403 with a usage-limits reason, 429) and server errors. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof HttpError) {
    if (err.status === 429 || err.status >= 500) return true;
    if (err.status === 403 && err.reason !== undefined && RATE_REASONS.has(err.reason)) return true;
    return false;
  }
  // Network failures from fetch surface as TypeError.
  return err instanceof TypeError;
}

export interface RetryOptions {
  maxAttempts: number;
  baseMs: number;
  capMs: number;
}

export const DEFAULT_RETRY: RetryOptions = { maxAttempts: 8, baseMs: 1000, capMs: 64000 };

/** Delay before retry number `attempt` (1-based): exponential with full jitter, never below half the step. */
export function backoffDelay(attempt: number, opts: RetryOptions, random: () => number): number {
  const step = Math.min(opts.capMs, opts.baseMs * 2 ** (attempt - 1));
  return Math.round(step / 2 + random() * (step / 2));
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  clock: Clock,
  opts: RetryOptions = DEFAULT_RETRY,
  onRetry?: (delayMs: number, err: unknown) => void
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err) || attempt >= opts.maxAttempts) throw err;
      const delay = backoffDelay(attempt, opts, clock.random);
      onRetry?.(delay, err);
      await clock.sleep(delay);
    }
  }
}
