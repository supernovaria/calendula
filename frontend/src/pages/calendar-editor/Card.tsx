/** While you're only looking: what the clicked event says, next to it. Nothing in here changes anything. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Button } from '../../components/ui';
import { colourOf } from './colours';
import { clock, dayText, endDay, inStrip, length, nameOf, plural, remText, shownLen } from './model';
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

  if (!e || e.gone) return null;
  const until = endDay(e) - 1;
  const when = e.nd ? 'No date yet'
    : inStrip(e) ? `${dayText(e.day)}${until > e.day ? ` – ${dayText(until)}` : ''}${e.nt && !e.allday ? ', no time yet' : ''}`
      : `${dayText(e.day)}, ${clock(e.start)}–${shownLen(e) && (e.len || e.gl) ? `${clock((e.start + shownLen(e)) % 1440)} · ${length(shownLen(e))}` : '?'}`;
  const reminders = store.remindersOf(e).split('|').filter(Boolean).map(remText);
  const note = store.valueOf(e, 'note').trim();
  const more = [
    e.answer && { yes: 'You said Yes', maybe: 'You said Maybe', no: 'You said No', none: 'Not answered yet' }[e.answer],
    e.series && 'Repeats', e.guests > 0 && plural(e.guests, 'guest'), !e.busy && 'Shown as free', reminders.length > 0 && `Reminder: ${reminders.join(', ')}`,
  ].filter(Boolean);
  return (
    <div class="cw-card" role="dialog" aria-label={nameOf(e)} ref={ref}>
      <h2>{nameOf(e)}</h2>
      {e.draft && <p class="cw-card-draft">Unfinished, not in Google Calendar yet</p>}
      <p>{when}</p>
      {e.place && <p>{e.place}</p>}
      <p class="cw-card-more"><i class="cw-dot" style={{ '--c': colourOf(e) }} />{store.calendarOf(e.cal)?.name ?? e.cal}</p>
      {more.length > 0 && <p class="cw-card-more">{more.join(' · ')}</p>}
      {note && <p class="cw-card-note">{note}</p>}
      <div class="cw-buttons">
        <Button size="sm" icon="shovel" title="Change it in the editor (E)" onClick={() => store.setEditing(true)}>Edit</Button>
        {e.link && <a href={e.link} target="_blank" rel="noopener noreferrer">Google Calendar</a>}
      </div>
    </div>
  );
}
