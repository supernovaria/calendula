import { describe, expect, it } from 'vitest';
import { saveQueue } from './saves';

describe('saveQueue', () => {
  it('sends one after another and applies every answer in order', async () => {
    const sent: string[] = [];
    const applied: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const q = saveQueue<string>((r) => applied.push(r), () => {});
    const a = q.save('a', async () => { sent.push('a'); await gate; return 'A'; });
    const b = q.save('b', async () => { sent.push('b'); return 'B'; });
    await Promise.resolve();
    expect(sent).toEqual(['a']); // b waits for a
    expect(q.pending('a') && q.pending('b')).toBe(true);
    release();
    await Promise.all([a, b]);
    expect(applied).toEqual(['A', 'B']);
    expect(q.pending('a') || q.pending('b')).toBe(false);
  });

  it('keeps a field pending while a second save of it is still queued', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const q = saveQueue<number>(() => {}, () => {});
    const first = q.save('x', async () => { await gate; return 1; });
    const second = q.save('x', async () => 2);
    release();
    await first;
    expect(q.pending('x')).toBe(true);
    await second;
    expect(q.pending('x')).toBe(false);
  });

  it('records a failure per field and goes on with the next save', async () => {
    const q = saveQueue<number>(() => {}, () => {});
    expect(await q.save('x', async () => { throw new Error('offline'); })).toBe(false);
    expect(await q.save('y', async () => 1)).toBe(true);
    expect(q.error('x')).toBeInstanceOf(Error);
    expect(q.error('y')).toBe(null);
    q.clearError('x');
    expect(q.error('x')).toBe(null);
  });
});
