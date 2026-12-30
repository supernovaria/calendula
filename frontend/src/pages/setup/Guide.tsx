/**
 * /setup, "Grow your own Calendula" one step at a time: a rough overview first, then Next. The step is in the URL
 * (/setup#client), so Back works; choices and progress stay in this browser (steps.ts). It's a friendlier
 * docs/SETUP.md: change them together, the docs first.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from '../../components/icons';
import { PageHeader } from '../../components/Page';
import { Mark } from '../../components/Mark';
import { Button, Segmented, TextField, Tooltip } from '../../components/ui';
import { cx } from '../../lib/cx';
import { resolvedMode } from '../../theme/appearance';
import { keysCommand } from './keys';
import { Aside, claudePrompt, CopyBox, doc, Feat, Kw, MAPS_PRICING, REPO_URL, RepoLink } from './parts';
import { doneAfter, forStep, hostOf, loadSaved, nextOpen, save, stepsFor, type How, type Saved, type Step, type StepId, type Want } from './steps';
import '../travel/travel.css';
import './setup.css';

export const SETUP_PATH = '/setup';

interface StepProps { s: Saved; set: (change: Partial<Saved>) => void }

// ---- Small pieces ---------------------------------------------------------------------------

function Out({ href, children }: { href: string; children: ComponentChildren }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}<Icon name="external-link" size={12} class="setup-ext" /></a>;
}

/** A screenshot in the mode the page is in: public/setup/<src>.webp and <src>-dark.webp, the same size. */
function Shot({ src, w, h, alt, children }: { src: string; w: number; h: number; alt: string; children?: ComponentChildren }) {
  return (
    <figure class="setup-shot">
      <img src={`/setup/${src}${resolvedMode.value === 'dark' ? '-dark' : ''}.webp`} width={w} height={h} alt={alt} />
      {children && <figcaption>{children}</figcaption>}
    </figure>
  );
}

const Do = ({ children }: { children: ComponentChildren }) => <ol class="setup-steps">{children}</ol>;

/** "I also need…" lines that only one of the automations has. */
const has = {
  travel: (w: Want) => w !== 'invites',
  invites: (w: Want) => w !== 'travel',
};
const address = (s: Saved) => hostOf(s.host) || '<your address>';

/** A page of the reader's own Calendula. Never a link into the one showing this guide, or its demo. */
function Mine({ s, to, children }: { s: Saved; to: string; children: ComponentChildren }) {
  const host = s.how === 'hand' && hostOf(s.host);
  return host ? <Out href={`https://${host}${to}`}>{children}</Out> : <strong>{children}</strong>;
}

const CONSOLE = 'https://console.cloud.google.com';

// ---- The steps ------------------------------------------------------------------------------

