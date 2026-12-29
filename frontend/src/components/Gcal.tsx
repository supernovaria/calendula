/**
 * A small picture of Google Calendar (day columns, hour lines, events), for showing what Calendula
 * puts there: the landing page's cards and the demo's "Before and after". An illustration, not data:
 * it reads nothing from the API. Positions are set as custom properties from script (the CSP
 * forbids style="…"), see pages/travel/cssvars.ts.
 */
import { useCssVars } from '../pages/travel/cssvars';
import { cx } from '../lib/cx';
import './gcal.css';

export type GcalKind =
  /** An event you're going to (accepted invitation or your own). */
  | 'yes'
  /** An invitation you haven't answered: outlined, as Google shows it. */
  | 'invite'
  /** Answered Maybe: striped. */
  | 'maybe'
  /** A travel block. */
  | 'travel'
  /** A travel block for a Maybe event: dashed. */
  | 'travel-maybe'
  /** An event from a subscribed feed (the "without Calendula" picture). */
  | 'feed';

export interface GcalEvent {
  /** Column, from 0. */
  day: number;
  /** Hours as decimals: 18.5 = 18:30. */
  start: number;
  end: number;
  title: string;
  sub?: string;
  kind: GcalKind;
  /** A numbered marker on the event's corner. */
  tag?: string;
  /** Overlapping feed events: how far in from the left, as a share of the column (0–1). */
  inset?: number;
}

export function Gcal({ days, from, to, events, class: cls, label }: {
  days: string[];
  from: number;
  to: number;
  events: GcalEvent[];
  class?: string;
  /** What the picture shows, for screen readers; empty when a parent describes it. */
  label: string;
}) {
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const ref = useCssVars<HTMLDivElement>({ '--gc-cols': String(days.length), '--gc-rows': String(to - from) });
  return (
    <div class={cx('gcal', cls)} ref={ref} role={label ? 'img' : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : 'true'}>
      <div class="gcal-head" aria-hidden="true">
        <span />
        {days.map((d) => <span key={d}>{d}</span>)}
      </div>
      <div class="gcal-body" aria-hidden="true">
        <div class="gcal-hours">
          {hours.map((h, i) => <span key={h}>{i === 0 ? '' : `${String(h).padStart(2, '0')}:00`}</span>)}
        </div>
        <div class="gcal-grid">
          {hours.map((h) => <span key={h} class="gcal-line" />)}
          {days.map((d, i) => <span key={d} class={cx('gcal-col', i === 0 && 'is-first')} />)}
          {events.map((e, i) => <Ev key={i} e={e} from={from} to={to} cols={days.length} />)}
        </div>
      </div>
    </div>
  );
}

function Ev({ e, from, to, cols }: { e: GcalEvent; from: number; to: number; cols: number }) {
  const span = to - from;
  const inset = e.inset ?? 0;
  const ref = useCssVars<HTMLDivElement>({
    '--top': `${((e.start - from) / span) * 100}%`,
    '--height': `${((e.end - e.start) / span) * 100}%`,
    '--left': `${((e.day + inset) / cols) * 100}%`,
    '--width': `${((1 - inset) / cols) * 100}%`,
  });
  const short = e.end - e.start < 0.6;
  return (
    <div ref={ref} class={cx('gcal-ev', `is-${e.kind}`, short && 'is-short')}>
      <span class="gcal-title">{e.title}</span>
      {e.sub && <span class="gcal-sub">{e.sub}</span>}
      {e.tag && <span class="gcal-tag">{e.tag}</span>}
    </div>
  );
}

/** An answer as Google Calendar shows it on an invitation (Yes, No): a small pill, in running text. */
export const Answer = ({ children }: { children: string }) => <span class="gc-answer">{children}</span>;
