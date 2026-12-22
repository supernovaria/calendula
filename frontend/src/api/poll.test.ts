import { describe, expect, it } from 'vitest';
import { poll } from './poll';

describe('poll', () => {
  it('reloads until pending clears', async () => {
    let n = 0;
    const h = poll(async () => ({ n: ++n, pending: n < 3 ? { kind: 'x', since: 0 } : null }), undefined, { intervals: [0] }, { sleep: async () => {}, visible: () => true });
    const r = await h.done;
    expect(r.value).toEqual({ n: 3, pending: null });
    expect(r.timedOut).toBe(false);
  });

  it('gives up after maxMs', async () => {
    let t = 0;
    const h = poll(async () => ({ pending: { kind: 'x', since: 0 } }), undefined, { intervals: [1000], maxMs: 5000 },
      { sleep: async (ms) => { t += ms; }, now: () => t, visible: () => true });
    expect((await h.done).timedOut).toBe(true);
  });

  it('does not repeat old data after a failed load', async () => {
    let n = 0;
    const updates: unknown[] = [];
    const h = poll(async () => {
      n++;
      if (n === 2) throw new Error('offline');
      return { n, pending: n < 3 ? { kind: 'x', since: 0 } : null };
    }, undefined, { intervals: [0], onUpdate: (v) => updates.push(v) }, { sleep: async () => {}, visible: () => true });
    await h.done;
    expect(updates.map((u) => (u as { n: number }).n)).toEqual([1, 3]);
  });

  it('while hidden: no loads, slowest pace, and still times out', async () => {
    let t = 0;
    const waits: number[] = [];
    let loads = 0;
    const h = poll(async () => { loads++; return { pending: { kind: 'x', since: 0 } }; }, undefined, { intervals: [1500, 10000], maxMs: 30_000 },
      { sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t, visible: () => false });
    expect((await h.done).timedOut).toBe(true);
    expect(loads).toBe(0);
    expect(new Set(waits)).toEqual(new Set([10000]));
  });

  it('cancel settles at once, even mid-wait', async () => {
    const h = poll(async () => ({ pending: { kind: 'x', since: 0 } }), undefined, { intervals: [60_000] });
    h.cancel();
    const r = await h.done;
    expect(r.cancelled).toBe(true);
  });
});
