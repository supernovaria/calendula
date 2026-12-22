/**
 * /setup, "Grow your own Calendula": what someone needs to run their own Calendula, and two ways to do it
 * (their Claude, or by hand). A short form of docs/SETUP.md and docs/SETUP-FOR-CLAUDE.md: keep it
 * in step with them, and fix the docs first when they change. Readable without signing in
 * (app/PublicShell.tsx) and shown in the demo's menu; it asks nothing of the API.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Icon } from '../../components/icons';
import { AppLink, PageHeader } from '../../components/Page';
import { Button } from '../../components/ui';
import { scrollToSection } from '../travel/helpLink';
import '../travel/travel.css';
import './setup.css';

export const SETUP_PATH = '/setup';

/** The public code. Null until it's published: the page then says the link is coming. */
const REPO_URL: string | null = 'https://github.com/supernovaria/calendula';
const doc = (name: string) => (REPO_URL ? `${REPO_URL}/blob/master/docs/${name}` : null);

type SectionId = 'need' | 'one' | 'cost' | 'claude' | 'yourself' | 'unverified';
/** `toc`: a shorter name in "On this page". */
const SECTIONS: Array<{ id: SectionId; title: string; toc?: string }> = [
  { id: 'need', title: 'What you need' },
  { id: 'one', title: 'Only one of the two?', toc: 'Only one of the two' },
  { id: 'cost', title: 'What it costs' },
  { id: 'claude', title: 'Let your Claude do it' },
  { id: 'yourself', title: 'Do it yourself' },
  { id: 'unverified', title: '“Google hasn’t verified this app”', toc: 'Google’s warning' },
];

function Section({ id, children }: { id: SectionId; children: ComponentChildren }) {
  return (
    <section class="help-section" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}><a class="help-anchor" href={`#${id}`}>{SECTIONS.find((s) => s.id === id)!.title}</a></h2>
      {children}
    </section>
  );
}

const Kw = ({ children }: { children: string }) => <code class="kw">{children}</code>;

/** A link to the code or one of its docs, or plain text while the code isn't public yet. */
function RepoLink({ href, children }: { href: string | null; children: ComponentChildren }) {
  if (!href) return <span class="setup-soon" title="The link follows when the code is public">{children}</span>;
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}<Icon name="external-link" size={12} class="setup-ext" /></a>;
}

/** The two helpers by name, always with their icon (Em: "always add the icons when it's mentioned"). */
function Feat({ kind }: { kind: 'travel' | 'invites' }) {
  return (
    <span class="feat">
      <Icon name={kind === 'travel' ? 'tram' : 'river'} size={14} />
      {kind === 'travel' ? 'Travel Blocks' : 'Event Invites'}
    </span>
  );
}

/** A short aside that opens in place: a question or a term, and its answer under it. */
function Aside({ label, inline, children }: { label: string; inline?: boolean; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="aside-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
      {open && (inline ? <span class="aside-inline"> ({children})</span> : <span class="aside-text">{children}</span>)}
    </>
  );
}

const MAPS_PRICING = 'https://mapsplatform.google.com/pricing/';

const PROMPT = () =>
  `Please set up my own Calendula from ${REPO_URL ?? '<link to the code>'}. ` +
  'Read docs/SETUP-FOR-CLAUDE.md first, ask me everything you need from me in one go, then do the steps.';