function Overview({ s, set }: StepProps) {
  const claude = s.how === 'claude';
  const rows: Array<[string, ComponentChildren]> = claude ? [
    ['Get your accounts ready', 'Google and Cloudflare.'],
    ['Create a Google Cloud project', 'So your Calendula may read and write your calendar.'],
    ['Hand over to your Claude', 'Paste one message and answer its questions.'],
    ['Claude sets it up', 'The keys, the settings, and putting Calendula online.'],
    ['Sign in', has.invites(s.want) ? 'Get past a warning from Google, then pick your calendars.' : 'Get past a warning from Google.'],
  ] : [
    ['Get your accounts ready', 'Google, Cloudflare, and an address for your Calendula.'],
    ['Set up Google Cloud', 'So your Calendula may read and write your calendar.'],
    ['Put Calendula online', 'A few commands to copy into a terminal.'],
    ['Sign in and connect', has.invites(s.want) ? 'Your main account, then the second one.' : 'Your Google account.'],
    ['Finishing touches', has.travel(s.want) ? 'Google Calendar settings and your home address.' : 'Google Calendar settings.'],
  ];
  return (
    <>
      <p>Calendula will bloom in your Cloudflare and Google account. Roughly, this is what needs to be done:</p>
      <ol class="setup-rough">
        {rows.map(([title, text], i) => (
          <li key={i}>
            <span class="setup-rough-n" aria-hidden="true">{i + 1}</span>
            <span><strong>{title}</strong><span class="setup-rough-text">{text}</span></span>
          </li>
        ))}
      </ol>
      <div class="setup-choices">
        <div class="setup-choice">
          <span class="field-label" id="setup-how">Who does the work?</span>
          <Segmented<How> labelledBy="setup-how" value={s.how} onChange={(how) => set({ how })}
            options={[{ id: 'claude', label: 'My Claude' }, { id: 'hand', label: 'I do' }]} />
          <p class="meta">{claude ? 'About 15 minutes of yours. Needs Claude Code on your computer.' : 'Every click and command is written out.'}</p>
        </div>
        <div class="setup-choice">
          <span class="field-label" id="setup-want">What do you want?</span>
          <Segmented<Want> labelledBy="setup-want" value={s.want} onChange={(want) => set({ want, done: doneAfter(s, want) })}
            options={[
              { id: 'both', label: 'Both' },
              { id: 'travel', label: <><Icon name="tram" size={13} />Travel blocks</> },
              { id: 'invites', label: <><Icon name="river" size={13} />Event invites</> },
            ]} />
          <p class="meta">{{
            both: 'Needs a second Google account, and a payment card for Google Maps.',
            travel: 'Needs one Google account, and a payment card for Google Maps.',
            invites: 'Needs a second Google account. No payment card.',
          }[s.want]}</p>
        </div>
      </div>
      <p>
        It costs nothing for one person’s calendar.{' '}
        {has.travel(s.want) && (
          <Aside label="Then why a payment card?">
            Google Maps asks for one before it gives out travel times. It includes a free allowance each month, about
            10,000 lookups per service; one calendar uses a few hundred, around a thousand with Fastest. Em, who made Calendula, has been using it for a
            year and has never been charged.{' '}
            <Out href={MAPS_PRICING}>Google’s prices</Out>
          </Aside>
        )}
      </p>
    </>
  );
}

function Accounts({ s }: StepProps) {
  return (
    <>
      <p>You need these. Create the ones you don’t have yet.</p>
      <dl class="help-defs">
        <dt>Your main Google account</dt>
        <dd>The one that holds your calendar.</dd>
        {has.invites(s.want) && (
          <>
            <dt>A second Google account</dt>
            <dd>
              The “sender”: it subscribes to event calendars and sends you their events as <Feat kind="invites">invites</Feat>.
              {' '}<Aside label="Why a second account?">
                Google doesn’t send you invitations from yourself. An old Google account you’re moving away from, your spam
                Gmail or a fresh one for this all work.
              </Aside>
            </dd>
          </>
        )}
        <dt>Cloudflare</dt>
        <dd>Calendula runs there. <Out href="https://dash.cloudflare.com/sign-up">Create an account</Out>: the free plan is enough.</dd>
        <dt>A computer</dt>
        <dd>With <Out href="https://nodejs.org/">Node.js</Out> 22.12 or newer{s.how === 'claude' && <> and <Out href="https://claude.com/claude-code">Claude Code</Out></>}.</dd>
      </dl>
      <p class="meta">A work or own-domain Google account works too, if its admin lets it sign in to apps Google hasn’t verified.</p>
    </>
  );
}

function Address({ s, set }: StepProps) {
  const bad = s.host.trim() !== '' && !hostOf(s.host);
  return (
    <>
      <p>Decide where your Calendula will live. Google wants to know the address before anything is online.</p>
      <dl class="help-defs">
        <dt>No domain?</dt>
        <dd>
          Open <Out href="https://dash.cloudflare.com/?to=/:account/workers-and-pages">Cloudflare › Workers &amp; Pages</Out> and
          look for your <span class="help-example">….workers.dev</span> subdomain. Your address
          is <span class="help-example">calendar-helper.</span> followed by it.
        </dd>
        <dt>Your own domain</dt>
        <dd>A subdomain like <span class="help-example">calendula.example.com</span>, if the domain is on the same Cloudflare account.</dd>
      </dl>
      <TextField label="Your address" class="setup-host" value={s.host} onChange={(host) => set({ host })} autoComplete="off"
        placeholder="calendar-helper.you.workers.dev" error={bad ? 'That isn’t a full address yet, like calendula.example.com.' : undefined}
        hint="The next steps fill it in for you. It stays in this browser." />
    </>
  );
}

