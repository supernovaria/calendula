/**
 * The landing page, for anyone who isn't signed in (lib/signin.ts decides). A small seed packet
 * on top (name, what it is), then one card per helper with a picture of what lands in Google
 * Calendar, then "Look around" (the demo, lib/demo.ts) and "Sign in" (the owner's way in). After a
 * failed sign-in or signing out, a line under the packet says so. Words: the "Calendula: page
 * texts" doc (the owner edits it there).
 */
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { startSignIn } from '../api/client';
import { Answer, Gcal, type GcalEvent } from '../components/Gcal';
import { Icon, type IconName } from '../components/icons';
import { Mark } from '../components/Mark';
import { Button } from '../components/ui';
import { DEMO_BASE } from '../lib/demo';
import type { SignInReason } from '../lib/signin';
import { SETUP_PATH } from '../pages/setup/Setup';
import { HELP_PATH } from '../pages/travel/helpLink';
import { signInText } from '../wording';
import { navigate } from './router';

const DAYS = ['Tue', 'Wed'];

/** Before you answer: two invitations, as Google shows them. */
const INVITED: GcalEvent[] = [
  { day: 0, start: 19, end: 21, title: 'Product design meetup', sub: 'Kreuzberg', kind: 'invite' },
  { day: 1, start: 20, end: 22, title: 'Quiz night', sub: 'Neukölln', kind: 'invite' },
];

/** After saying Yes: the same evenings with the way there and back. */
const GOING: GcalEvent[] = [
  { day: 0, start: 18.47, end: 19, title: '🚋 Leave for Product design meetup', sub: '28 min', kind: 'travel' },
  { day: 0, start: 19, end: 21, title: 'Product design meetup', sub: 'Kreuzberg', kind: 'yes' },
  { day: 0, start: 21, end: 21.4, title: '🚋 Return home', sub: '24 min', kind: 'travel' },
  { day: 1, start: 19.67, end: 20, title: '🚶 Leave for Quiz night', sub: '20 min', kind: 'travel' },
  { day: 1, start: 20, end: 22, title: 'Quiz night', sub: 'Neukölln', kind: 'yes' },
  { day: 1, start: 22, end: 22.33, title: '🚶 Return home', sub: '20 min', kind: 'travel' },
];

export function Landing({ reason }: { reason: SignInReason | null }) {
  const words = reason ? signInText(reason) : null;
  // Enter opens the demo straight away.
  useEffect(() => { document.querySelector<HTMLElement>('.landing-look')?.focus({ preventScroll: true }); }, []);
  return (
    <main class="landing">
      <div class="landing-box">
        <header class="packet">
          <Mark size={56} class="packet-mark" />
          <h1 class="packet-name">Calendula</h1>
          <p class="packet-latin">Calendula officinalis</p>
          <p class="packet-what">Two helpers for your Google Calendar. No watering needed.</p>
          <p class="packet-grows">Grows in GCal, on any phone or computer.</p>
        </header>

        <div class="landing-reason" role="status">
          {words && <p>{words.text}</p>}
          {words?.hint && <p class="landing-hint">{words.hint}</p>}
        </div>

        <div class="landing-cards">
          <Helper icon="river" title="Events become invites"
            picture={<Gcal days={DAYS} from={18} to={23} events={INVITED} label="Two invitations in Google Calendar, not answered yet" />}
            notes={<>
              <p><span class="fn">*</span>No emails to your inbox, so you manage invites just from your calendar.</p>
              <p><span class="fn">**</span>Your answers stay with you and do <strong>not</strong> get shared with organizers via Calendula. It exists to keep your calendar tidy, not to coordinate with organizers.</p>
            </>}>
            <p>Follow Luma, Meetup or a club’s calendar without cluttering yours.</p>
            <p>
              Each event arrives as an in-calendar invite block<span class="fn">*</span>: <Answer>Yes</Answer> and it reminds
              you, <Answer>No</Answer> and it’s gone. Any changes by the organizers are synced<span class="fn">**</span>.
            </p>
          </Helper>
          <Helper icon="tram" title="Know when to leave"
            picture={<Gcal days={DAYS} from={18} to={23} events={GOING} label="The same evenings after saying Yes, with a block to leave before each and one to get home after" />}>
            <p>
              Before each event with a location, a “Leave for …” block, timed with live journey times (pick: public
              transport / car / bike / on foot) and one to get home after.
            </p>
            <p>Your phone tells you when to go, and nobody books you while you’re on your way.</p>
          </Helper>
        </div>
        <p class="landing-either">Use one or both.</p>

        <div class="landing-actions">
          <a class="btn btn-primary landing-btn landing-look" href={DEMO_BASE}>Look around</a>
          <Button variant="outline" class="landing-btn" onClick={startSignIn}>Sign in</Button>
        </div>
        <nav class="landing-links" aria-label="Read more">
          <PublicLink to={HELP_PATH}>How travel blocks decide</PublicLink>
          <PublicLink to={SETUP_PATH}>Grow your own</PublicLink>
        </nav>
      </div>
    </main>
  );
}

function Helper({ icon, title, picture, notes, children }: { icon: IconName; title: string; picture: ComponentChildren; notes?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="landing-card">
      <h2 class="landing-card-title"><Icon name={icon} size={18} />{title}</h2>
      <div class="landing-card-text">{children}</div>
      <div class="landing-card-picture">{picture}</div>
      {notes && <div class="landing-card-notes">{notes}</div>}
    </section>
  );
}

function PublicLink({ to, children }: { to: string; children: string }) {
  return (
    <a class="landing-help" href={to}
      onClick={(e) => { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); navigate(to); }}>
      {children}
    </a>
  );
}
