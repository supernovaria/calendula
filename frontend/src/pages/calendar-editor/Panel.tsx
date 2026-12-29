/** The panel beside the week: what the picked events have in common, each part ready to change. */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { api } from '../../api/client';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { Button, IconButton, Keys } from '../../components/ui';
import { cx } from '../../lib/cx';
import { errorText } from '../../wording';
import { calendarColour, colourName, EVENT_COLOURS, inkOn } from './colours';
import {
  dayFromIso, dayText, editable, endDay, isAway, isoDay, KINDS, length, missing, plural, readMinutes, readReminder, remMinutes, remText, tripOf, TRIP_NAME, type Ev, type Kind, type Label,
} from './model';
import * as store from './store';
import { S, type Field } from './store';

// ---- Pieces -----------------------------------------------------------------------------

function Row({ label, field, need, children }: { label: string; field?: Field; need?: boolean; children: ComponentChildren }) {
  const cls = cx('cw-label', need && 'is-missing');
  return (
    <div class="cw-row">
      {field ? <label class={cls} for={`cwf-${field}`}><span>{label}</span></label> : <span class={cls}><span>{label}</span></span>}
      <div class="cw-cell">{children}</div>
    </div>
  );
}

export function Seg<V extends string>({ options, value, onPick, label, disabled }: {
  options: Array<[V, string, string?]>; value: V | null; onPick: (v: V) => void; label: string; disabled?: boolean;
}) {
  return (
    <div class="cw-seg" role="group" aria-label={label}>
      {options.map(([v, text, off]) => (
        <button type="button" key={v} class={cx(v === value && 'is-on')} aria-pressed={v === value} disabled={disabled || !!off} title={off} onClick={() => onPick(v)}>{text}</button>
      ))}
    </div>
  );
}

/** One of the fields that act on the picked events; Enter, Esc and ← are handled by the page. */
function Input({ f, placeholder = '', label, disabled, area }: { f: Field; placeholder?: string; label?: string; disabled?: boolean; area?: boolean }) {
  store.tick.value;
  const clicked = useRef(false);
  const es = store.picked();
  const s = store.summary((e) => store.valueOf(e, f), es);
  const guess = es.length === 1 ? store.guessOf(es[0]!, f) : '';
  const typed = S.live?.field === f ? S.live.raw : f === 'fa' ? S.find : f === 'fb' ? S.replace : undefined;
  const mixed = s.different > 1 ? `${s.different} ${{ start: 'times', end: 'times', len: 'lengths', title: 'titles', place: 'locations', note: 'notes' }[f as 'title'] ?? 'values'}`
    : s.different === 1 && s.empty ? `${[...s.counts.keys()][0]}, ${s.empty} without` : '';
  const props = {
    id: `cwf-${f}`, 'data-f': f, 'aria-label': label, autoComplete: 'off', disabled, class: cx('text-input cw-input', guess && 'has-guess', S.live?.field === f && S.live.bad && !!typed && 'is-unread'),
    value: typed ?? s.one ?? '', placeholder: guess || mixed || (disabled ? 'None' : placeholder), title: guess ? 'Suggested. ← fills it in.' : mixed || undefined,
    onInput: (e: Event) => { suggestion.value = -1; store.typing(f, (e.target as HTMLInputElement).value); },
    // A click on a time or date takes all of it, so typing replaces it.
    onMouseDown: (e: Event) => { clicked.current = document.activeElement !== e.target && !['title', 'place', 'note'].includes(f); },
    onMouseUp: (e: Event) => { if (clicked.current) { clicked.current = false; (e.target as HTMLInputElement).select(); } },
    onFocus: () => { if (S.field !== f) { S.field = f; suggestion.value = -1; store.bump(); } },
    onBlur: () => {
      // Focus going to another field saves there (typing); going anywhere else saves now.
      setTimeout(() => {
        const a = document.activeElement as HTMLElement | null;
        if (a?.dataset?.f) { if (S.live && !S.live.drag && S.live.field !== a.dataset.f && !(/^f[ab]$/.test(a.dataset.f) && /^f[ab]$/.test(S.live.field ?? ''))) store.save(); return; }
        if (!document.hasFocus()) return;
        if (S.field === f) S.field = null;
        store.save();
        store.bump();
      }, 0);
    },
  };
  return area ? <textarea {...props} rows={3} /> : <input type="text" spellcheck={f === 'title'} {...props} />;
}

