import { describe, expect, it } from 'vitest';
import { resourceCore } from './resource';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('resourceCore', () => {
  it('loads, then keeps the data while refreshing', async () => {
    const r = resourceCore(async () => 1, () => {});
    expect(r.state.loading).toBe(true);
    await r.reload();
    expect(r.state).toMatchObject({ data: 1, loading: false, refreshing: false });
  });

  it('drops a load that set() overtook (a background refresh must not undo a save)', async () => {
    const d = deferred<string>();
    const r = resourceCore(() => d.promise, () => {});
    const p = r.reload();
    r.set('saved');
    d.resolve('stale');
    expect(await p).toBe(null);
    expect(r.state.data).toBe('saved');
  });

  it('only the latest of two reloads counts', async () => {
    const a = deferred<string>(), b = deferred<string>();
    const queue = [a, b];
    const r = resourceCore(() => queue.shift()!.promise, () => {});
    const pa = r.reload(), pb = r.reload();
    b.resolve('new');
    await pb;
    a.resolve('old');
    await pa;
    expect(r.state.data).toBe('new');
  });

  it('keeps an error next to old data, and ignores loads after dispose', async () => {
    let fail = false;
    const r = resourceCore(async () => { if (fail) throw new Error('x'); return 1; }, () => {});
    await r.reload();
    fail = true;
    await r.reload();
    expect(r.state.data).toBe(1);
    expect(r.state.error).toBeInstanceOf(Error);
    fail = false;
    const p = r.reload();
    r.dispose();
    await p;
    expect(r.state.error).toBeInstanceOf(Error);
  });

  it('a set() that gives null during the first load leaves the load alone', async () => {
    const d = deferred<number>();
    const r = resourceCore(() => d.promise, () => {});
    const p = r.reload();
    r.set((old) => (old === null ? null : old + 1));
    d.resolve(5);
    await p;
    expect(r.state.data).toBe(5);
  });
});
