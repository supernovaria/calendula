/** What the clicked event says: in the side panel, or on a phone as a card next to it. All that can change here is your answer to an invitation. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Button } from '../../components/ui';
import { Icon } from '../../components/icons';
import { colourOf } from './colours';
import { clock, dayText, endDay, inStrip, length, mapLink, msOf, nameOf, plural, remText, routeLink, shownLen, type Ev } from './model';
import { Seg } from './Panel';
import * as store from './store';
import { S } from './store';

const GAP = 8;

export function Card() {
  store.tick.value;
  const ref = useRef<HTMLDivElement>(null);
  const uid = S.sel.size === 1 ? [...S.sel][0]! : null;
  const e = uid ? S.events.get(uid) : undefined;

  // Beside the event, inside the window; it goes along when you scroll, and away with the event.
  useLayoutEffect(() => {
    if (!e) return;
    const place = () => {
      const card = ref.current;
      if (!card) return;
      const at = document.querySelector(`.cw-main [data-uid="${e.uid}"]`)?.getBoundingClientRect();
      const box = document.querySelector('.cw-main')!.getBoundingClientRect();
      card.style.visibility = at && at.bottom > box.top && at.top < box.bottom ? '' : 'hidden';
      if (!at) return;
      const [w, h] = [card.offsetWidth, card.offsetHeight];
      const wide = at.width > box.width / 2; // a row of the search results, or an event over many days
      const right = at.right + GAP + w <= innerWidth - GAP;
      const left = at.left - GAP - w >= GAP;
      const beside = !wide && (right || left);
      const x = wide ? at.left + 40 : right ? at.right + GAP : left ? at.left - GAP - w : at.left;
      const y = beside ? at.top : at.bottom + GAP + h <= innerHeight - GAP ? at.bottom + GAP : at.top - GAP - h;
      card.style.left = `${Math.max(GAP, Math.min(x, innerWidth - w - GAP))}px`;
      card.style.top = `${Math.max(GAP, Math.min(y, innerHeight - h - GAP))}px`;
    };
    place();
    addEventListener('scroll', place, true);
    addEventListener('resize', place);
    return () => { removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  });

  return e && !e.gone ? <div class="cw-card" role="dialog" aria-label={nameOf(e)} ref={ref}><Details e={e} /></div> : null;
}

/** What an event says: title, when and where first, the rest quieter. */
export function Details({ e }: { e: Ev }) {
  store.tick.value;
  const until = endDay(e) - 1;
  const when = e.nd ? 'No date yet'
    : inStrip(e) ? `${dayText(e.day)}${until > e.day ? ` – ${dayText(until)}` : ''}${e.nt && !e.allday ? ', no time yet' : ''}`
      : `${dayText(e.day)}, ${clock(e.start)}–${shownLen(e) && (e.len || e.gl) ? `${clock((e.start + shownLen(e)) % 1440)} · ${length(shownLen(e))}` : '?'}`;
  const reminders = store.remindersOf(e).split('|').filter(Boolean).map(remText);
  const note = store.valueOf(e, 'note').trim();
  const invited = e.answer !== null && !e.readOnly && !e.draft;
  const more = [
    e.answer && !invited && { yes: 'You said Yes', maybe: 'You said Maybe', no: 'You said No', none: 'Not answered yet' }[e.answer],
    e.series && 'Repeats', e.guests > 0 && plural(e.guests, 'guest'), !e.busy && 'Shown as free', reminders.length > 0 && `Reminder: ${reminders.join(', ')}`,
  ].filter(Boolean);
  return (
    <>
      <h2>{nameOf(e)}</h2>
      {e.draft && <p class="cw-card-draft">Unfinished, not in Google Calendar yet</p>}
      <p>{when}</p>
      {e.place && <p>{e.place}</p>}
      <p class="cw-card-more"><i class="cw-dot" style={{ '--c': colourOf(e) }} />{store.calendarOf(e.cal)?.name ?? e.cal}</p>
      {more.length > 0 && <p class="cw-card-more">{more.join(' · ')}</p>}
      {invited && (
        <Seg label="Your answer" options={[['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]} value={e.answer === 'none' ? null : e.answer} onPick={store.setAnswer} />
      )}
      {note && <p class="cw-card-note">{note}</p>}
      <div class="cw-buttons">
        <Button size="sm" icon="shovel" title="Change it in the editor (E)" onClick={() => store.setEditing(true)}>Edit</Button>
        <Maps e={e} />
        <span class="cw-fill" />
        {e.link && <a href={e.link} target="_blank" rel="noopener noreferrer">Google Calendar</a>}
      </div>
    </>
  );
}

/** The place on the map, and the way there from home in time for it. */
function Maps({ e }: { e: Ev }) {
  const place = e.place.replace(/\s*\n\s*/g, ', ').trim();
  // Online: a link, with or without https, or the name of a meeting service.
  if (!place || /:\/\/|^[\w.-]+\.[a-z]{2,}(\/|$)|^(online|zoom|google meet|microsoft teams)\b/i.test(place)) return null;
  const by = store.beThereAt(e);
  const ahead = by && msOf(by.day, by.minute) > Date.now() ? by : null;
  const home = S.travel?.home_address ?? '';
  const way = `Directions${home ? ' from home' : ''}${ahead ? `, there by ${clock(ahead.minute)}` : ''}`;
  return (
    <>
      <a class="icon-btn" href={mapLink(place)} target="_blank" rel="noopener noreferrer" title="Find it on Google Maps" aria-label="Find it on Google Maps"><Icon name="map-pin" size={16} /></a>
      <a class="icon-btn" href={routeLink(home, place, S.travel?.travel_mode ?? 'transit', ahead)} target="_blank" rel="noopener noreferrer" title={way} aria-label={way}><Icon name="route" size={16} /></a>
    </>
  );
}