/** A date as text ("fri", "+2", "8 jan"), with the small calendar behind its icon for dates further off. */
function DateInput({ f, label, disabled, e, quiet }: { f: 'day' | 'eday' | 'dend'; label: string; disabled: boolean; e: Ev; quiet?: boolean }) {
  store.tick.value;
  const native = useRef<HTMLInputElement>(null);
  const now = f === 'day' ? e.day : f === 'dend' ? e.day + e.days - 1 : e.day + Math.floor((e.start + e.len) / 1440);
  return (
    <div class={cx('cw-date', quiet && 'is-quiet')}>
      <Input f={f} label={label} disabled={disabled} placeholder="Date" />
      {!disabled && (
        <>
          <button type="button" class="cw-date-open" aria-label={`Open a small calendar for the ${label.toLowerCase()}`} title="Small calendar" onClick={() => native.current?.showPicker?.()}>
            <Icon name="calendar" size={14} />
          </button>
          <input ref={native} type="date" class="cw-date-native" tabIndex={-1} aria-hidden="true" value={isoDay(now)}
            onChange={(x) => { const v = (x.target as HTMLInputElement).value; if (v) { store.typing(f, dayText(dayFromIso(v))); store.save(); if (e.draft) store.nextMissing(); } }} />
        </>
      )}
    </div>
  );
}

/** − value +, and the value itself takes typing. */
function Stepper({ value, onStep, onType, label, less, more, disabled }: {
  value: string; onStep: (n: 1 | -1) => void; onType: (s: string) => void; label: string; less: string; more: string; disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const done = () => { if (draft !== null) { onType(draft); setDraft(null); } };
  return (
    <div class="cw-step">
      <button type="button" aria-label={less} title={less} disabled={disabled} onClick={() => onStep(-1)}><Icon name="minus" size={13} /></button>
      <input value={draft ?? value} aria-label={label} title="Click to change" autoComplete="off" disabled={disabled}
        onFocus={(e) => (e.target as HTMLInputElement).select()} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} onBlur={done}
        onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null); if (e.key === 'Escape' || e.key === 'Enter') { e.stopPropagation(); setTimeout(() => (e.target as HTMLInputElement).blur(), 0); } }} />
      <button type="button" aria-label={more} title={more} disabled={disabled} onClick={() => onStep(1)}><Icon name="plus" size={13} /></button>
    </div>
  );
}

// ---- Places used before -------------------------------------------------------------------

export const suggestion = signal(-1);
export function places(): Array<[string, string]> {
  const typed = S.live?.field === 'place' ? (S.live.raw ?? '').trim().toLowerCase() : '';
  const es = store.picked();
  const now = store.summary((e) => e.place, es).counts;
  const used = new Map<string, number>();
  for (const e of store.all()) if (e.place && !now.has(e.place)) used.set(e.place, (used.get(e.place) ?? 0) + 1);
  return [
    ...[...now].map(([p, n]): [string, string] => [p, es.length > 1 ? `${n} of ${es.length}` : 'now']),
    ...[...used].sort((a, b) => b[1] - a[1]).map(([p]): [string, string] => [p, '']),
  ].filter(([p]) => !typed || (p.toLowerCase().includes(typed) && p.toLowerCase() !== typed)).slice(0, 8);
}
export const usePlace = (p: string) => { S.live = null; store.setAll('place', p, p ? `Location: ${p}` : 'Location cleared'); };

function Places() {
  store.tick.value;
  const l = places();
  if (S.field !== 'place' || !l.length) return null;
  return (
    <div class="cw-places" role="listbox" aria-label="Places used before">
      {l.map(([p, n], i) => (
        <button type="button" role="option" aria-selected={i === suggestion.value} tabIndex={-1} key={p} class={cx(i === suggestion.value && 'is-on')} onClick={() => usePlace(p)}>
          <span>{p}</span><small>{n}</small>
        </button>
      ))}
    </div>
  );
}

