/**
 * /travel/help, "How travel blocks decide": the backend README's help text ("How travel
 * blocks decide (for the help page)", backend on master) as a page. Keep it in step with
 * that text. Each section has an id, so other places link to /travel/help#<id>. The emoji
 * and the "arrive early" minutes come from GET /travel when it has answered. `standalone`: read
 * without signing in (app/PublicShell.tsx), so no request and the defaults throughout.
 */
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { api } from '../../api/client';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { AppLink, BackLink, PageHeader } from '../../components/Page';
import { Answer } from '../../components/Gcal';
import { useResource } from '../../lib/resource';
import { scrollToSection, type HelpSection } from './helpLink';
import { CATEGORY_ICON } from './upcoming';
import './travel.css';

/** Backend travel/trip.ts, for before GET /travel answers (or if it fails). */
const DEFAULT_EMOJI: Record<T.TripCategory, string[]> = {
  train: ['🚆', '🚄', '🚅', '🚂', '🚈', '🚇', '🚊', '🚝', '🚞', '🚃', '🚋'],
  plane: ['✈️', '🛫', '🛬', '🛩️'],
  bus: ['🚌', '🚍', '🚎', '🚐'],
  ferry: ['⛴️', '🛳️', '🚢', '⛵'],
  other: [],
};
const DEFAULT_BUFFERS: T.TripBuffers = { train: 25, plane: 100, bus: 25, ferry: 25, other: 25 };
const ARROWS = ['→', '->', '⇒', '⟶', '➔'];
const KINDS: Array<{ id: Exclude<T.TripCategory, 'other'>; label: string }> = [
  { id: 'train', label: 'Train' }, { id: 'plane', label: 'Plane' }, { id: 'bus', label: 'Bus' }, { id: 'ferry', label: 'Ferry' },
];

const SECTIONS: Array<{ id: HelpSection; title: string }> = [
  { id: 'when', title: 'When you get a block' },
  { id: 'modes', title: 'How you get there' },
  { id: 'events', title: 'Which events count' },
  { id: 'going-home', title: 'Going home or staying out' },
  { id: 'work', title: 'Work' },
  { id: 'trips', title: 'Trips' },
  { id: 'round-trips', title: 'A round trip' },
  { id: 'buffers', title: 'Arriving early' },
  { id: 'your-choice', title: 'Your choice per event' },
  { id: 'keywords', title: 'Words in the notes' },
  { id: 'maybe', title: 'Maybe answers' },
  { id: 'away', title: 'Away from home and pauses' },
];

function Section({ id, children }: { id: HelpSection; children: ComponentChildren }) {
  return (
    <section class="help-section" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}><a class="help-anchor" href={`#${id}`}>{SECTIONS.find((s) => s.id === id)!.title}</a></h2>
      {children}
    </section>
  );
}

const Kw = ({ children }: { children: string }) => <code class="kw">{children}</code>;

