/**
 * Calendar (/calendar): your Google Calendar by the week, for changing one event or fifty at
 * once. It opens for looking only; the editor is a mode of its own. There, everything saves to Google as you go and can be undone for 7 days (backend
 * calendar/routes.ts). /calendar/<ISO time> opens that week and picks what starts then.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { path } from '../../app/router';
import { ApiError } from '../../api/client';
import { Icon } from '../../components/icons';
import { AppLink } from '../../components/Page';
import { Button, IconButton, InlineError, Keys, Spinner, useVisibleInterval } from '../../components/ui';
import { cx } from '../../lib/cx';
import { List } from './List';
import { Month } from './Month';
import { Overview } from './Overview';
import { Card } from './Card';
import { drag, Menu, menu, PointerLabel } from './Menu';
import { isAway, minuteOf, OPERATORS, monthName, shortDate, tripOf } from './model';
import { Panel, places, suggestion, usePlace } from './Panel';
import { Foot, History, Question, Shortcuts, ViewSettings } from './Side';
import * as store from './store';
import { editing, S, type Field, type Tab } from './store';
import { pointer, Week } from './Week';
import './calendar-editor.css';

export { editing };
export const CALENDAR_PAGE = '/calendar';

function weekTitle(monday: number): string {
  return `${shortDate(monday)} – ${shortDate(monday + 6)}`;
}

/** The page's keys. Handled before the app's own (capture), so ? and Ctrl+Z mean the calendar's here. */
function onKey(e: KeyboardEvent): void {
  // The app's search or a dialog is open above the page.
  if (document.querySelector('.overlay')) return;
  const k = e.key;
  const c = e.ctrlKey || e.metaKey;
  const el = document.activeElement as HTMLInputElement | null;
  const f = el?.dataset?.f as Field | undefined;
  const inSearch = el?.id === 'cw-search';
  const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  const arrow = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[k];

  // Esc drops what you're dragging where it came from; other keys wait until it's over.
  if (drag.cancel) { take(); if (k === 'Escape') drag.cancel(); return; }
  if (c && !e.altKey && k.toLowerCase() === 'k') { store.save(); return; } // the app opens its search
  if (c && !e.altKey && k.toLowerCase() === 'f') { take(); const s = document.getElementById('cw-search') as HTMLInputElement | null; s?.focus(); s?.select(); return; }
  if (S.ask) { if (k === 'Escape') { take(); store.answerAsk('no'); } return; }
  if (!editing.value) { lookingKey(e, k, c, el, inSearch, arrow, take); return; }
  if (menu.value && k === 'Escape') { take(); menu.value = null; return; }
  if (c && !e.altKey && (k.toLowerCase() === 'z' || k.toLowerCase() === 'y') && !inSearch) {
    take();
    const again = k.toLowerCase() === 'y' || e.shiftKey;
    if (S.live && !S.live.drag && !again) { store.cancelTyping(); return; }
    store.save();
    if (again) store.redo(); else store.undo();
    return;
  }
  // In a text, Ctrl+← and → go from word to word once you've typed or put the cursor somewhere.
  const words = !!arrow?.[1] && !!f && TEXTS.includes(f) && (!!S.live || el!.selectionStart !== 0 || el!.selectionEnd !== el!.value.length);
  if (arrow && c && !e.altKey && !e.shiftKey && S.sel.size && !words && (f || !el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.type === 'checkbox')) { take(); store.shift(arrow[0] * S.stepM, arrow[1] * S.stepD); return; }

  if (f) {
    if (f === 'place' && (k === 'ArrowDown' || k === 'ArrowUp')) {
      take();
      suggestion.value = Math.max(-1, Math.min(places().length - 1, suggestion.value + (k === 'ArrowDown' ? 1 : -1)));
      return;
    }
    // A greyed suggestion: the arrow makes it yours.
    if ((k === 'ArrowLeft' || k === 'ArrowRight') && !el!.value && !e.shiftKey && !c && store.acceptGuess(f)) { take(); return; }
    if (k === 'Escape') { take(); S.live = null; S.field = null; el!.blur(); store.bump(); return; }
    if (k === 'Enter' && !(f === 'note' && !c)) {
      take();
      if (f === 'fa') { store.save(); store.focus('fb'); return; }
      if (f === 'fb' && S.live?.field !== 'fb') store.typing('fb', el!.value); // left empty: takes the words out
      const one = S.sel.size === 1;
      const chosen = f === 'place' && suggestion.value >= 0 ? places()[suggestion.value]?.[0] : undefined;
      if (chosen !== undefined) usePlace(chosen); else store.save();
      suggestion.value = -1;
      if (S.ask) return;
      if (one && S.making !== null && S.making === S.anchor) store.nextMissing(f);
      else if (one && !S.events.get(S.anchor ?? '')?.draft) store.step(e.shiftKey ? -1 : 1, false, f);
      else if (one) store.nextMissing(f);
      else { S.field = null; el!.blur(); store.bump(); }
    }
    return;
  }
  if (inSearch) {
    if (k === 'Escape') { take(); store.search(''); el!.blur(); } else if (k === 'Enter' || k === 'ArrowDown') { take(); el!.blur(); store.step(1, false); }
    return;
  }
  if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'checkbox') return;
  if (el?.tagName === 'BUTTON' && (k === 'Enter' || k === ' ')) return;

  if (arrow && !c && !e.altKey) { take(); if (arrow[0]) store.step(arrow[0], e.shiftKey); else store.sideways(arrow[1], e.shiftKey); return; }
  if (k === 'Enter' && S.sel.size && !c) {
    take();
    S.tab = 'props';
    const o = store.picked()[0];
    if (o) store.focus(S.sel.size > 1 ? 'title' : tripOf(o) ? 'to' : isAway(o) ? 'ap' : 'title');
    return;
  }
  if (k === 'Escape') { take(); store.pick([]); return; }
  if ((k === 'Delete' || k === 'Backspace') && S.sel.size) { take(); store.remove(); return; }
  if (c && !e.altKey && k.toLowerCase() === 'a') { take(); store.pick(store.shown().map((x) => x.uid)); return; }
  if (c && !e.altKey && k.toLowerCase() === 'c' && S.sel.size && !getSelection()?.toString()) { take(); store.copy(); return; }
  if (c && !e.altKey && k.toLowerCase() === 'v' && S.clip) { take(); store.paste(); return; }
  if (c || e.altKey) return;
  switch (k.toLowerCase()) {
    case 'd': take(); store.tickDone(); break;
    case 't': take(); store.onlyTravel(!S.onlyTravel); break;
    case 'e': take(); store.setEditing(false); break;
    case '/': take(); document.getElementById('cw-search')?.focus(); break;
    case '?': take(); S.tab = S.tab === 'keys' ? 'props' : 'keys'; store.bump(); break;
    case 'n': {
      take();
      if (S.query) store.search('');
      const t = store.today();
      const inView = t >= S.week && t < S.week + 7;
      if (pointer) store.newEvent(pointer.day, pointer.minute);
      else store.newEvent(inView ? t : S.week, Math.min(1425, Math.ceil(minuteOf(Date.now()) / 15) * 15));
      break;
    }
  }
}

