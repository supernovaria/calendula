/**
 * A button for bulk actions that must be held for a few seconds (design guide 7: guard big
 * actions with a deliberate gesture). Mouse, touch, Space or Enter; the count is in whole
 * seconds and a thin bar fills; letting go early cancels. The width never changes.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from '../../components/icons';
import { Spinner, Tooltip } from '../../components/ui';
import { HOLD_MS, holdSecondsLeft } from './logic';

export interface HoldButtonProps {
  label: string;
  /** While holding: `${holding} 3`. */
  holding: string;
  tooltip: string;
  icon?: IconName;
  onDone: () => Promise<void> | void;
  unavailable?: string;
  ms?: number;
}

export function HoldButton({ label, holding, tooltip, icon, onDone, unavailable, ms = HOLD_MS }: HoldButtonProps) {
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const startedAt = useRef(0);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = () => {
    if (tick.current) clearInterval(tick.current);
    tick.current = null;
    setLeft(null);
  };
  useEffect(() => stop, []);

  const start = () => {
    if (busy || unavailable || tick.current) return;
    startedAt.current = Date.now();
    setLeft(holdSecondsLeft(0, ms));
    tick.current = setInterval(() => {
      const elapsed = Date.now() - startedAt.current;
      if (elapsed >= ms) {
        stop();
        setBusy(true);
        void (async () => {
          try { await onDone(); }
          catch (e) { console.error('[hold] action failed', e); } // callers show their own errors
          finally { setBusy(false); }
        })();
      } else setLeft(holdSecondsLeft(elapsed, ms));
    }, 100);
  };

  const isKey = (e: KeyboardEvent) => e.key === ' ' || e.key === 'Enter';

  const btn = (
    <button
      type="button"
      class={left !== null ? 'btn btn-outline hold-btn is-holding' : 'btn btn-outline hold-btn'}
      aria-disabled={unavailable ? true : undefined}
      aria-label={label}
      aria-busy={busy || undefined}
      onPointerDown={(e) => { if (e.button === 0) { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); start(); } }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(e) => { if (isKey(e)) { e.preventDefault(); if (!e.repeat) start(); } if (e.key === 'Escape') stop(); }}
      onKeyUp={(e) => { if (isKey(e)) stop(); }}
      onBlur={stop}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span class="hold-fill" aria-hidden="true" />
      {busy ? <Spinner size={14} /> : icon && <Icon name={icon} size={14} strokeWidth={2} />}
      {/* Both labels share one cell, so the button is as wide as the longer one. */}
      <span class="hold-labels">
        <span class={left === null ? 'hold-label' : 'hold-label is-hidden'}>{label}</span>
        <span class={left !== null ? 'hold-label num' : 'hold-label num is-hidden'} aria-hidden="true">{`${holding} ${left ?? Math.ceil(ms / 1000)}`}</span>
      </span>
      {/* The countdown for screen readers: always in the page, so changes are announced. */}
      <span class="sr-only" aria-live="polite">{left !== null ? `${holding} ${left}` : ''}</span>
    </button>
  );
  return <Tooltip text={unavailable ?? tooltip}>{btn}</Tooltip>;
}