function Project({ s }: StepProps) {
  return (
    <>
      <p>A project is a folder in Google Cloud. Yours holds the permission for Calendula to use your calendar.</p>
      <Do>
        <li>Open <Out href={`${CONSOLE}/projectcreate`}>New project</Out> in Google Cloud, with your main Google account.</li>
        <li>Call it “Calendula” and choose <strong>Create</strong>.</li>
        {has.travel(s.want) && (
          <li>
            Open <Out href={`${CONSOLE}/billing/projects`}>Billing</Out> and link a billing account to the project. This is
            where the payment card goes, for the <Feat kind="travel">travel blocks</Feat>.{' '}
            <Aside label="Worried about costs?">
              Set a budget alert to a small amount like €1 in Google Cloud Billing. It warns you, it doesn’t stop charges.
            </Aside>
          </li>
        )}
      </Do>
      <Shot src="new-project" w={822} h={327} alt="Google Cloud’s New Project form with the name “Calendula” and the Create button" />
    </>
  );
}

const APIS: Array<{ name: string; id: string; why: string; travel?: boolean }> = [
  { name: 'Google Calendar API', id: 'calendar-json.googleapis.com', why: 'your calendars' },
  { name: 'Geocoding API', id: 'geocoding-backend.googleapis.com', why: 'finding addresses', travel: true },
  { name: 'Routes API', id: 'routes.googleapis.com', why: 'travel times', travel: true },
];

function Apis({ s }: StepProps) {
  const list = APIS.filter((a) => !a.travel || has.travel(s.want));
  return (
    <>
      <p>APIs are the doors between Calendula and Google. They’re closed until you open them.</p>
      <Do>
        <li>Check that your “Calendula” project is selected at the top of the page.</li>
        {list.map((a) => (
          <li key={a.id}>Open the <Out href={`${CONSOLE}/apis/library/${a.id}`}>{a.name}</Out> ({a.why}) and choose <strong>Enable</strong>.</li>
        ))}
      </Do>
      <Shot src="calendar-api" w={822} h={327} alt="The Google Calendar API’s page in Google Cloud, with the Enable button">
        {list.length > 1 && 'The other two look the same.'}
      </Shot>
    </>
  );
}

function Consent() {
  return (
    <>
      <p>This is the page Google shows when you sign in to your Calendula.</p>
      <Do>
        <li>Open <Out href={`${CONSOLE}/auth/overview`}>Google Auth Platform</Out> and choose <strong>Get started</strong>.</li>
        <li>Name the app “Calendula”, choose your email address, and pick <strong>External</strong> as the audience.</li>
        <li>
          Then open <Out href={`${CONSOLE}/auth/audience`}>Audience</Out> and choose <strong>Publish app</strong>, so the status
          says <strong>In production</strong>.
        </li>
      </Do>
      <Shot src="in-production" w={432} h={370} alt="The Audience page: publishing status “In production”, user type “External”">
        This is how it should look at the end.
      </Shot>
      <p class="meta">
        Don’t skip publishing: in “Testing”, Google ends your sign-in after 7 days. It doesn’t make anything public, and you
        don’t need Google to verify the app.
      </p>
    </>
  );
}

function Client({ s, set }: StepProps) {
  return (
    <>
      <p>These let your Calendula, and only yours, ask Google for access.</p>
      <Do>
        <li>Open <Out href={`${CONSOLE}/auth/clients/create`}>Create client</Out> and choose <strong>Web application</strong>.</li>
        <li>
          Under <strong>Authorized redirect URIs</strong> (the second of the two), choose <strong>Add URI</strong> and paste:
          <CopyBox code text={`https://${address(s)}/auth/google/callback`} />
          {!hostOf(s.host) && (
            <TextField label="Your address, to fill it in" class="setup-host" value={s.host} onChange={(host) => set({ host })}
              autoComplete="off" placeholder="calendula.example.com" />
          )}
        </li>
        <li>Choose <strong>Create</strong>, and keep the <strong>client ID</strong> and <strong>client secret</strong> it shows you. You need them soon.</li>
      </Do>
      <Shot src="redirect-address" w={821} h={528} alt="The field “Authorized redirect URIs” with an address ending in /auth/google/callback, and the Create button">
        With your own address where this says calendula.example.com.
      </Shot>
    </>
  );
}