const TEXTS: Field[] = ['title', 'place', 'note', 'from', 'to', 'ap', 'fa', 'fb'];

/** The keys while you're only looking. The rest, ? included, are the app's. */
function lookingKey(e: KeyboardEvent, k: string, c: boolean, el: HTMLInputElement | null, inSearch: boolean, arrow: [number, number] | undefined, take: () => void): void {
  if (inSearch) {
    if (k === 'Escape') { take(); store.search(''); el!.blur(); } else if (k === 'Enter' || k === 'ArrowDown') { take(); el!.blur(); store.step(1, false); }
    return;
  }
  if (c || e.altKey || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
  if (arrow && e.shiftKey) { if (arrow[1]) { take(); store.turn(arrow[1] as 1 | -1); } return; }
  if (arrow) { take(); if (arrow[0]) store.step(arrow[0], false); else store.sideways(arrow[1], false); return; }
  switch (k.toLowerCase()) {
    case 'escape': if (S.sel.size) { take(); store.pick([]); } else if (S.mark !== null) { take(); S.mark = null; store.bump(); } break;
    case 'e': take(); store.setEditing(true); break;
    case 'w': take(); store.showView('week'); break;
    case 'm': take(); store.showView('month'); break;
    case 't': take(); store.onlyTravel(!S.onlyTravel); break;
    case '/': take(); document.getElementById('cw-search')?.focus(); break;
  }
}

function Search() {
  store.tick.value;
  const [open, setOpen] = useState(false);
  const last = /(\S*)$/.exec(S.query)?.[1]?.toLowerCase() ?? '';
  const offered = OPERATORS.filter(([o]) => o.startsWith(last) && o !== last);
  const show = open && offered.length > 0 && !last.includes(':');
  return (
    <div class="cw-search">
      <Icon name="search" size={14} strokeWidth={2} />
      <input id="cw-search" autoComplete="off" spellcheck={false} placeholder="Search" aria-label="Search the calendar" value={S.query}
        onFocus={() => { store.save(); S.field = null; setOpen(true); store.bump(); }} onBlur={() => setOpen(false)} onInput={(e) => store.search((e.target as HTMLInputElement).value)} />
      {S.query ? <IconButton icon="x" label="Back to the week" shortcut="Esc" onClick={() => store.search('')} /> : <Keys keys="/" />}
      {show && (
        <div class="cw-operators">
          {offered.map(([o, eg]) => (
            <button type="button" key={o} tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); store.search(S.query.replace(/\S*$/, '') + o); }}><b>{o}</b><small>{eg}</small></button>
          ))}
        </div>
      )}
    </div>
  );
}