function Help({ standalone = false }: { standalone?: boolean; params?: Record<string, string> }) {
  const travel = useResource<T.Travel | null>(() => (standalone ? Promise.resolve(null) : api.travel()));
  const t = travel.data;
  const emoji = t?.trip_emoji ?? DEFAULT_EMOJI;
  const buffers = t?.trip_buffers ?? DEFAULT_BUFFERS;
  const buffer = t?.buffer_minutes ?? 5;
  const arrival = t?.trip_arrival_hours ?? 12;
  const pair = t?.trip_pair_days ?? 21;
  const slack = t?.walk_slack_minutes ?? 10;
  const stay = t?.stay_gap_minutes ?? 120;
  const stayText = stay >= 60 && stay % 60 === 0 ? `${stay / 60} ${stay === 60 ? 'hour' : 'hours'}` : `${stay} minutes`;
  const yours = !!t;

  // Open at the section in the URL (/travel/help#trips); in-page links scroll by themselves.
  useEffect(() => { requestAnimationFrame(() => scrollToSection()); }, []);

  return (
    <>
      {!standalone && <BackLink to="/travel" label="Travel" />}
      <PageHeader title="How travel blocks decide" />
      <div class="help-layout">
        <nav class="help-toc" aria-label="On this page">
          <span class="help-toc-title">On this page</span>
          {SECTIONS.map((s) => <a key={s.id} href={`#${s.id}`}>{s.title}</a>)}
        </nav>

        <article class="card help-article">
          <Section id="when">
            <p>
              Calendula adds a block before each event you’re going to that has a real place. The block starts when you
              need to leave and ends when you arrive, with a few minutes to spare: the buffer, {buffer} minutes
              {yours ? ' as you’ve set it' : ' unless you change it'} in <AppLink to="/travel">Travel › Rules</AppLink>.
            </p>
          </Section>

          <Section id="modes">
            <p>
              You choose how Calendula times your journeys, in <AppLink to="/travel">Travel › Rules</AppLink>:
            </p>
            <dl class="help-defs">
              <dt>🚋 🚕 🚲 🚶</dt>
              <dd>
                Public transport (the default), car, bike or on foot: every journey is timed that way. If Google finds no
                way to do a journey like that, Calendula times it by car, adds a third to be safe, and writes “FALLBACK” in
                the block’s title so you know to check.
              </dd>
              <dt>Fastest</dt>
              <dd>
                For each journey Calendula compares all four and takes the quickest. Walking gets a head start: if walking
                is at most {slack} minutes slower than the quickest{yours ? ' (as you’ve set it)' : ' (you can change this)'},
                you walk. Getting there and getting home are decided separately, so you might take the tram there and
                cycle back.
              </dd>
            </dl>
            <p>
              Each block’s title starts with the emoji of how you’re going, for example
              <span class="help-example"> 🚲 Leave for Dinner</span> or <span class="help-example">🚶 Return home from Dinner</span>.
              Walking and cycling routes come from Google, which still calls them a test version: pavements or bike paths
              may be missing, so the block says so.
            </p>
          </Section>

          <Section id="events">
            <div class="help-two">
              <div>
                <h3>Counted</h3>
                <ul>
                  <li>Your own events</li>
                  <li>Invitations you said <Answer>Yes</Answer> to</li>
                  <li>Invitations you said <Answer>Maybe</Answer> to, depending on <a href="#maybe">Maybe answers</a></li>
                </ul>
              </div>
              <div>
                <h3>Left out</h3>
                <ul>
                  <li>Online meetings</li>
                  <li>All-day events</li>
                  <li>Events shown as free</li>
                  <li>Invitations you declined or haven’t answered</li>
                </ul>
              </div>
            </div>
          </Section>

          <Section id="going-home">
            <p>
              After an event you get a “Return home” block, unless your next event is close in time. Then you go straight
              on, and the next block starts where you are. Calendula only sends you home in between when you’d have a real
              stay at home, not just ten minutes before leaving again.
            </p>
            <p>
              When two events on the same day are at the same place with a short gap between them, you stay there: no
              block home and back, like a lunch break between two work meetings.
              {stay > 0 ? <> Short means {stayText} at most{yours ? ' (as you’ve set it)' : ' (you can change this)'} in <AppLink to="/travel">Travel › Work</AppLink>.</> : <> You’ve turned this off in <AppLink to="/travel">Travel › Work</AppLink>.</>}
              {' '}If the gap is longer, Calendula sends you home only if it’s worth it, as above.
            </p>
          </Section>

          <Section id="work">
            <p>
              Give Calendula your work address in <AppLink to="/travel">Travel › Work</AppLink>, and tell it which events
              are work:
            </p>
            <ul>
              <li>the events in your work calendars, and</li>
              <li>the events whose title starts with a word you choose, such as <Kw>Work</Kw> or <Kw>💼</Kw>. Capitals don’t matter, and emoji in front are skipped, so <span class="help-example">🗓️ Work: planning</span> counts.</li>
            </ul>
            <p>
              A work event without a place gets your work address. If you write a different place in the event, that place
              wins, unless no map can find it (a meeting room’s name, say): then it’s your work address too. A work event
              with no place but a video call (a Meet link, say) is an online meeting, so it gets no travel.
            </p>
            <p>
              Calendula reads your work calendars as well, even if they aren’t among your travel calendars. Together they
              can be at most 8.
            </p>
          </Section>

          <Section id="trips">
            <p>
              Some events are a journey themselves, like <span class="help-example">🚆 FlixTrain Berlin Südkreuz → Hamburg Hbf</span>.
              Calendula spots them on its own, with nothing to type, when the title starts with a transport emoji or has an
              arrow between two places.
            </p>
            <div class="help-table-wrap">
              <table class="help-table">
                <thead>
                  <tr><th scope="col">Kind</th><th scope="col">Title starts with</th><th scope="col" class="num-col">Arrive early</th></tr>
                </thead>
                <tbody>
                  {KINDS.map((k) => (
                    <tr key={k.id}>
                      <th scope="row"><span class="help-kind"><Icon name={CATEGORY_ICON[k.id]} size={14} />{k.label}</span></th>
                      <td class="help-emoji">{emoji[k.id].join(' ')}</td>
                      <td class="num-col num">{buffers[k.id]} min</td>
                    </tr>
                  ))}
                  <tr>
                    <th scope="row"><span class="help-kind"><Icon name={CATEGORY_ICON.other} size={14} />Other</span></th>
                    <td>no emoji, but an arrow between two places: {ARROWS.map((a) => <Kw key={a}>{a}</Kw>)}</td>
                    <td class="num-col num">{buffers.other} min</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="meta help-caption">
              {yours ? 'Arrive early: your settings' : 'Arrive early: the defaults'}, changed in <AppLink to="/travel">Travel › Rules</AppLink>.
              An arrow on its own works too: <span class="help-example">Berlin -&gt; Leipzig</span>.
            </p>
            <p>
              For a trip you get a block to the station or airport (the event’s place), arriving early enough to catch it.
              There’s no “Return home” block after a trip. If your next event begins within {arrival} hours of arriving, it
              starts from where the trip arrives, the place after the arrow (“Hamburg Hbf”). If it’s later than that, or
              the place is your home, it starts from home as usual (or from where you’re staying, if you’ve added a time
              away).
            </p>
          </Section>

          <Section id="round-trips">
            <p>
              Say you take <span class="help-example">🚆 Berlin Südkreuz → Hamburg Hbf</span> on the 26th
              and <span class="help-example">🚆 Hamburg Hbf → Berlin Südkreuz</span> on the 31st. Calendula sees that the
              second trip leaves from where the first one arrived.
            </p>
            <ul>
              <li>The trip back gets no block from home, only its buffer.</li>
              <li>
                It asks whether you’re away in between, on the Overview and in the Calendar. Once you’ve added the time
                away, events in Hamburg start from there and their “Return home” blocks take you back there. Until then
                they start from home.
              </li>
              <li>After the trip back, your next event starts from Berlin Südkreuz if it’s within {arrival} hours, and from home after that.</li>
            </ul>
            <p>
              This works when the trip back is within {pair} days and there’s no other trip in between. Both are in
              <AppLink to="/travel"> Travel › Advanced</AppLink>.
            </p>
          </Section>

          <Section id="buffers">
            <dl class="help-defs">
              <dt>Buffer before events</dt>
              <dd>Every block arrives this many minutes before its event ({buffer} min{yours ? ', yours' : ' by default'}).</dd>
              <dt>Arrive early for trips</dt>
              <dd>Trips use their own time instead, per kind: by default 25 minutes before a train, bus or ferry, 100 minutes before a flight. One trip can have its own: drag its buffer in the Calendar, or change the buffer event in Google Calendar.</dd>
              <dt>Buffer as its own block</dt>
              <dd>
                That spare time before a trip shows as its own small busy event, “Buffer · ” and the trip’s title. Turned
                off, the travel block simply arrives earlier.
              </dd>
            </dl>
          </Section>

          <Section id="your-choice">
            <p>In <AppLink to="/travel">Travel › Coming up</AppLink> you can set each event to:</p>
            <dl class="help-defs">
              <dt>Auto</dt>
              <dd>Calendula decides, as described here.</dd>
              <dt>One way</dt>
              <dd>No “Return home” block; your next event starts from this one’s place if it begins within {arrival} hours.</dd>
              <dt>Skip</dt>
              <dd>No travel blocks for this event.</dd>
            </dl>
            <p>The blocks change at the next run; the list shows “Updating blocks” until then. Undo puts the previous choice back.</p>
          </Section>

          <Section id="keywords">
            <p>
              If you’d rather do it in your calendar, add one of these words anywhere in the event’s notes (its
              description). Capitals don’t matter, and a # in front is fine.
            </p>
            <dl class="help-defs">
              <dt>One way</dt>
              <dd class="kw-list"><Kw>one-way</Kw><Kw>oneway</Kw><Kw>one way</Kw><Kw>no return</Kw><Kw>no way back</Kw></dd>
              <dt>Skip</dt>
              <dd class="kw-list"><Kw>no travel</Kw><Kw>notravel</Kw><Kw>skip travel</Kw></dd>
            </dl>
            <p>A choice you make in the app wins over words in the notes.</p>
          </Section>

          <Section id="maybe">
            <p>For invitations you answered <Answer>Maybe</Answer>, pick one in <AppLink to="/travel">Travel › Rules</AppLink>:</p>
            <dl class="help-defs">
              <dt>Marked <span class="meta">(default)</span></dt>
              <dd>
                You get blocks, but they show as free and their title starts with “Maybe ·”. They can go to their own
                “Travel (maybe)” calendar with its own colour.
              </dd>
              <dt>Same as Yes</dt>
              <dd>Normal blocks.</dd>
              <dt>Off</dt>
              <dd>No blocks.</dd>
            </dl>
          </Section>

          <Section id="away">
            <p>
              When you add a time away with an address in <AppLink to="/travel">Travel › Away &amp; pauses</AppLink> (or
              an all-day event called “Travel: …”), blocks start from there instead of your home for those days. During a
              pause there are no blocks at all.
            </p>
          </Section>
        </article>
      </div>
    </>
  );
}

export { Help };