function Maps() {
  return (
    <>
      <p>With this key, Calendula looks up how long the way takes.</p>
      <Do>
        <li>Open <Out href={`${CONSOLE}/apis/credentials`}>Credentials</Out> and choose <strong>Create credentials › API key</strong>.</li>
        <li>Under <strong>Select API restrictions</strong>, tick only <strong>Geocoding API</strong> and <strong>Routes API</strong>, and confirm with <strong>OK</strong>.</li>
        <li>Create or save it, and keep the key.</li>
      </Do>
      <Shot src="key-apis" w={956} h={279} alt="An API key’s settings with two selected APIs: Geocoding API and Routes API">
        If one is missing from the list, it isn’t turned on yet: go back to “Turn on three APIs”.
      </Shot>
      <p class="meta">Restricted like this, the key can’t be used for other paid Google services if it ever leaks.</p>
    </>
  );
}

function Code() {
  return (
    <>
      <p>
        Now to a terminal, where you type commands. On a Mac, open <strong>Terminal</strong>; on Windows, open{' '}
        <strong>Command Prompt</strong> (the usual PowerShell may refuse <Kw>npm</Kw>).
      </p>
      <Do>
        <li>Go to the folder where Calendula should live and get <RepoLink href={REPO_URL}>the code</RepoLink>:<CopyBox code text={`git clone ${REPO_URL ?? '<link to the code>'}`} /></li>
        <li>Build the screens:<CopyBox code text="cd calendula/frontend" /><CopyBox code text="npm install" /><CopyBox code text="npm run build" /></li>
        <li>Prepare the rest:<CopyBox code text="cd ../backend" /><CopyBox code text="npm install" /></li>
      </Do>
      <p class="meta">
        One line at a time, each with Enter. If <Kw>git</Kw> isn’t installed, choose <strong>Code › Download ZIP</strong> on
        GitHub instead and unpack it; the folder is then called <Kw>calendula-master</Kw>. Keep the terminal open: the next
        steps go on in the same folder.
      </p>
    </>
  );
}

function Deploy({ s }: StepProps) {
  const host = hostOf(s.host);
  const workers = host.endsWith('.workers.dev');
  return (
    <>
      <p>This puts your Calendula online, on your Cloudflare account.</p>
      <Do>
        <li>
          Open the file <Kw>wrangler.toml</Kw> in the <Kw>backend</Kw> folder with any text editor. Replace the line that starts
          with <Kw>PUBLIC_ORIGIN</Kw>:
          <CopyBox code text={`PUBLIC_ORIGIN = "https://${address(s)}"`} />
        </li>
        <li>
          {workers ? <>Delete the line that starts with <Kw>routes</Kw>: it’s only for an own domain.</> : (
            <>
              Replace the line that starts with <Kw>routes</Kw>{!host && <> (with a workers.dev address, delete it instead)</>}:
              <CopyBox code text={`routes = [{ pattern = "${address(s)}", custom_domain = true }]`} />
            </>
          )}
        </li>
        <li>Sign in to Cloudflare. A browser page opens; allow it:<CopyBox code text="npx wrangler login" /></li>
        <li>And off it goes:<CopyBox code text="npx wrangler deploy" /></li>
      </Do>
      <p class="meta">
        Error about the cron trigger? Your account already uses the free plan’s 5. Delete the <Kw>[triggers]</Kw> part
        from <Kw>wrangler.toml</Kw> and deploy again: Calendula works without it.
      </p>
    </>
  );
}