export function CalendarEditor() {
  store.tick.value;
  const [settings, setSettings] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const p = path.value;

  useEffect(() => {
    void store.start();
    // The browser's own menu stays away, also when ours opens under the pointer first (Firefox).
    const noMenu = (e: MouseEvent) => {
      const t = e.target;
      if (!editing.value) return;
      if (t instanceof Element && (t.closest('.cw-view, .cw-list, .cw-menu') || (menu.value && t.closest('.cw')))) e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('contextmenu', noMenu, true);
    return () => { store.save(); window.removeEventListener('keydown', onKey, true); document.removeEventListener('contextmenu', noMenu, true); menu.value = null; };
  }, []);
  useEffect(() => {
    const at = Date.parse(decodeURIComponent(p.slice(CALENDAR_PAGE.length + 1)));
    // Such a link is about something to decide.
    if (!isNaN(at)) { store.setEditing(true); void store.goTo(at); } else void store.refresh();
  }, [p]);
  useVisibleInterval(store.refreshIfIdle, 60_000);

  const tab = (id: Tab, label: string) => (
    <button type="button" class={cx('cw-tab', S.tab === id && 'is-on')} aria-pressed={S.tab === id} onClick={() => { store.save(); S.tab = id; store.bump(); }}>{label}</button>
  );
  useEffect(() => { menu.value = null; }, [editing.value]);
  const disconnected = S.loadError instanceof ApiError && S.loadError.code === 'not_connected';
  const edit = editing.value;
  const month = S.view === 'month';
  const today = store.today();
  const [from, to] = store.daysShown();
  return (
    <div class={cx('cw', S.sel.size > 0 && 'has-sel', !edit && 'is-looking')} ref={root}>
      <header class="cw-head" onMouseDown={(e) => { if ((e.target as Element).closest('button')) e.preventDefault(); }}>
        <IconButton icon="chevron-left" label={month ? 'Previous month' : 'Previous week'} shortcut={edit ? undefined : 'Shift ←'} onClick={() => store.turn(-1)} />
        <IconButton icon="chevron-right" label={month ? 'Next month' : 'Next week'} shortcut={edit ? undefined : 'Shift →'} onClick={() => store.turn(1)} />
        <Button size="sm" class={cx((today < from || today >= to) && 'cw-away')} onClick={store.goToday}>Today</Button>
        <h1>{month ? monthName(S.month) : weekTitle(S.week)}</h1>
        <Search />
        <div class="cw-seg cw-views" role="group" aria-label="View">
          <button type="button" class={cx(!month && 'is-on')} aria-pressed={!month} title={edit ? undefined : 'Week (W)'} onClick={() => store.showView('week')}>Week</button>
          <button type="button" class={cx(month && 'is-on')} aria-pressed={month} disabled={edit} title={edit ? 'The editor works by the week. Leave it (E) to see the month.' : 'Month (M)'} onClick={() => store.showView('month')}>Month</button>
        </div>
        <button type="button" class={cx('icon-btn', S.onlyTravel && 'is-on')} title="Show only travel (T)" aria-label="Show only travel" aria-pressed={S.onlyTravel} onClick={() => store.onlyTravel(!S.onlyTravel)}><Icon name="tram" size={16} /></button>
        <button type="button" data-settings class={cx('icon-btn', settings && 'is-on')} title="View settings" aria-label="View settings" aria-expanded={settings} onClick={() => setSettings(!settings)}><Icon name="sliders" size={16} /></button>
        <button type="button" class={cx('cw-mode', edit && 'is-on')} title={edit ? 'Leave the editor (E)' : 'Change events (E)'} aria-label="Editor" aria-pressed={edit} onClick={() => store.setEditing(!edit)}><Icon name="shovel" size={16} /><span>Editor</span></button>
        {settings && <ViewSettings onClose={() => setSettings(false)} />}
      </header>
      <div class="cw-main">
        {S.loadError ? (
          <div class="cw-banner">
            {disconnected ? <InlineError>Your Google account isn’t connected. <AppLink to="/settings">Open Settings</AppLink></InlineError>
              : <InlineError error={S.loadError} onRetry={() => void store.refresh()} />}
          </div>
        ) : S.unreadable.length > 0 && <div class="cw-banner"><InlineError onRetry={() => void store.refresh(true)}>Couldn’t read {S.unreadable.join(', ')}. The rest is shown.</InlineError></div>}
        {S.query ? <List /> : month ? <Month /> : <Week />}
        {!S.loaded && !S.loadError && <div class="cw-loading" role="status"><Spinner />Loading your calendar…</div>}
        {!edit && (S.problem || store.unsaved()) && <Foot />}
      </div>
      <aside class="cw-side" aria-label={edit ? 'Selected events' : 'Overview'} onMouseDown={(e) => { if ((e.target as Element).closest('button')) e.preventDefault(); }}>
        {edit && <div class="cw-tabs">
          {tab('view', 'View')}{tab('props', 'Properties')}{tab('history', 'History')}
          <span class="cw-fill" />
          <button type="button" class={cx('icon-btn', S.tab === 'keys' && 'is-on')} title="Shortcuts (?)" aria-label="Shortcuts" onClick={() => { store.save(); S.tab = S.tab === 'keys' ? 'props' : 'keys'; store.bump(); }}><Icon name="keyboard" size={16} /></button>
        </div>}
        {!edit || S.tab === 'view' ? <Overview /> : S.tab === 'history' ? <History /> : S.tab === 'keys' ? <Shortcuts /> : <Panel />}
        {edit && <Foot />}
        <Question />
      </aside>
      {!edit && <Card />}
      {edit && <Menu />}
      <PointerLabel />
    </div>
  );
}
