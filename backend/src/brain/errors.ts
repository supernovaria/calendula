import type { ReasonCode } from '../api/reasons';

/**
 * A job or request failed for a known reason. `retryable` decides whether the job queue
 * tries again later; `code` is what the UI turns into words. No free text, because
 * error messages from Google can echo titles or addresses.
 */
export class AppError extends Error {
  constructor(
    public readonly code: ReasonCode | string,
    public readonly retryable: boolean,
    public readonly params: Record<string, string | number> = {}
  ) {
    super(code);
    this.name = 'AppError';
  }
}

/** The tick's outbound request allowance is used up; the job continues next tick. */
export class BudgetExhausted extends Error {
  constructor() {
    super('budget_exhausted');
    this.name = 'BudgetExhausted';
  }
}

/** Outbound-request allowance for one alarm tick (the free plan allows 50 per invocation). */
export class Budget {
  used = 0;
  constructor(public readonly limit: number) {}

  get remaining(): number {
    return this.limit - this.used;
  }

  /** Call before every outbound request. */
  take(n = 1): void {
    if (this.used + n > this.limit) throw new BudgetExhausted();
    this.used += n;
  }
}
