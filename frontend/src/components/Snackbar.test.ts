import { afterEach, describe, expect, it, vi } from 'vitest';
import { offerUndo, runUndo, snackbarState } from './Snackbar';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('undo snackbar', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('sends a held-back action when replaced, but never after Undo', async () => {
    const sent: string[] = [];
    offerUndo({ text: 'A', undo: () => {}, commit: () => { sent.push('A'); } });
    offerUndo({ text: 'B', undo: () => {}, commit: () => { sent.push('B'); } });
    expect(sent).toEqual(['A']);
    await runUndo();
    offerUndo({ text: 'C', undo: () => {} });
    expect(sent).toEqual(['A']);
  });

  it('a slow undo does not close a newer snackbar', async () => {
    let finish!: () => void;
    offerUndo({ text: 'Deleted X', undo: () => new Promise<void>((r) => { finish = r; }) });
    const undoing = runUndo();
    offerUndo({ text: 'Deleted Y', undo: () => {} });
    finish();
    await undoing;
    expect(snackbarState()?.text).toBe('Deleted Y');
  });

  it('says so when the held-back action fails', async () => {
    vi.useFakeTimers();
    offerUndo({ text: 'Dismissed', commitError: 'Couldn’t dismiss it', undo: () => {}, commit: async () => { throw new Error('offline'); } });
    vi.advanceTimersByTime(30_000);
    vi.useRealTimers();
    await tick();
    expect(snackbarState()?.state).toBe('commit-failed');
  });
});