// ---- The panel ------------------------------------------------------------------------------

export function Panel() {
  store.tick.value;
  const box = useRef<HTMLDivElement>(null);
  // Focus asked for by the store, once its field is on screen.
  useLayoutEffect(() => {
    const f = store.wantFocus.peek();
    if (!f || S.ask) return;
    store.wantFocus.value = null;
    const el = document.getElementById(`cwf-${f}`) as HTMLInputElement | null;
    if (el && !el.disabled) { el.focus({ preventScroll: true }); el.select?.(); } else S.field = null;
  });
  const es = store.picked();
  return (
    <div class="cw-panel" ref={box}>
      {es.length ? <Properties es={es} /> : S.onlyTravel ? <TravelList /> : <Hints />}
    </div>
  );
}

function Hints() {
  const swap = S.prefs.swap_drag === true;
  return (
    <div class="cw-hints">
      <p>Click an event to change it. {swap ? 'Right-drag' : 'Drag over empty space'} to select several.</p>
      <dl>
        <dt><Keys keys="Ctrl" /> click</dt><dd>add or remove one</dd>
        <dt><Keys keys="Shift" /> click</dt><dd>everything in between</dd>
        <dt>Click a title or place</dt><dd>type straight away</dd>
        <dt>{swap ? 'Drag over empty space' : 'Right-drag'}</dt><dd>create an event</dd>
        <dt>Right-click</dt><dd>more, such as a trip or time away</dd>
        <dt><Keys keys="/" /></dt><dd>search</dd>
      </dl>
    </div>
  );
}

