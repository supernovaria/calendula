/**
 * Saving several fields of one settings object (PATCH answers with the whole object).
 * Saves go out one after another, so every answer already holds the changes sent before it and
 * can be applied as it comes; each field has its own pending state and error.
 */
import { useRef, useState } from 'preact/hooks';

export interface Saves<R> {
  /** Runs `send` after the saves before it; applies its answer. Resolves true when it saved. */
  save(key: string, send: () => Promise<R>): Promise<boolean>;
  pending(key: string): boolean;
  error(key: string): unknown;
  clearError(key: string): void;
}

/** The logic without Preact (tested in saves.test.ts). */
export function saveQueue<R>(apply: (r: R) => void, emit: () => void): Saves<R> {
  let chain: Promise<unknown> = Promise.resolve();
  const busy = new Map<string, number>();
  const errors = new Map<string, unknown>();
  return {
    save(key, send) {
      busy.set(key, (busy.get(key) ?? 0) + 1);
      errors.delete(key);
      emit();
      const run = chain.then(async () => {
        try {
          apply(await send());
          return true;
        } catch (e) {
          errors.set(key, e);
          return false;
        } finally {
          const n = (busy.get(key) ?? 1) - 1;
          if (n > 0) busy.set(key, n); else busy.delete(key);
          emit();
        }
      });
      chain = run;
      return run;
    },
    pending: (key) => busy.has(key),
    error: (key) => errors.get(key) ?? null,
    clearError: (key) => { if (errors.delete(key)) emit(); },
  };
}

export function useSaves<R>(apply: (r: R) => void): Saves<R> {
  const [, rerender] = useState(0);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const q = useRef<Saves<R> | null>(null);
  q.current ??= saveQueue<R>((r) => applyRef.current(r), () => rerender((n) => n + 1));
  return q.current;
}
