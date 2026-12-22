/**
 * Polling for objects with a `pending` field (UI-SPEC 3): reload until `pending` is null.
 * Starts quick and backs off (1.5 s → 10 s), pauses while the tab is hidden (checking back at
 * the slowest pace), and gives up after `maxMs` (the object is shown as it last was; the caller
 * decides what to say). `cancel()` settles `done` at once.
 */
import type { Pending } from './types';

export interface PollOptions {
  /** Waits between loads, in ms; the last one repeats. */
  intervals?: number[];
  maxMs?: number;
  /** Each value that loaded (not called again after a failed load). */
  onUpdate?: (value: unknown) => void;
}

export const DEFAULT_INTERVALS = [1500, 2000, 3000, 5000, 8000, 10000];

export interface PollHandle<T> {
  /** Resolves with the first value that isn't pending, or the last one on timeout/cancel. */
  done: Promise<{ value: T | null; timedOut: boolean; cancelled: boolean }>;
  cancel(): void;
}

export function hasPending(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as { pending?: Pending | null }).pending != null;
}

export function poll<T>(
  load: () => Promise<T>,
  isPending: (value: T) => boolean = hasPending,
  opts: PollOptions = {},
  deps: { now?: () => number; sleep?: (ms: number) => Promise<void>; visible?: () => boolean } = {},
): PollHandle<T> {
  const intervals = opts.intervals ?? DEFAULT_INTERVALS;
  const maxMs = opts.maxMs ?? 10 * 60_000;
  const now = deps.now ?? Date.now;
  const visible = deps.visible ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible');
  let cancelled = false;
  let last: T | null = null;
  let stop: () => void = () => {};
  const stopped = new Promise<void>((r) => { stop = r; });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(() => { timers.delete(t); r(); }, ms); timers.add(t); }));
  const slowest = Math.max(...intervals);

  const run = (async () => {
    const start = now();
    for (let i = 0; ; ) {
      const hidden = !visible();
      await Promise.race([sleep(hidden ? slowest : intervals[Math.min(i, intervals.length - 1)]!), stopped]);
      if (cancelled) return { value: last, timedOut: false, cancelled: true };
      if (visible()) {
        i++;
        let ok = false;
        try {
          last = await Promise.race([load(), stopped.then(() => last as T)]);
          ok = true;
        } catch {
          // A failed load is retried on the next round; the caller shows its own error state.
        }
        if (cancelled) return { value: last, timedOut: false, cancelled: true };
        if (ok && last !== null) {
          opts.onUpdate?.(last);
          if (!isPending(last)) return { value: last, timedOut: false, cancelled: false };
        }
      }
      if (now() - start > maxMs) return { value: last, timedOut: true, cancelled: false };
    }
  })();

  return {
    done: run,
    cancel: () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      stop();
    },
  };
}