function Secrets({ s }: StepProps) {
  const travel = has.travel(s.want);
  return (
    <>
      <p>Your Calendula is online but can’t do anything yet. Now it gets its keys, all from one file.</p>
      <Do>
        <li>Create the file, still in the <Kw>backend</Kw> folder:<CopyBox code text={keysCommand(travel)} /></li>
        <li>
          Open <Kw>secrets.backup.local</Kw> with a text editor and fill in the empty places, between the quotes:
          <dl class="help-defs setup-fill">
            <dt><Kw>GOOGLE_CLIENT_ID</Kw></dt><dd>from “Sign-in credentials”</dd>
            <dt><Kw>GOOGLE_CLIENT_SECRET</Kw></dt><dd>from the same place</dd>
            {travel && <><dt><Kw>GOOGLE_MAPS_API_KEY</Kw></dt><dd>from “A Maps key”</dd></>}
            <dt><Kw>ALLOWED_ACCOUNTS</Kw></dt><dd>your main account’s email: the only one that may sign in</dd>
            <dt><Kw>VAPID_SUBJECT</Kw></dt><dd>your email again, right after <Kw>mailto:</Kw></dd>
          </dl>
          Leave the other lines as they are. If the file was already there from an earlier try, keep it and add what’s missing.
        </li>
        <li>Send them to Cloudflare:<CopyBox code text="npx wrangler secret bulk secrets.backup.local" /></li>
      </Do>
      <p class="setup-keep">
        <Icon name="alert" size={15} />
        <span>
          <strong>Keep a private copy of this file</strong>, in a password manager for example. Without it, Calendula can’t
          read what it stored if you ever set it up again, and creates its invites and travel blocks a second time.
        </span>
      </p>
    </>
  );
}

const PROMPT_EXTRA: Record<Want, string> = {
  both: '',
  travel: 'I only want the travel blocks, not the event invites.',
  invites: 'I only want the event invites, not the travel blocks.',
};

function Claude({ s }: StepProps) {
  return (
    <>
      <p>Open Claude Code on your computer and paste this:</p>
      <CopyBox text={claudePrompt(PROMPT_EXTRA[s.want])} />
      <div class="help-two">
        <div>
          <h3>It asks you first</h3>
          <ul>
            {has.invites(s.want) && <li>Which Google account is main and which is the sender</li>}
            <li>Whether the Cloudflare account and the Google Cloud project are ready</li>
            <li>Whether it may work in Google Cloud, Calendar and Contacts in your Chrome</li>
            {has.travel(s.want) && <li>Your home address</li>}
            {has.invites(s.want) && <li>Which of the sender’s calendars you want</li>}
          </ul>
        </div>
        <div>
          <h3>You have to</h3>
          <ul>
            <li>Type passwords, passkeys and sign-in codes</li>
            <li>Accept terms and enter payment details</li>
            <li>Get past Google’s warning (next step)</li>
          </ul>
        </div>
      </div>
      <p class="meta">Its checklist: <RepoLink href={doc('SETUP-FOR-CLAUDE.md')}>SETUP-FOR-CLAUDE.md</RepoLink>.</p>
    </>
  );
}

function SignIn({ s }: StepProps) {
  const host = hostOf(s.host);
  const hand = s.how === 'hand';
  return (
    <>
      <p>
        {hand ? 'Calendula asks for your calendars when you connect your account. ' : 'When you connect your Google account, '}
        Google {hand ? 'then ' : ''}says it “hasn’t verified this app”. That’s expected: Google checks apps offered to the
        public, and yours is used by you alone.
      </p>
      <Do>
        {hand && <li>Open {host ? <Out href={`https://${host}`}>your Calendula</Out> : 'your address'} and sign in with your main account.</li>}
        {hand && <li>Go to <Mine s={s} to="/settings">Settings › Google accounts</Mine> and choose <strong>Connect</strong> for the main account.</li>}
        <li>On Google’s warning, choose <strong>Go to … (unsafe)</strong>. On some screens it’s under <strong>Advanced</strong>.</li>
        <li>Tick <strong>every box</strong> on the next screen: Calendula needs each one to read and write your calendars.</li>
      </Do>
      <Shot src="unverified-app" w={773} h={855} alt="Google’s warning “Google hasn’t verified this app”, with the link “Go to example.com (unsafe)” in a red box and a “Back to safety” button">
        Google’s warning, with your own address where this says example.com.
      </Shot>
    </>
  );
}

