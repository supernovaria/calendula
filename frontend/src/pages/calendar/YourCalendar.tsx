/**
 * /before-and-after: the demo's first page. Calendula's own pages are the control room;
 * what it's for shows up in Google Calendar. So this page shows a few evenings of Google Calendar
 * as Calendula left them, numbered, each number pointing to the page that controls it, with a
 * switch to the same evenings without Calendula. Demo only (app/App.tsx); a picture, no API.
 * Words: the "Calendula: page texts" doc.
 */
import { useEffect, useState } from 'preact/hooks';
import { Mark } from '../../components/Mark';
import { Answer, Gcal, type GcalEvent } from '../../components/Gcal';
import { AppLink, PageHeader } from '../../components/Page';
import { Segmented } from '../../components/ui';
import './calendar.css';

export const COMPARE_PATH = '/before-and-after';
export const COMPARE_TITLE = 'Before and after';

const DAY_MS = 86_400_000;
/** Tomorrow and the two days after, as Google heads its columns ("Tue 14"). */
function days(now = Date.now()): string[] {
  const f = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric' });
  return [1, 2, 3].map((i) => f.format(new Date(now + i * DAY_MS)));
}

const WITH: GcalEvent[] = [
  { day: 0, start: 18.47, end: 19, title: '🚋 Leave for Product design meetup', sub: '28 min · U8, M10', kind: 'travel', tag: '1' },
  { day: 0, start: 19, end: 21, title: 'Product design meetup', sub: 'Luma · Kreuzberg', kind: 'yes', tag: '2' },
  { day: 0, start: 21, end: 21.4, title: '🚋 Return home from Product design meetup', sub: '24 min', kind: 'travel' },
  { day: 1, start: 20, end: 22, title: 'Quiz night', sub: 'Kiez Kino · Yes / No?', kind: 'invite', tag: '2' },
  { day: 2, start: 19.4, end: 19.75, title: '🚋 Maybe · Leave for Board game social', sub: '21 min', kind: 'travel-maybe' },
  { day: 2, start: 19.75, end: 22.5, title: 'Board game social', sub: 'Luma · you said Maybe', kind: 'maybe' },
];

/** Every feed subscribed straight into Google Calendar: everything, overlapping, no travel. */
const WITHOUT: GcalEvent[] = [
  { day: 0, start: 18, end: 19.5, title: 'Climate tech after-work', kind: 'feed' },
  { day: 0, start: 18.5, end: 19, title: 'Call with Sam', sub: 'booked by Sam', kind: 'yes', inset: 0.15 },
  { day: 0, start: 19, end: 21, title: 'Product design meetup', kind: 'feed', inset: 0.3 },
  { day: 0, start: 20, end: 23, title: 'Techno Tuesday', kind: 'feed', inset: 0.6 },
  { day: 1, start: 18.5, end: 20, title: 'Founders dinner', kind: 'feed' },
  { day: 1, start: 19, end: 21, title: 'Intro to Rust webinar', kind: 'feed', inset: 0.3 },
  { day: 1, start: 20, end: 22, title: 'Quiz night', kind: 'feed', inset: 0.6 },
  { day: 2, start: 18, end: 20, title: 'Open studio night', kind: 'feed' },
  { day: 2, start: 19.75, end: 22.5, title: 'Board game social', kind: 'feed', inset: 0.4 },
];

type View = 'with' | 'without';

/** The page opens on the messy calendar and sweeps to the tidy one after this long. */
const FIRST_SWEEP_AFTER_MS = 1900;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function YourCalendar() {
  const [view, setView] = useState<View>('without');
  // The sweep runs forward to "with" and back to "without"; the page opens on "without" with no sweep.
  const [moved, setMoved] = useState(false);
  const show = (v: View) => { setView(v); setMoved(true); };
  useEffect(() => {
    const t = setTimeout(() => show('with'), reducedMotion() ? 0 : FIRST_SWEEP_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  const d = days();
  const labelWith = 'Three evenings in Google Calendar with Calendula: an accepted meetup with travel blocks before and after, an invitation waiting for an answer, and a Maybe event';
  const labelWithout = 'The same evenings without Calendula: every event from every feed, overlapping, no travel time, and a call booked while you would be on your way';
  return (
    <>
      <PageHeader title={COMPARE_TITLE}
        phone={<Segmented label="Show" value={view} onChange={show} options={[{ id: 'without', label: 'Without' }, { id: 'with', label: 'With' }]} />}>
        <Segmented label="Show" value={view} onChange={show}
          options={[{ id: 'without', label: 'Without Calendula' }, { id: 'with', label: 'With Calendula' }]} />
      </PageHeader>
      <div class="yc-layout">
        <div class={view === 'with' ? 'yc-stage is-with' : moved ? 'yc-stage is-back' : 'yc-stage'} key={view} role="img" aria-label={view === 'with' ? labelWith : labelWithout}>
          <Gcal class="yc-gcal" days={d} from={18} to={23} events={WITHOUT} label="" />
          <div class="yc-reveal" aria-hidden="true">
            <Gcal class="yc-gcal" days={d} from={18} to={23} events={WITH} label="" />
          </div>
          <span class="yc-bar" aria-hidden="true" />
          {/* Calendulas sprout around the calendar as the bar passes: one larger, two small. */}
          <span class="yc-sprout s1" aria-hidden="true"><Mark size={22} view="front" /></span>
          <span class="yc-sprout s2" aria-hidden="true"><Mark size={20} view="front" /></span>
          <span class="yc-sprout s3" aria-hidden="true"><Mark size={44} view="front" /></span>
        </div>
        <div class="yc-legend">
          <p class="yc-intro">
            {view === 'with'
              ? 'This is what lands in your Google Calendar. Calendula itself is the control room: the other pages.'
              : 'Every feed subscribed: everything shows, nothing reminds you, no travel. And someone books a call at 18:30, when you’d need to be on the tram, so you have to reschedule.'}
          </p>
          {view === 'with' && (
            <ol class="yc-points">
              <li>
                <span class="yc-num" aria-hidden="true">1</span>
                <div>
                  <h2>Know when to leave</h2>
                  <p>
                    “Leave for …” at 18:32: 28 minutes by U8 and M10, from live public transport. Return home after. You
                    show as busy on the way, so nobody books you then.
                  </p>
                  <AppLink to="/travel" class="yc-link">See Travel ›</AppLink>
                </div>
              </li>
              <li>
                <span class="yc-num" aria-hidden="true">2</span>
                <div>
                  <h2>Events come to you</h2>
                  <p>
                    Product design meetup came from Luma as an invitation. You said <Answer>Yes</Answer>, so it’s in your
                    calendar and reminds you. Quiz night is still waiting for your answer.
                  </p>
                  <AppLink to="/sources" class="yc-link">See Sources ›</AppLink>
                </div>
              </li>
            </ol>
          )}
          {view === 'with' && (
            <p class="yc-more">
              Calendula also shows your whole calendar by the week or month, and changes one event or fifty at once.{' '}
              <AppLink to="/calendar" class="yc-link">See Calendar ›</AppLink>
            </p>
          )}
        </div>
      </div>
    </>
  );
}
