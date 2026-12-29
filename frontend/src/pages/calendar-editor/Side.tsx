/** The panel's other faces: history, shortcuts, view settings, and the question before a big change. */
import { useEffect, useRef } from 'preact/hooks';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { Button, Keys, Spinner, Switch } from '../../components/ui';
import { cx } from '../../lib/cx';
import { plural } from './model';
import * as store from './store';
import { editing, S, SESSION, WARNINGS, type Entry, type Warning } from './store';

const hhmm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const dayName = (t: number) => new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });

function HistoryRow({ h }: { h: Entry }) {
  const what = h.undone ? 'Redo' : 'Undo';
  return (
    <div class={cx('cw-entry', h.undone && 'is-undone')}>
      <button type="button" class="cw-entry-main" title="Show these events" onClick={() => store.selectEntry(h)}>
        <b>{h.label}</b><small>{plural(h.count, 'event')}, {hhmm(h.at)}{h.undone ? ' · undone' : ''}{h.undone && h.skipped ? `, ${h.skipped} left alone` : ''}</small>
      </button>
      <button type="button" class="icon-btn" title={`${what} this edit`} aria-label={`${what}: ${h.label}`} onClick={() => { store.save(); store.flip(h); }}><Icon name={h.undone ? 'redo' : 'undo'} size={15} /></button>
    </div>
  );
}

export function History() {
  store.tick.value;
  const now = S.history.filter((h) => h.session === SESSION);
  const old = S.history.filter((h) => h.session !== SESSION);
  let day = '';
  return (
    <div class="cw-panel">
      {now.length ? now.map((h) => <HistoryRow key={h.id} h={h} />) : <p class="cw-dim">No edits yet in this session.</p>}
      <div class="cw-line"><span>Before this session</span></div>
      {old.length === 0 && <p class="cw-dim">Nothing in the last 7 days.</p>}
      {old.map((h) => {
        const d = dayName(h.at);
        const head = d !== day ? <h3>{d}</h3> : null;
        day = d;
        return <div key={h.id}>{head}<HistoryRow h={h} /></div>;
      })}
      <p class="cw-dim">Edits made here are kept for 7 days.</p>
    </div>
  );
}

const KEYS: Array<[string, string]> = [
  ['↑ ↓', 'previous, next event'], ['← →', 'day before, after'], ['Shift arrows', 'add to the selection'], ['Enter', 'edit; again: save, next event'],
  ['Shift Enter', 'save, previous event'], ['Tab', 'next field'], ['←', 'in a greyed field: use the suggestion'], ['Esc', 'cancel a drag, leave the field, deselect'],
  ['D', 'tick ✓ and go to the next'], ['Ctrl ↑ ↓', 'a step earlier, later'], ['Ctrl ← →', 'a day earlier, later'], ['N', 'new event'],
  ['T', 'only travel'], ['E', 'leave the editor'], ['Del', 'delete'], ['Ctrl A', 'select everything shown'], ['Ctrl C', 'copy'],
  ['Ctrl V', 'paste into the week shown'], ['Ctrl Z', 'undo'], ['Ctrl Shift Z', 'redo'], ['/', 'search the calendar, also Ctrl F'], ['Ctrl K', 'search all of Calendula'], ['1 – 5', 'the pages'], ['B', 'menu with or without names'], ['?', 'this list'],
];
export function Shortcuts() {
  return (
    <div class="cw-panel">
      <div class="cw-top"><h2>Shortcuts</h2></div>
      <dl class="cw-keys">{[...KEYS, S.prefs.swap_drag ? ['Drag', 'new event of that length; right-drag selects'] as const : ['Right-drag', 'new event of that length'] as const].map(([k, t]) => <div key={k}><dt><Keys keys={k} /></dt><dd>{t}</dd></div>)}</dl>
    </div>
  );
}

const DECLINED: Array<[T.CalLook, string]> = [['faded', 'Faded'], ['struck', 'Struck'], ['strip_l', 'Strip L'], ['strip_r', 'Strip R'], ['hidden', 'Hidden']];
const MAYBE: Array<[T.CalLook, string]> = [['striped', 'Striped'], ['faded', 'Faded'], ['strip_l', 'Strip L'], ['strip_r', 'Strip R'], ['full', 'Normal']];