function CopyPrompt() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  // Without clipboard access, the words are selected instead, ready for Ctrl+C.
  const selectText = () => {
    const el = document.querySelector('.setup-prompt-text');
    const sel = getSelection();
    if (!el || !sel) return;
    sel.selectAllChildren(el);
  };
  const copy = () => {
    if (!navigator.clipboard) { selectText(); return; }
    navigator.clipboard.writeText(PROMPT()).then(() => setCopied(true), selectText);
  };
  return (
    <div class="setup-prompt">
      <p class="setup-prompt-text">{PROMPT()}</p>
      <Button size="sm" variant="outline" icon={copied ? 'check' : 'copy'} onClick={copy} aria-live="polite">
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

function Setup({ standalone = false }: { standalone?: boolean; params?: Record<string, string> }) {
  useEffect(() => { requestAnimationFrame(() => scrollToSection()); }, []);
  return (
    <>
      <PageHeader title="Grow your own Calendula" />
      <div class="help-layout">
        <nav class="help-toc" aria-label="On this page">
          <span class="help-toc-title">On this page</span>
          {SECTIONS.map((s) => <a key={s.id} href={`#${s.id}`}>{s.toc ?? s.title}</a>)}
        </nav>

        <article class="card help-article">
          <section class="help-section setup-intro">
            <p class="setup-lead">Sow your own!</p>
            <p>Calendula will bloom in your Cloudflare and Google account.</p>
            <p>
              <Feat kind="travel" /> needs only those two. If you also want the calendar cleanup, <Feat kind="invites" />,
              you need a second Google account<span class="fn">*</span>.
            </p>
            <p>
              {standalone ? 'This Calendula belongs to one person; yours would be your own. ' : ''}
              Your Calendula is a fork of the <RepoLink href={REPO_URL}>GitHub project</RepoLink> and has no account with
              anyone else: everything stays between you and your Cloudflare and Google accounts.
            </p>
            <p class="setup-note">
              <span class="fn">*</span>Have a paid Google Workspace? There, a “robot” account (a Google Cloud service
              account) could do the sending in place of a second account. Calendula doesn’t do that yet, so for now it’s
              a second ordinary account.
            </p>
          </section>

          <Section id="need">
            <dl class="help-defs">
              <dt>Google account(s)</dt>
              <dd>
                <ul class="setup-sub">
                  <li>Your <strong>main</strong> account holds your calendar.</li>
                  <li>For <Feat kind="travel" />, one Google account is enough.</li>
                  <li>
                    For <Feat kind="invites" />, a second account is needed: it subscribes to those calendars and holds
                    your <Aside label="recurring, optional events" inline>e.g. a weekly bar night or a monthly book club</Aside>.{' '}
                    <Aside label="Why a second account?">
                      Google doesn’t send you invitations from yourself. An old Google account you’re moving away from, your
                      spam Gmail or a fresh one made for this all work.
                    </Aside>
                  </li>
                  <li>A work or own-domain account (Google Workspace) works as either one, if its admin lets it sign in to apps Google hasn’t verified.</li>
                  <li>
                    With a paid Workspace, a “robot” account (a Google Cloud service account) could be the sender instead;
                    Calendula doesn’t support that yet.
                  </li>
                </ul>
              </dd>
              <dt>Cloudflare</dt>
              <dd>An account on the free plan. Calendula runs there.</dd>
              <dt>Google Cloud</dt>
              <dd>
                <ul class="setup-sub">
                  <li>A project to connect to.</li>
                  <li>
                    For <Feat kind="travel" /> also billing, which means a payment card: Google Maps needs it for travel
                    times. <Aside label="Costs?">
                      Google Maps includes a free allowance each month, about 10,000 lookups per service; one calendar
                      uses a few hundred, around a thousand with Fastest. A budget alert in Google Cloud Billing, set to a
                      small amount like €1, warns you if that ever changes. It warns, it doesn’t stop charges.{' '}
                      <a href={MAPS_PRICING} target="_blank" rel="noopener noreferrer">Google’s prices<Icon name="external-link" size={12} class="setup-ext" /></a>
                    </Aside>
                  </li>
                </ul>
              </dd>
              <dt>A computer</dt>
              <dd>With Node.js 20 or newer, and <RepoLink href={REPO_URL}>the code</RepoLink>.</dd>
              <dt class="is-optional">Optional: your own domain</dt>
              <dd class="is-optional">
                For an address like <span class="help-example">calendula.example.com</span>, if the domain is on the same
                Cloudflare account. Without one, Calendula lives at a <span class="help-example">workers.dev</span> address.
              </dd>
              <dt>Time</dt>
              <dd>About 15 minutes of yours, with Claude doing the rest.</dd>
            </dl>
          </Section>

          <Section id="one">
            <dl class="help-defs">
              <dt><Feat kind="travel" /> only</dt>
              <dd>Your main Google account is enough: skip the sender (step 8) and adding it to your contacts (step 9).</dd>
              <dt><Feat kind="invites" /> only</dt>
              <dd>
                No Maps key and no payment card: turn on only the Google Calendar API, skip steps 5 and 10, and switch
                travel blocks off in <AppLink to="/travel">Travel</AppLink>.
              </dd>
            </dl>
          </Section>

          <Section id="cost">
            <p>Nothing, for one person’s calendar.</p>
            <ul>
              <li>Cloudflare’s free plan and Google’s Calendar API are free.</li>
              <li>
                Google Maps gives each of its services a free allowance per month and charges beyond it. Calendula
                remembers travel times, so one calendar makes few lookups. Google’s prices change; check them
                on <a href={MAPS_PRICING} target="_blank" rel="noopener noreferrer">Google Maps Platform<Icon name="external-link" size={12} class="setup-ext" /></a> before
                you start.
              </li>
              <li>A budget alert in Google Cloud Billing tells you if that ever changes.</li>
            </ul>
          </Section>

          <Section id="claude">
            <p>
              Claude Code on your computer can do most of the work: the terminal part on its own, and the clicking in
              Google Cloud through Claude in Chrome, if you allow it. Paste this to it:
            </p>
            <CopyPrompt />
            <h3>It asks you first</h3>
            <ul>
              <li>Which Google account is main and which is the sender</li>
              <li>Whether you have the Cloudflare account and the Google Cloud project yet</li>
              <li>Whether it may work in Google Cloud, Google Calendar and Google Contacts in your Chrome</li>
              <li>Your home address, and which of the sender’s calendars you want</li>
            </ul>
            <h3>Only you can</h3>
            <ul>
              <li>Create the accounts and the Google Cloud project</li>
              <li>If you’re not signed in: type passwords, passkeys and sign-in codes</li>
              <li>Accept terms and enter payment details</li>
              <li>Get past Google’s warning when you sign in (<a href="#unverified">below</a>)</li>
              <li>Decide which calendars Calendula follows</li>
            </ul>
            <p class="meta">
              Its checklist: <RepoLink href={doc('SETUP-FOR-CLAUDE.md')}>SETUP-FOR-CLAUDE.md</RepoLink>.
            </p>
          </Section>

          <Section id="yourself">
            <ol class="setup-steps">
              <li>
                <strong>Pick the address.</strong> Your own subdomain, or <span class="help-example">calendar-helper.&lt;you&gt;.workers.dev</span>
                {' '}(Cloudflare › Workers &amp; Pages shows your part). Google needs it in step 4.
              </li>
              <li>
                <strong>Google Cloud project.</strong> Create one, link billing, and turn on the Google Calendar API,
                Geocoding API and Routes API.
              </li>
              <li>
                <strong>Google’s sign-in screen.</strong> Choose <em>External</em>, give it a name and your email, then set
                it to <strong>In production</strong>. In <em>Testing</em>, Google ends sign-ins after 7 days.
              </li>
              <li>
                <strong>Sign-in credentials.</strong> An OAuth client of type <em>Web application</em>, with the redirect
                address <Kw>https://&lt;your address&gt;/auth/google/callback</Kw>.
              </li>
              <li>
                <strong>Maps key</strong> <Feat kind="travel" />. An API key, restricted to the Geocoding API and the Routes
                API only.
              </li>
              <li>
                <strong>Build and deploy.</strong> Set your address in <Kw>wrangler.toml</Kw>, set the secrets (the
                keys from steps 4 and 5, new encryption keys, your main account’s email), build, and
                run <Kw>npx wrangler deploy</Kw>. Keep a private copy of <Kw>MASTER_KEYS</Kw> and <Kw>LOOKUP_KEY</Kw>:
                without them Calendula can’t read what it stored, or recognise its own events.
              </li>
              <li>
                <strong>Sign in</strong> at your address with the main account, then connect it
                in <AppLink to="/settings">Settings › Google accounts</AppLink>.
              </li>
              <li>
                <strong>Connect the sender</strong> <Feat kind="invites" />. First lower the pace
                in <AppLink to="/settings/advanced">Settings › Advanced</AppLink> to a few an hour: Calendula adds every
                calendar the sender subscribes to. Then choose Connect for the sender in <AppLink to="/settings">Settings ›
                Google accounts</AppLink> and pick it in Google’s account chooser. Delete the calendars you don’t want
                on <AppLink to="/sources">Sources</AppLink>, then raise the pace again.
              </li>
              <li>
                <strong>Three Google Calendar settings</strong> in the main account: turn on “Notify me only if I have
                responded Yes or Maybe”, turn off “Show declined events”, and add the sender to your Google Contacts, so
                its invitations land in your calendar.
              </li>
              <li>
                <strong>Home address</strong> <Feat kind="travel" /> in <AppLink to="/travel">Travel › Home and calendars</AppLink>, for travel blocks. It’s
                stored encrypted.
              </li>
              <li>
                <strong>Old calendars</strong> <span class="meta">(optional)</span>. If the sender is an account you’re
                leaving, a one-off script copies its calendars to your main account.
              </li>
            </ol>
            <p class="meta">
              Every step in full, with the commands: <RepoLink href={doc('SETUP.md')}>SETUP.md</RepoLink>.
            </p>
          </Section>

          <Section id="unverified">
            <p>
              When you first sign in, Google shows <strong>“Google hasn’t verified this app”</strong>. That’s expected.
              Google verifies apps offered to the public; yours is used by you alone, on your own account, so it never
              needs to be.
            </p>
            <figure class="setup-shot">
              <img src="/setup/unverified-app.webp" width="773" height="855" loading="lazy"
                alt="Google’s warning “Google hasn’t verified this app”, with the link “Go to example.com (unsafe)” in a red box and a “Back to safety” button" />
              <figcaption>Google’s warning, with your own address where this says example.com.</figcaption>
            </figure>
            <p>
              Choose <strong>Go to … (unsafe)</strong> (on some screens it’s under <strong>Advanced</strong>), and tick
              every box on the next screen: Calendula needs each one to read and write your calendars.
            </p>
          </Section>
        </article>
      </div>
    </>
  );
}

export { Setup };
