/**
 * Which steps the guide shows for what someone wants, and what it remembers in this browser
 * (Guide.tsx has the steps' contents). Pure apart from load and save.
 */
export type Want = 'both' | 'travel' | 'invites';
export type How = 'claude' | 'hand';
export type StepId = 'overview' | 'accounts' | 'address' | 'project' | 'apis' | 'consent' | 'client' | 'maps'
  | 'code' | 'deploy' | 'secrets' | 'claude' | 'signin' | 'sender' | 'calendar' | 'home' | 'done';

export interface Choices { want: Want; how: How }
export interface Saved extends Choices {
  /** The address Calendula will live at, as typed. */
  host: string;
  /** Steps left with Next. */
  done: StepId[];
}

export interface Step { id: StepId; title: string; /** The heading above it in the list of steps. */ part?: string; /** Its picture: how far the plant is. */ grows: 'packet' | 'dig' | 'sow' | 'water' | 'sprout' | 'bloom' }

const READY = 'Get ready';
const GOOGLE = 'Google Cloud';
const ONLINE = 'Put it online';
const CONNECT = 'Connect';

export function stepsFor({ want, how }: Choices): Step[] {
  const travel = want !== 'invites';
  const invites = want !== 'travel';
  if (how === 'claude') {
    return [
      { id: 'overview', title: 'Overview', grows: 'packet' },
      { id: 'accounts', title: 'Setup: Account & Computer', grows: 'dig' },
      { id: 'project', title: 'A Google Cloud project', grows: 'sow' },
      { id: 'claude', title: 'Hand over to Claude', grows: 'water' },
      { id: 'signin', title: 'Google’s warning', grows: 'sprout' },
      { id: 'done', title: 'In bloom', grows: 'bloom' },
    ];
  }
  const steps: Array<Step | false> = [
    { id: 'overview', title: 'Overview', grows: 'packet' },
    { id: 'accounts', title: 'Setup: Account & Computer', part: READY, grows: 'dig' },
    { id: 'address', title: 'Pick an address', part: READY, grows: 'dig' },
    { id: 'project', title: 'Create a project', part: GOOGLE, grows: 'sow' },
    { id: 'apis', title: travel ? 'Turn on three APIs' : 'Turn on the Calendar API', part: GOOGLE, grows: 'sow' },
    { id: 'consent', title: 'The sign-in screen', part: GOOGLE, grows: 'sow' },
    { id: 'client', title: 'Sign-in credentials', part: GOOGLE, grows: 'sow' },
    travel && { id: 'maps', title: 'A Maps key', part: GOOGLE, grows: 'sow' },
    { id: 'code', title: 'Get the code', part: ONLINE, grows: 'water' },
    { id: 'deploy', title: 'Deploy it', part: ONLINE, grows: 'water' },
    { id: 'secrets', title: 'Hand it the keys', part: ONLINE, grows: 'water' },
    { id: 'signin', title: 'Sign in', part: CONNECT, grows: 'sprout' },
    invites && { id: 'sender', title: 'Connect the sender', part: CONNECT, grows: 'sprout' },
    { id: 'calendar', title: 'Google Calendar settings', part: CONNECT, grows: 'sprout' },
    travel && { id: 'home', title: 'Your home address', part: CONNECT, grows: 'sprout' },
    { id: 'done', title: 'In bloom', grows: 'bloom' },
  ];
  return steps.filter((s): s is Step => !!s);
}

/** 'https://Calendula.example.com/' → 'calendula.example.com'; '' when it isn't a host name (yet). */
export function hostOf(typed: string): string {
  const host = typed.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) ? host : '';
}

/** Where Overview's button leads: the first step not done yet. */
export const nextOpen = (steps: Step[], done: StepId[]): Step => steps.find((s) => s.id !== 'overview' && !done.includes(s.id)) ?? steps[steps.length - 1]!;

/** Steps whose content grows with a second automation: done for one of them isn't done for the other. */
const GROWS: StepId[] = ['accounts', 'project', 'apis', 'secrets', 'claude', 'calendar', 'done'];
/** What stays done when someone wants something else. */
export const doneAfter = (s: Saved, want: Want): StepId[] => (want === s.want || s.want === 'both' ? s.done : s.done.filter((d) => !GROWS.includes(d)));

/** A link to a step (/setup#client) opens it even if the choices so far leave it out. */
export function forStep(s: Saved, id: string): Saved {
  const shows = (c: Choices) => stepsFor(c).some((x) => x.id === id);
  if (!id || shows(s)) return s;
  const wider = [{ want: s.want, how: 'hand' }, { want: 'both', how: 'hand' }, { want: 'both', how: 'claude' }] as Choices[];
  const fits = wider.find(shows);
  return fits ? { ...s, ...fits } : s;
}

const KEY = 'calendula.setup';
const FRESH: Saved = { want: 'both', how: 'claude', host: '', done: [] };

/** What an earlier visit left, with anything unreadable replaced by the default. */
export function parseSaved(raw: string | null): Saved {
  try {
    const s = JSON.parse(raw ?? '{}') as Partial<Saved> | null;
    return {
      want: s?.want === 'travel' || s?.want === 'invites' ? s.want : FRESH.want,
      how: s?.how === 'hand' ? 'hand' : FRESH.how,
      host: typeof s?.host === 'string' ? s.host : '',
      done: Array.isArray(s?.done) ? s.done.filter((d) => typeof d === 'string') : [],
    };
  } catch { return { ...FRESH, done: [] }; }
}
export function loadSaved(): Saved {
  try { return parseSaved(localStorage.getItem(KEY)); } catch { return parseSaved(null); }
}
export function save(s: Saved): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* it's only remembered for this visit */ }
}