function Sender({ s }: StepProps) {
  return (
    <>
      <p>Calendula picks up every calendar the sender subscribes to. So first slow it down, then sort out which ones you want.</p>
      <Do>
        <li>In <Mine s={s} to="/settings/advanced">Settings › Advanced</Mine>, set <strong>Pace</strong> to about 3 an hour.</li>
        <li>
          In <Mine s={s} to="/settings">Settings › Google accounts</Mine>, choose <strong>Connect</strong> for the sender and pick
          the second account in Google’s list. The warning and the boxes come again; you stay signed in with your main one.
        </li>
        <li>On <Mine s={s} to="/sources">Sources</Mine>, delete the calendars you don’t want. They don’t come back by themselves.</li>
        <li>Set the pace back to 30.</li>
      </Do>
      <Shot src="app-accounts" w={1035} h={460} alt="Calendula’s Settings with both Google accounts, main and sender, connected">
        Settings › Google accounts, once both are connected.
      </Shot>
    </>
  );
}

function CalendarSettings({ s }: StepProps) {
  return (
    <>
      <p>{has.invites(s.want) ? 'Three small things' : 'Two small things'} in your <strong>main</strong> account keep your calendar calm.</p>
      <Do>
        <li>Open <Out href="https://calendar.google.com/calendar/r/settings">Google Calendar’s settings</Out> and turn <strong>on</strong> “Notify me only if I have responded Yes or Maybe”.</li>
        <li>A little further down, turn <strong>off</strong> “Show declined events”.</li>
        {has.invites(s.want) && <li>Add the sender’s email address to your <Out href="https://contacts.google.com/new">Google Contacts</Out>, so its invitations land in your calendar and not only in your inbox.</li>}
      </Do>
      <Shot src="calendar-settings" w={654} h={632} alt="Google Calendar’s settings: “Notify me only if I have responded Yes or Maybe” is ticked, “Show declined events” isn’t" />
    </>
  );
}

function Home({ s }: StepProps) {
  return (
    <>
      <p>Travel blocks start and end at home, so Calendula needs to know where that is. It’s stored encrypted.</p>
      <Do>
        <li>Enter it in <Mine s={s} to="/travel">Travel › Home and calendars</Mine>.</li>
        <li>Below it, choose which calendars get travel blocks.</li>
      </Do>
      <Shot src="app-home" w={1035} h={416} alt="Calendula’s Travel page with the home address and the calendars that get travel blocks" />
    </>
  );
}

function Done({ s }: StepProps) {
  return (
    <>
      <p>That’s it. Your Calendula looks after your calendar from here.</p>
      <ul>
        <li><Mine s={s} to="/overview">Overview</Mine> shows what it did, and tells you when it needs you.</li>
        {has.travel(s.want) && <li>The first <Feat kind="travel">travel blocks</Feat> appear for upcoming events that have a place.</li>}
        {has.invites(s.want) && <li>The first <Feat kind="invites">invites</Feat> arrive bit by bit. Answer Yes or Maybe to the ones you like.</li>}
        {s.want === 'invites' && <li>Switch travel blocks off in <Mine s={s} to="/travel">Travel</Mine>.</li>}
        {has.invites(s.want) && (
          <li>
            Leaving the sender’s account behind? A one-off <RepoLink href={REPO_URL && `${REPO_URL}/blob/master/scripts/migrate/README.md`}>script</RepoLink> copies
            its calendars to your main account.
          </li>
        )}
      </ul>
    </>
  );
}

const BODY: Record<StepId, (p: StepProps) => ComponentChildren> = {
  overview: Overview, accounts: Accounts, address: Address, project: Project, apis: Apis, consent: Consent, client: Client,
  maps: Maps, code: Code, deploy: Deploy, secrets: Secrets, claude: Claude, signin: SignIn, sender: Sender,
  calendar: CalendarSettings, home: Home, done: Done,
};

// ---- The page -------------------------------------------------------------------------------

const hashStep = () => (typeof location === 'undefined' ? '' : location.hash.slice(1));
const plain = (e: MouseEvent) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey;

