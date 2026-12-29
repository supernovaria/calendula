/** The right-click menu, and the label that follows the pointer while you drag. */
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from '../../components/icons';
import { cx } from '../../lib/cx';
import * as store from './store';
import { editing, S } from './store';
import { clock, dayText, editable, inStrip, isAway, plural, tripOf, type Ev } from './model';

/** `edits`: from looking, it goes into the editor first and shows a shovel. `keys` work only in the editor. */
type Item = { label: string; hint?: string; keys?: string; edits?: boolean; run: () => void } | 'line' | false | null | undefined;
interface Open { x: number; y: number; answers: Ev[]; items: Item[] }
export const menu = signal<Open | null>(null);
/** Ends the drag that's going on and puts everything back; null when nothing is being dragged. */
export const drag = { cancel: null as (() => void) | null };
export const pointerLabel = signal<{ x: number; y: number; main: string; sub: string } | null>(null);

export function eventMenu(at: { clientX: number; clientY: number }, uid: string): void {
  if (!S.sel.has(uid)) { S.anchor = uid; store.pick([uid]); }
  const es = store.picked();
  const e = es[0];
  if (!e) return;
  const one = es.length === 1;
  const mine = es.some(editable);
  const t = one ? store.tip(e) : null;
  const placed = es.filter((x) => x.key && x.place && !inStrip(x));
  const off = placed.length > 0 && placed.every((x) => x.mode === 'skip');
  menu.value = {
    x: at.clientX, y: at.clientY, answers: es.filter((x) => x.answer !== null && !x.readOnly),
    items: [
      one && mine && { label: 'Edit', keys: 'Enter', edits: true, run: () => store.focus(tripOf(e) ? 'to' : isAway(e) ? 'ap' : 'title') },
      mine && !es.every((x) => x.draft) && { label: 'Tick ✓', keys: 'D', edits: true, run: store.tickDone },
      !es.every((x) => x.draft) && { label: 'Duplicate', edits: true, run: () => store.addCopies(store.picked(), 0, 'Duplicated') },
      !es.every((x) => x.draft) && { label: 'Copy', keys: 'Ctrl C', run: () => { if (!editing.value) store.flash('Copied'); store.copy(); } },
      t && 'line', ...(t?.offers.map((o) => ({ label: o.label, edits: true, run: () => store.takeOffer(o) })) ?? []),
      'line',
      placed.length > 0 && { label: off ? 'Bring back the travel block' : 'No travel block', edits: true, run: () => store.setTravelBlocks(off) },
      one && !e.draft && { label: 'Find all with this title', run: () => { store.search(`title:"${e.title.replace(/^✓ /, '')}"`); if (editing.value) store.pick(store.shown().map((x) => x.uid)); } },
      one && !!e.link && { label: 'Open in Google Calendar', run: () => { window.open(e.link!, '_blank', 'noopener'); } },
      mine && { label: 'Delete', keys: 'Del', edits: true, run: store.remove },
    ],
  };
}

export function createMenu(at: { clientX: number; clientY: number }, day: number, minute: number | null): void {
  const when = minute === null ? dayText(day) : clock(minute);
  menu.value = {
    x: at.clientX, y: at.clientY, answers: [],
    items: [
      { label: 'New event', hint: when, edits: true, run: () => (minute === null ? store.newEvent(day, 0, 0, { allday: true, days: 1 }) : store.newEvent(day, minute)) },
      { label: 'New trip', hint: when, edits: true, run: () => store.newTrip({ day, start: minute ?? 0, nt: minute === null }) },
      { label: 'New time away', hint: dayText(day), edits: true, run: () => store.newAway(day, 0) },
      minute !== null && S.sender && { label: 'New invite', hint: when, edits: true, run: () => store.newInvite(day, minute) },
      'line',
      !!S.clip?.events.length && { label: `Paste ${plural(S.clip.events.length, 'event')}`, keys: 'Ctrl V', edits: true, run: store.paste },
      !editing.value ? S.view === 'week' && { label: S.mark === day ? 'Stop highlighting this day' : 'Highlight this day', run: () => store.toggleMark(day) }
        : { label: 'Select this day', run: () => store.pick(store.shown().filter((e) => e.day === day).map((e) => e.uid)) },
    ],
  };
}

const ANSWERS = [['yes', 'Yes', 'check'], ['maybe', 'Maybe', 'question'], ['no', 'No', 'x']] as const;

export function Menu() {
  const m = menu.value;
  const ref = useRef<HTMLDivElement>(null);
  // Placed once its size is known, so it never leaves the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !m) return;
    el.style.left = `${Math.max(8, Math.min(m.x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(m.y, innerHeight - el.offsetHeight - 8))}px`;
  }, [m]);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.cw-menu'))) menu.value = null; };
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('blur', close);
    return () => { document.removeEventListener('pointerdown', close, true); window.removeEventListener('blur', close); };
  }, [m]);
  if (!m) return null;
  const looking = !editing.value;
  const run = (f: () => void, edits = false) => { menu.value = null; if (edits && looking) store.setEditing(true); f(); };
  const items = m.items.filter((i): i is Exclude<Item, false | null | undefined> => !!i).filter((i, k, l) => i !== 'line' || (k > 0 && k < l.length - 1 && l[k - 1] !== 'line'));
  return (
    <div class="cw-menu" role="menu" ref={ref} onMouseDown={(e) => e.preventDefault()}>
      {m.answers.length > 0 && (
        <div class="cw-answers">
          {ANSWERS.map(([a, label, icon]) => (
            <button type="button" role="menuitemradio" aria-checked={m.answers.every((x) => x.answer === a)} key={a}
              class={cx(m.answers.every((x) => x.answer === a) && 'is-on')} onClick={() => run(() => store.setAnswer(a))}>
              <Icon name={icon} size={19} strokeWidth={2} />{label}
            </button>
          ))}
        </div>
      )}
      {items.map((i, k) => (i === 'line' ? <hr key={k} /> : (
        <button type="button" role="menuitem" key={i.label} onClick={() => run(i.run, i.edits)} title={looking && i.edits ? 'Opens the editor' : undefined}>
          <span>{i.label}</span>{(i.hint || (!looking && i.keys)) && <small>{i.hint ?? i.keys}</small>}{looking && i.edits && <Icon name="shovel" size={14} />}
        </button>
      )))}
    </div>
  );
}

export function PointerLabel() {
  const p = pointerLabel.value;
  return p && (
    <div class="cw-pill" style={{ left: `${Math.min(p.x + 16, innerWidth - 190)}px`, top: `${p.y + 14}px` }}>{p.main}{p.sub && <small>{p.sub}</small>}</div>
  );
}
