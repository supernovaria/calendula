/**
 * Loading something from the API into a component: data, error and a reload that keeps
 * the old data on screen while the new one loads (nothing blanks or jumps on refresh).
 * Only the latest answer counts: a load that was overtaken by a newer reload, by `set()`
 * (an action that returned the new state) or by unmounting is dropped.
 */
import { useEffect, useRef, useState } from 'preact/hooks';

export interface ResourceState<T> {
  data: T | null;
  error: unknown;
  /** True only before the first answer (show skeletons then, not on refreshes). */
  loading: boolean;
  refreshing: boolean;
}

export interface Resource<T> extends ResourceState<T> {
  reload: () => Promise<T | null>;
  /** Replace the data locally (after an action that returned the new state). */
  set: (next: T | ((old: T | null) => T | null)) => void;
}

/** The hook's logic without Preact (tested in resource.test.ts). */
export function resourceCore<T>(load: () => Promise<T>, emit: (s: ResourceState<T>) => void) {
  let state: ResourceState<T> = { data: null, error: null, loading: true, refreshing: false };
  let seq = 0;
  let loader = load;
  const update = (patch: Partial<ResourceState<T>>) => { state = { ...state, ...patch }; emit(state); };
  return {
    get state() { return state; },
    setLoad(l: () => Promise<T>) { loader = l; },
    async reload(): Promise<T | null> {
      const mine = ++seq;
      update({ refreshing: true });
      try {
        const v = await loader();
        if (mine !== seq) return null;
        update({ data: v, error: null, loading: false, refreshing: false });
        return v;
      } catch (e) {
        if (mine === seq) update({ error: e, loading: false, refreshing: false });
        return null;
      }
    },
    set(next: T | ((old: T | null) => T | null)): void {
      const v = typeof next === 'function' ? (next as (o: T | null) => T | null)(state.data) : next;
      if (v === null) { update({ data: v }); return; }
      seq++; // an older load in flight would bring back the state from before this change
      update({ data: v, error: null, loading: false, refreshing: false });
    },
    dispose(): void { seq++; },
  };
}

export function useResource<T>(load: () => Promise<T>, deps: unknown[] = []): Resource<T> {
  const [, rerender] = useState(0);
  const core = useRef<ReturnType<typeof resourceCore<T>> | null>(null);
  core.current ??= resourceCore<T>(load, () => rerender((n) => n + 1));
  core.current.setLoad(load);
  const c = core.current;

  useEffect(() => { void c.reload(); }, deps);
  useEffect(() => () => c.dispose(), []);

  // Stable functions, so callers can keep them in effects and refs.
  const fns = useRef({ reload: () => c.reload(), set: (n: T | ((old: T | null) => T | null)) => c.set(n) });
  return { ...c.state, ...fns.current };
}
