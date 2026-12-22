/**
 * Undo instead of "Are you sure?" (UI-DESIGN 5): one snackbar, bottom left, for 30 s.
 *
 *   offerUndo({ text: 'Deleted Kiez Kino', undo: () => api.restoreSource(id) })
 *     the action already happened on the server; Undo restores it (backend keeps it 24 h).
 *   offerUndo({ text: 'Dismissed', commit: () => api.needsYou(id, 'dismiss'), undo: … })
 *     the action is held back; `commit` runs when the window ends, another undo replaces
 *     this one, or the page is hidden/closed. Undo just cancels it. If `commit` fails, the
 *     snackbar comes back with `commitError` and the reason (unless another one is showing).
 */
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { Icon } from './icons';
import { Keys } from './ui';
import { errorText } from '../wording';
import { keepaliveDuring } from '../api/client';

export const UNDO_MS = 30_000;
const NOTE_MS = 8000;

interface Offer {
  id: number;
  text: string;
  undo: () => Promise<unknown> | void;
  commit?: () => Promise<unknown> | void;
  /** Said when `commit` fails, before the reason: "Couldn’t dismiss it". */
  commitError?: string;
  ms: number;
}

type Shown = Offer & { state: 'open' | 'undoing' | 'failed' | 'commit-failed'; error?: unknown };

const current = signal<Shown | null>(null);
let timer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;

function clearTimer(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Closes the snackbar; a held-back action still open is sent now (never after Undo was asked for). */
function finish(runCommit: boolean): void {
  const o = current.value;
  clearTimer();
  current.value = null;
  if (o && runCommit && o.state === 'open' && o.commit) {
    // Called right away (not in a later tick), so a request it makes during pagehide gets keepalive.
    let sent: Promise<unknown>;
    try { sent = Promise.resolve(o.commit()); } catch (e) { sent = Promise.reject(e); }
    sent.catch((error: unknown) => {
        // Say so, unless a newer snackbar is showing (the item comes back by itself then).
        if (current.value) return;
        current.value = { ...o, state: 'commit-failed', error };
        timer = setTimeout(() => finish(false), NOTE_MS);
      });
  }
}

export function offerUndo(o: Omit<Offer, 'id' | 'ms'> & { ms?: number }): void {
  finish(true);
  const offer = { ...o, id: ++seq, ms: o.ms ?? UNDO_MS, state: 'open' as const };
  current.value = offer;
  timer = setTimeout(() => finish(true), offer.ms);
}

export async function runUndo(): Promise<void> {
  const o = current.value;
  if (!o || o.state === 'undoing' || o.state === 'commit-failed') return;
  clearTimer();
  current.value = { ...o, state: 'undoing' };
  try {
    await o.undo();
    // A newer snackbar may have taken the slot meanwhile: leave it alone.
    if (current.value?.id === o.id) current.value = null;
  } catch (error) {
    if (current.value?.id !== o.id) return;
    current.value = { ...o, state: 'failed', error };
    timer = setTimeout(() => finish(false), NOTE_MS);
  }
}

/** Held-back actions must not be lost when the tab closes (keepalive lets the request outlive the page). */
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => keepaliveDuring(() => finish(true)));
}

/** For tests: the snackbar's state. */
export const snackbarState = () => current.value;

export function UndoSnackbar() {
  const o = current.value;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      const typing = el instanceof Element && !!el.closest('input, textarea, select, [contenteditable="true"]');
      const s = current.value?.state;
      if (!typing && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && (s === 'open' || s === 'failed')) {
        e.preventDefault();
        void runUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const text = !o ? '' : o.state === 'failed' ? `Couldn’t undo: ${errorText(o.error)}`
    : o.state === 'commit-failed' ? `${o.commitError ?? 'Couldn’t save that'}: ${errorText(o.error)}`
    : o.text;
  return (
    <div class="snackbar-slot" aria-live="polite">
      {o && (
        <div class="snackbar" key={`${o.id}-${o.state === 'commit-failed' ? 'c' : ''}`}>
          <span class="snackbar-text">{text}</span>
          {(o.state === 'open' || o.state === 'undoing') && (
            <button type="button" class="snackbar-undo" disabled={o.state === 'undoing'} onClick={() => void runUndo()}>
              <Icon name="undo" size={14} strokeWidth={2} />Undo<Keys keys="Ctrl Z" />
            </button>
          )}
          <button type="button" class="snackbar-close" aria-label="Close" onClick={() => finish(true)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