export function Guide() {
  const [s, setS] = useState(() => forStep(loadSaved(), hashStep()));
  const [at, setAt] = useState(hashStep);
  const heading = useRef<HTMLHeadingElement>(null);
  const steps = stepsFor(s);
  const i = Math.max(0, steps.findIndex((x) => x.id === at));
  const step = steps[i]!;

  const set = (change: Partial<Saved>) => setS((was) => { const now = { ...was, ...change }; save(now); return now; });
  const go = (id: StepId) => {
    if (id === step.id) return;
    history.pushState(null, '', `${location.pathname}${location.search}#${id}`);
    setAt(id);
  };
  const target = i === 0 ? nextOpen(steps, s.done) : steps[i + 1];
  const next = () => {
    if (!target) return;
    if (i > 0 && !s.done.includes(step.id)) set({ done: [...s.done, step.id] });
    go(target.id);
  };
  const back = () => { if (i > 0) go(steps[i - 1]!.id); };

  useEffect(() => {
    const onUrl = () => setAt(hashStep());
    window.addEventListener('popstate', onUrl);
    return () => window.removeEventListener('popstate', onUrl);
  }, []);

  // A new step starts at its top, with the heading focused for screen readers and the keyboard.
  const shown = useRef(step.id);
  useEffect(() => {
    if (shown.current === step.id) return;
    shown.current = step.id;
    heading.current?.closest('.subpage, .public-main')?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step.id]);

  const keys = useRef({ next, back });
  keys.current = { next, back };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [role="dialog"]')) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); keys.current.next(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); keys.current.back(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const Body = BODY[step.id];
  const resuming = i === 0 && s.done.some((d) => steps.some((x) => x.id === d));
  return (
    <>
      <PageHeader title="Grow your own Calendula" />
      <div class="help-layout guide">
        <nav class="help-toc guide-rail" aria-label="Steps">
          {steps.map((x, n) => (
            <RailItem key={x.id} step={x} heading={!!x.part && x.part !== steps[n - 1]?.part} on={x.id === step.id}
              done={x.id !== 'overview' && s.done.includes(x.id)} go={go} />
          ))}
        </nav>

        <article class="card guide-card">
          <header class="guide-head">
            <StepIcon step={step} />
            <h2 ref={heading} tabIndex={-1}>{i === 0 ? 'Sow your own!' : step.title}</h2>
            {step.id !== 'done' && <Mark size={46} view="front" class="guide-mark" />}
          </header>
          <progress class="guide-bar" value={i} max={steps.length - 1} aria-label={`Step ${i + 1} of ${steps.length}`} />
          <section class="help-section guide-step" key={step.id}>
            <Body s={s} set={set} />
          </section>
          <footer class="guide-foot">
            {i > 0 && <Tooltip text={steps[i - 1]!.title} shortcut="←"><Button variant="ghost" icon="chevron-left" onClick={back}>Back</Button></Tooltip>}
            <span class="guide-count">{i > 0 && `${i} of ${steps.length - 1}`}</span>
            {target && i < steps.length - 1 && (
              <Tooltip text={target.title} shortcut="→">
                <Button variant="primary" class="guide-next" onClick={next}>
                  {i > 0 ? 'Next' : resuming ? 'Continue' : 'Let’s go'}<Icon name="chevron-right" size={14} strokeWidth={2} />
                </Button>
              </Tooltip>
            )}
          </footer>
        </article>
      </div>
    </>
  );
}

/** How far the plant is: dig, sow, water, sprout, bloom. */
function StepIcon({ step }: { step: Step }) {
  return <span class="guide-icon" aria-hidden="true">{step.grows === 'bloom' ? <Mark size={40} view="front" /> : <Icon name={GROWTH[step.grows]} size={34} strokeWidth={1.5} />}</span>;
}
const GROWTH: Record<Exclude<Step['grows'], 'bloom'>, IconName> = {
  packet: 'flower', dig: 'shovel', sow: 'seeds', water: 'watering-can', sprout: 'sprout-soil',
};

function RailItem({ step, heading, on, done, go }: { step: Step; heading: boolean; on: boolean; done: boolean; go: (id: StepId) => void }) {
  return (
    <>
      {heading && <span class="help-toc-title">{step.part}</span>}
      <a href={`#${step.id}`} class={cx('guide-link', on && 'is-on', done && 'is-done')} aria-current={on ? 'step' : undefined}
        onClick={(e) => { if (!plain(e)) return; e.preventDefault(); go(step.id); }}>
        <span class="guide-tick">{done && <Icon name="check" size={11} strokeWidth={3} />}</span>
        {step.title}{done && <span class="sr-only"> (done)</span>}
      </a>
    </>
  );
}