export function ViewSettings({ onClose }: { onClose: () => void }) {
  store.tick.value;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.cw-settings, [data-settings]'))) onClose(); };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, []);
  const looks = (k: 'declined' | 'maybe', title: string, l: typeof MAYBE) => (
    <div class="cw-setting">
      <span class="field-label">{title}</span>
      <div class="cw-seg" role="group" aria-label={title}>
        {l.map(([v, t]) => <button type="button" key={v} class={cx(S.prefs[k] === v && 'is-on')} aria-pressed={S.prefs[k] === v} onClick={() => store.savePrefs({ [k]: v })}>{t}</button>)}
      </div>
    </div>
  );
  const quiet = S.prefs.no_warning ?? [];
  const setWarning = (k: Warning, on: boolean) => {
    S.quietNow.delete(k);
    store.savePrefs({ no_warning: on ? quiet.filter((x) => x !== k) : [...new Set([...quiet, k])] });
  };
  const line = (label: string, on: boolean, set: (on: boolean) => void, sub?: string, colour?: string) => (
    <div class="cw-toggle" key={label}>
      <span>{colour && <i class="cw-dot" style={{ '--c': colour }} />}{label}{sub && <small>{sub}</small>}</span>
      <Switch label={label} hideLabel checked={on} onChange={set} />
    </div>
  );
  return (
    <div class="cw-settings" role="dialog" aria-label="View settings" ref={ref}>
      <h2>View settings</h2>
      {looks('declined', 'Events you declined', DECLINED)}
      {looks('maybe', 'Events you answered Maybe', MAYBE)}
      {line('Travel blocks', S.prefs.travel_blocks !== false, (on) => store.savePrefs({ travel_blocks: on }))}
      <h2>In the editor</h2>
      <div class="cw-setting">
        <span class="field-label">Dragging over empty space</span>
        <div class="cw-seg" role="group" aria-label="Dragging over empty space">
          {([[false, 'Selects'], [true, 'Creates an event']] as const).map(([v, t]) => <button type="button" key={t} class={cx(!!S.prefs.swap_drag === v && 'is-on')} aria-pressed={!!S.prefs.swap_drag === v} onClick={() => store.savePrefs({ swap_drag: v })}>{t}</button>)}
        </div>
        <small class="cw-dim">Dragging with the right button does the other.</small>
      </div>
      <h2>Ask me before</h2>
      {(Object.keys(WARNINGS) as Warning[]).map((k) => line(WARNINGS[k], !quiet.includes(k) && !S.quietNow.has(k), (on) => setWarning(k, on), S.quietNow.has(k) && !quiet.includes(k) ? 'Off for this session' : undefined))}
      <h2>Calendars</h2>
      {S.calendars.map((c) => line(c.name || c.id, c.shown, (on) => store.showCalendar(c.id, on), undefined, c.color ?? '#5f6b7a'))}
    </div>
  );
}

export function Question() {
  store.tick.value;
  const a = S.ask;
  const go = useRef<HTMLDivElement>(null);
  useEffect(() => { go.current?.querySelector('button')?.focus(); }, [a]);
  if (!a) return null;
  return (
    <div class="cw-ask" role="alertdialog" aria-label={a.title} ref={go}>
      <strong>{a.title}</strong>
      <p>{a.text}</p>
      <div class="cw-buttons">
        <Button size="sm" variant="primary" onClick={() => store.answerAsk('go')}>Go ahead</Button>
        <Button size="sm" onClick={() => store.answerAsk('no')}>Cancel</Button>
      </div>
      <div class="cw-buttons">
        <Button size="sm" title="Goes ahead, and stops this kind of question until you reload" onClick={() => store.answerAsk('this')}>Ignore this for this session</Button>
        <Button size="sm" title="Goes ahead, and stops all of these until you reload" onClick={() => store.answerAsk('all')}>Ignore all for this session</Button>
      </div>
    </div>
  );
}

export function Foot() {
  store.tick.value;
  const can = editing.value && S.history.some((h) => h.session === SESSION && !h.undone);
  return (
    <div class={cx('cw-foot', !!S.problem && 'is-problem')} aria-live="polite">
      {store.unsaved() && <Spinner size={13} />}
      <span title={S.problem || S.message}>{S.problem || S.message}</span>
      {S.problem && <button type="button" class="icon-btn" aria-label="Close" onClick={() => { S.problem = ''; store.bump(); }}><Icon name="x" size={14} /></button>}
      {can && <Button size="sm" icon="undo" title="Undo (Ctrl+Z)" onClick={() => { store.save(); store.undo(); }}>Undo</Button>}
    </div>
  );
}