function Properties({ es }: { es: Ev[] }) {
  store.tick.value;
  const one = es.length === 1;
  const e = es[0]!;
  const mine = es.filter(editable);
  const locked = es.length - mine.length;
  const off = mine.length === 0;
  const trip = one ? tripOf(e) : null;
  const away = one && isAway(e);
  const need = new Set<Label>(one ? missing(e).map((m) => m.label) : []);
  const fresh = one && (S.making === e.uid || e.draft);
  const tip = one ? store.tip(e) : null;
  const guests = es.filter((x) => x.answer !== null && !x.readOnly);
  const series = es.filter((x) => x.series);
  const heading = !one ? `${es.length} events` : fresh ? `New ${KINDS[e.kind ?? 'event'].toLowerCase()}` : trip ? 'Trip' : away ? 'Time away' : e.answer !== null ? 'Invitation' : e.series ? 'Repeating event' : 'Event';
  const readOnly = es.filter((x) => x.readOnly).length;

  return (
    <>
      <div class="cw-top">
        <h2>{heading}</h2>
        {tip && !S.showTip && <button type="button" class="cw-q" title={tip.title} aria-label={tip.title} onClick={() => { S.showTip = true; store.bump(); }}>?</button>}
        <span class="cw-fill" />
        {!off && !e.draft && <IconButton icon="check" label="Tick: puts ✓ before the title" shortcut="D" onClick={store.tickDone} />}
        {!(one && e.draft) && <IconButton icon="copy" label="Duplicate" onClick={() => store.addCopies(store.picked(), 0, 'Duplicated')} />}
        {!off && <IconButton icon="trash" label="Delete" shortcut="Del" onClick={store.remove} />}
      </div>

      {fresh && (
        <>
          <p class={cx('cw-status', e.draft && 'is-missing')}>
            <span>{e.draft ? 'Not in Google Calendar yet' : e.sent ? 'Sent. It arrives as an invitation in a moment.' : store.unsaved() ? 'Saving…' : 'In Google Calendar'}</span>
          </p>
          <Row label="Kind">
            <Seg label="Kind" value={e.kind} onPick={(k: Kind) => store.setKind(k)} disabled={e.sent}
              options={(Object.keys(KINDS) as Kind[]).map((k) => [k, KINDS[k], k === 'invite' && !S.sender ? 'Needs the sender account: connect it in Settings' : undefined])} />
          </Row>
          {e.kind === 'invite' && e.draft && <p class="cw-note">Goes into your sender account and reaches you as an invitation, so it only reminds you if you say Yes.</p>}
        </>
      )}

      {tip && S.showTip && (
        <div class="cw-tip">
          <strong>{tip.title}</strong>
          {tip.text && <p>{tip.text}</p>}
          <div class="cw-buttons">
            {tip.offers.map((o) => <Button key={o.label} size="sm" onClick={() => store.takeOffer(o)}>{o.label}</Button>)}
            <Button size="sm" variant="ghost" onClick={store.quietTip}>Not needed</Button>
          </div>
        </div>
      )}

      {guests.length > 0 && (
        <Row label={one ? 'Answer' : 'Answers'}>
          <Seg label="Answer" options={[['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]} onPick={store.setAnswer}
            value={(['yes', 'maybe', 'no'] as const).find((a) => guests.every((x) => x.answer === a)) ?? null} />
          {!one && <p class="cw-mix">For the {plural(guests.length, 'invitation')}</p>}
        </Row>
      )}
      {locked > 0 && !e.sent && (
        <p class="cw-note">
          {readOnly === es.length ? `${one ? 'This event is' : 'These events are'} read-only, so nothing can change here.`
            : `${one ? 'Someone else invited you' : `${locked} of ${es.length} aren’t yours`}, so only your answer, colour, reminders and busy or free can change${one ? '' : ' there'}.`}
        </p>
      )}
      {series.length > 0 && readOnly < es.length && (
        <Row label="Applies to">
          <Seg label="Applies to" value={S.scope} options={[['one', one ? 'This one' : 'Selected'], ['series', 'Whole series']]}
            onPick={(v) => { store.save(); S.scope = v; S.selNo++; store.bump(); }} />
        </Row>
      )}

      {trip ? <TripRows e={e} by={trip.by} need={need} off={off} />
        : away ? (
          <>
            <Row label="Place" field="ap" need={need.has('ap')}><Input f="ap" placeholder="e.g. city or village" disabled={off} /></Row>
            <Row label="Address" field="place"><Input f="place" placeholder="Street and number" disabled={off} /></Row>
          </>
        ) : (
          <>
            {!one && !off && (
              <Row label="Title">
                <Seg label="How to change titles" value={S.titleMode} options={[['set', 'Replace'], ['pre', 'Add before'], ['find', 'Find']]}
                  onPick={(v) => { store.save(); S.titleMode = v; store.focus(v === 'find' ? 'fa' : 'title'); }} />
              </Row>
            )}
            <Row label={one || off ? 'Title' : ''} field={S.titleMode === 'find' && !one ? 'fa' : 'title'} need={need.has('title')}>
              {S.titleMode === 'find' && !one ? <><Input f="fa" placeholder="Find" label="Find" /><Input f="fb" placeholder="Replace with" label="Replace with" /></>
                : <Input f="title" disabled={off} placeholder={S.titleMode === 'pre' && !one ? 'Text to add before each title' : 'e.g. Picnic'} />}
            </Row>
            <PlaceRow es={es} off={off} />
          </>
        )}

      <hr />
      {one ? <When e={e} off={off} need={need} plain={!trip && !away} /> : !es.every((x) => x.allday) && (
        <Row label="Time" field="start">
          <div class="cw-three">
            <div><Input f="start" label="Start" disabled={off} /><small>Start</small></div>
            <div><Input f="end" label="End" disabled={off} /><small>End</small></div>
            <div><Input f="len" label="Length" disabled={off} /><small>Length</small></div>
          </div>
        </Row>
      )}
      {!off && (
        <Row label="Move">
          <div class="cw-two-even">
            <Stepper label="Minutes per step" value={length(S.stepM)} less="Earlier (Ctrl ↑)" more="Later (Ctrl ↓)" onStep={(n) => store.shift(n * S.stepM, 0)}
              onType={(s) => { const n = readMinutes(s); if (n > 0) S.stepM = n; store.bump(); }} />
            <Stepper label="Days per step" value={plural(S.stepD, 'day')} less="Days earlier (Ctrl ←)" more="Days later (Ctrl →)" onStep={(n) => store.shift(0, n * S.stepD)}
              onType={(s) => { const n = parseInt(s, 10); if (n > 0) S.stepD = n; store.bump(); }} />
          </div>
        </Row>
      )}

      <hr />
      <CalendarRow es={es} off={off} />
      {readOnly < es.length && !e.sent && <><ColourRow es={es} /><ReminderRow es={es} /></>}
      {readOnly < es.length && !e.sent && (
        <Row label="Shown as">
          <Seg label="Shown as" options={[['busy', 'Busy'], ['free', 'Free']]} value={es.every((x) => x.busy) ? 'busy' : es.every((x) => !x.busy) ? 'free' : null}
            onPick={(v) => store.setAll('busy', v === 'busy', `Shown as ${v}`)} />
          {es.some((x) => x.busy) && es.some((x) => !x.busy) && <p class="cw-mix">{es.filter((x) => x.busy).length} busy, {es.filter((x) => !x.busy).length} free</p>}
        </Row>
      )}
      {mine.some((x) => x.guests > 0) && (
        <Row label="Guests"><label class="cw-check"><input type="checkbox" checked={S.mail} onChange={() => { store.save(); S.mail = !S.mail; store.bump(); }} />Email them about changes</label></Row>
      )}
      <Row label="Note" field="note">
        <Input f="note" area disabled={off} placeholder="None" />
        {one && !off && /<[a-z]/i.test(e.note) && <p class="cw-mix">Formatted in Google Calendar. Changing it here keeps only the text.</p>}
      </Row>
    </>
  );
}

function PlaceRow({ es, off }: { es: Ev[]; off: boolean }) {
  store.tick.value;
  const s = store.summary((e) => e.place, es);
  return (
    <Row label="Location" field="place">
      <div class="cw-place">
        <Input f="place" placeholder="None" disabled={off} />
        {s.different > 0 && !off && <button type="button" class="cw-clear" title="Clear the location" aria-label="Clear the location" onClick={() => usePlace('')}><Icon name="x" size={14} /></button>}
        <Places />
      </div>
      {s.different > 1 && <p class="cw-mix">{plural(s.different, 'location')} across {plural(es.length - s.empty, 'event')}{s.empty ? `, ${s.empty} with none` : ''}</p>}
    </Row>
  );
}

function When({ e, off, need, plain }: { e: Ev; off: boolean; need: Set<Label>; plain: boolean }) {
  store.tick.value;
  // The usual case, ending the day it starts, stays in the background.
  const same = !need.has('ends') && endDay(e) - 1 <= e.day;
  return (
    <>
      <Row label="Starts" field="day" need={need.has('starts')}>
        {e.allday ? <DateInput f="day" label="Start date" disabled={off} e={e} />
          : <div class="cw-two"><DateInput f="day" label="Start date" disabled={off} e={e} /><Input f="start" label="Start time" placeholder="Time" disabled={off} /></div>}
      </Row>
      <Row label="Ends" field={e.allday ? 'dend' : 'end'} need={need.has('ends')}>
        {e.allday ? <DateInput f="dend" label="End date" disabled={off} e={e} quiet={same} />
          : <div class="cw-two"><DateInput f="eday" label="End date" disabled={off} e={e} quiet={same} /><Input f="end" label="End time" placeholder="Time" disabled={off} /></div>}
      </Row>
      <Row label="Length" field={e.allday ? undefined : 'len'} need={need.has('length')}>
        <div class={cx(plain && !off && 'cw-length')}>
          {e.allday ? <span class="cw-text">{plural(e.days, 'day')}</span> : <Input f="len" placeholder={plain ? 'e.g. 2h30' : 'e.g. 2, 2h30 or 45m'} disabled={off} />}
          {plain && !off && <label class="cw-check"><input type="checkbox" checked={e.allday} onChange={() => store.setAllDay(!e.allday)} />All day</label>}
        </div>
      </Row>
    </>
  );
}

function TripRows({ e, by, need, off }: { e: Ev; by: T.TripCategory | ''; need: Set<Label>; off: boolean }) {
  store.tick.value;
  const n = store.bufferOf(e);
  const usual = by ? S.travel?.trip_buffers[by] ?? 0 : 0;
  return (
    <>
      <Row label="By" need={need.has('by')}>
        <Seg label="How you travel" value={by === 'other' || by === '' ? null : by} options={(Object.keys(TRIP_NAME) as Array<keyof typeof TRIP_NAME>).map((k) => [k, TRIP_NAME[k]])} onPick={store.setTripBy} disabled={off} />
      </Row>
      <Row label="From" field="from" need={need.has('from')}><Input f="from" placeholder="e.g. station or city" disabled={off} /></Row>
      <Row label="To" field="to" need={need.has('to')}><Input f="to" placeholder="e.g. station or city" disabled={off} /></Row>
      {e.key && e.mode !== 'skip' && (
        <Row label="Be early">
          <Stepper label="Minutes to be early" value={n ? length(n) : 'No buffer'} less="Less" more="More" onStep={(d) => store.setBuffer(Math.max(0, Math.min(600, n + d * 5)))}
            onType={(s) => { const m = /^no/i.test(s) ? 0 : readMinutes(s); if (m >= 0 && m <= 600) store.setBuffer(m); }} />
          <p class="cw-mix">
            {e.buffer === null ? `Default for ${by && by !== 'other' ? TRIP_NAME[by].toLowerCase() : 'other trips'}`
              : <button type="button" onClick={() => store.setBuffer(null)}>Back to the default, {length(usual)}</button>}
          </p>
        </Row>
      )}
    </>
  );
}

function CalendarRow({ es, off }: { es: Ev[]; off: boolean }) {
  store.tick.value;
  const counts = store.summary((e) => e.cal, es).counts;
  const mine = store.myCalendars();
  const now = counts.size === 1 ? [...counts.keys()][0]! : null;
  if (off) return <Row label="Calendar"><p class="cw-text">{[...counts.keys()].map((c) => <span key={c}><i class="cw-dot" style={{ '--c': calendarColour(c) }} />{store.calendarOf(c)?.name ?? c}</span>)}</p></Row>;
  if (es.length === 1 && es[0]!.kind === 'invite' && (es[0]!.draft || es[0]!.sent)) return null; // it lands where invitations land
  const set = (id: string) => store.setAll('cal', id, `Calendar: ${store.calendarOf(id)?.name ?? id}`);
  return (
    <Row label="Calendar">
      {mine.length > 6 ? (
        <span class="select cw-select">
          <select value={now ?? ''} aria-label="Calendar" onChange={(x) => set((x.target as HTMLSelectElement).value)}>
            {!now && <option value="" disabled>{counts.size} calendars</option>}
            {mine.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <Icon name="chevron-down" size={14} class="select-arrow" />
        </span>
      ) : (
        <div class="cw-chips">
          {mine.map((c) => (
            <button type="button" key={c.id} class={cx(now === c.id && 'is-on')} aria-pressed={now === c.id} onClick={() => set(c.id)}>
              <i class="cw-dot" style={{ '--c': c.color ?? '#5f6b7a' }} />{c.name}{counts.size > 1 && counts.has(c.id) ? ` ${counts.get(c.id)}` : ''}
            </button>
          ))}
        </div>
      )}
    </Row>
  );
}

function ColourRow({ es }: { es: Ev[] }) {
  store.tick.value;
  const s = store.summary((e) => e.color, es);
  const set = (c: string) => store.setAll('color', c, `Colour: ${c ? colourName(c) : 'calendar colour'}`);
  const swatch = (id: string, name: string, c: string) => (
    <button type="button" key={id} title={name} aria-label={name} aria-pressed={id ? s.one === id : s.different === 0} style={{ '--c': c, '--on-c': inkOn(c) }}
      class={cx((id ? s.one === id : s.different === 0) ? 'is-on' : (id ? s.counts.has(id) : s.empty > 0) && 'is-some', !id && 'is-own')} onClick={() => set(id)} />
  );
  return (
    <Row label="Colour">
      <div class="cw-colours">{swatch('', 'Calendar colour', calendarColour(es[0]!.cal))}{EVENT_COLOURS.map(([id, name, c]) => swatch(id, name, c))}</div>
    </Row>
  );
}

function ReminderRow({ es }: { es: Ev[] }) {
  store.tick.value;
  const [adding, setAdding] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (adding) input.current?.focus(); }, [adding]);
  const counts = new Map<string, number>();
  for (const e of es) for (const r of store.remindersOf(e).split('|')) if (r) counts.set(r, (counts.get(r) ?? 0) + 1);
  const list = [...new Set(['popup:10', 'popup:30', 'popup:60', 'popup:1440', ...counts.keys()])].sort((a, b) => remMinutes(a) - remMinutes(b));
  const done = (keep: boolean) => {
    const n = keep ? readReminder(input.current?.value ?? '') : NaN;
    setAdding(false);
    if (!isNaN(n)) store.addReminder(n);
  };
  return (
    <Row label="Reminders">
      <div class="cw-chips">
        {list.map((r) => {
          const n = counts.get(r) ?? 0;
          return <button type="button" key={r} class={cx(n === es.length && 'is-on')} aria-pressed={n === es.length} onClick={() => store.setReminder(r)}>{remText(r)}{n > 0 && n < es.length ? ` · ${n} of ${es.length}` : ''}</button>;
        })}
        {adding ? (
          <input ref={input} class="text-input" placeholder="45 min, 2 h, 3 d" aria-label="Another reminder" onBlur={() => { if (adding) done(true); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(e.key === 'Enter'); } }} />
        ) : <button type="button" class="cw-plus" title="Another reminder" aria-label="Another reminder" onClick={() => { store.save(); setAdding(true); }}><Icon name="plus" size={13} /></button>}
      </div>
    </Row>
  );
}

// ---- Only travel ------------------------------------------------------------------------------

let saveBuffers: ReturnType<typeof setTimeout> | null = null;
function setDefault(k: T.TripCategory, n: number): void {
  const t = S.travel!;
  S.travel = { ...t, trip_buffers: { ...t.trip_buffers, [k]: Math.max(0, Math.min(600, n)) } };
  store.bump();
  if (saveBuffers) clearTimeout(saveBuffers);
  saveBuffers = setTimeout(() => {
    api.patchTravel({ trip_buffers: S.travel!.trip_buffers }).then(() => store.refreshIn(8000), (e: unknown) => { S.travel = t; S.problem = `Couldn’t save that: ${errorText(e)}`; store.bump(); });
  }, 600);
}

function TravelList() {
  store.tick.value;
  const a = store.around();
  const l = [...a.trips, ...a.aways].filter((e) => e.day + (e.allday ? e.days : 1) > store.today()).sort((x, y) => x.day - y.day || x.start - y.start);
  return (
    <>
      <div class="cw-top"><h2>Travel</h2></div>
      <p class="cw-dim">Right-click the calendar to add a trip or time away.</p>
      {l.map((e) => {
        const tip = store.tip(e);
        return (
          <button type="button" class="cw-item" key={e.uid} onClick={() => { store.showWeek(e.day); S.anchor = e.uid; store.pick([e.uid]); void store.refresh(); }}>
            <b>{e.title}</b><small>{dayText(e.day)}{e.allday && e.days > 1 ? ` – ${dayText(e.day + e.days - 1)}` : ''}{tip ? ` · ${tip.title}` : ''}</small>
          </button>
        );
      })}
      {S.travel && (
        <>
          <hr />
          <div class="cw-top"><h2>Be early by default</h2></div>
          {(Object.keys(TRIP_NAME) as Array<keyof typeof TRIP_NAME>).map((k) => (
            <Row label={TRIP_NAME[k]} key={k}>
              <Stepper label={`Minutes to be early, ${TRIP_NAME[k]}`} value={length(S.travel!.trip_buffers[k])} less="Less" more="More" onStep={(n) => setDefault(k, S.travel!.trip_buffers[k] + n * 5)}
                onType={(s) => { const n = readMinutes(s); if (n >= 0) setDefault(k, n); }} />
            </Row>
          ))}
        </>
      )}
    </>
  );
}
