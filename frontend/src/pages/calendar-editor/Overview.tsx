/** Beside the week while you look: a small calendar to jump with, today, and the clicked event. Also as a small window of its own. */
import { Icon } from '../../components/icons';
import { IconButton } from '../../components/ui';
import { cx } from '../../lib/cx';
import { Details } from './Card';
import { colourOf } from './colours';
import { addMonths, byTime, clock, dateOf, DAY_NAMES, dayText, endDay, inStrip, minuteOf, monthName, monthOf, nameOf, pageOf, weekday } from './model';
import { popOut } from './popout';
import * as store from './store';
import { S } from './store';

const WEEKS = [0, 1, 2, 3, 4, 5]; // always six, so nothing below moves from month to month

function SmallCalendar({ popped }: { popped: boolean }) {
  store.tick.value;
  const first = pageOf(S.month);
  const closed = S.prefs.small_closed === true;
  const today = store.today();
  const [month, year] = monthName(S.month).split(' ');
  return (
    <section class="cw-mini" aria-label="Small calendar">
      <header>
        <button type="button" class="cw-fold" aria-expanded={!closed} title={closed ? 'Show the small calendar' : 'Fold the small calendar away'} onClick={() => store.savePrefs({ small_closed: !closed })}>
          <Icon name={closed ? 'chevron-right' : 'chevron-down'} size={14} /><h2>{month} <span>{year}</span></h2>
        </button>
        {!closed && <><IconButton icon="chevron-left" label="Month before" onClick={() => store.goMonth(addMonths(S.month, -1))} />
        <IconButton icon="chevron-right" label="Month after" onClick={() => store.goMonth(addMonths(S.month, 1))} /></>}
        {!popped && <IconButton icon="pop-out" label="Open as a small window" onClick={() => void popOut()} />}
      </header>
      {!closed && <div class="cw-mini-row" aria-hidden="true">{DAY_NAMES.map((n) => <span key={n}>{n}</span>)}</div>}
      {!closed && WEEKS.map((w) => (
        <div key={w} class={cx('cw-mini-row', S.view === 'week' && !S.query && first + w * 7 === S.week && 'is-shown', S.week <= today && today < S.week + 7 && 'is-now')}>
          {DAY_NAMES.map((n, i) => {
            const d = first + w * 7 + i;
            return (
              <button type="button" key={n} class={cx(monthOf(d) !== S.month && 'is-out', d === today && 'is-today', d === S.mark && S.view === 'week' && 'is-marked')} aria-label={dayText(d)} onClick={() => store.markDay(d, false)}>
                <b>{dateOf(d).getUTCDate()}</b>
              </button>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/** One day's events: today's, and those of the day you clicked. */
function Day({ day: t }: { day: number }) {
  store.tick.value;
  const today = store.today();
  const now = minuteOf(Date.now());
  const l = store.all().filter((e) => e.day <= t && endDay(e) > t && !e.nd && e.answer !== 'no' && store.lookOf(e) !== 'hidden').sort(byTime);
  return (
    <div class="cw-below cw-today">
      <h2>{t === today ? 'Today' : DAY_NAMES[weekday(t)]} <span>{t === today ? dayText(t) : dayText(t).slice(4)}</span></h2>
      {l.map((e) => {
        const over = !inStrip(e) && e.day * 1440 + e.start + e.len <= today * 1440 + now;
        return (
          <button type="button" key={e.uid} class={cx(over && 'is-over')} onClick={() => { const { mark } = S; store.goDay(t); S.mark = mark; S.anchor = e.uid; store.pick([e.uid]); }}>
            <i class="cw-dot" style={{ '--c': colourOf(e) }} /><small>{inStrip(e) ? 'all day' : clock(e.start)}</small><span>{nameOf(e)}</span>
          </button>
        );
      })}
      {l.length === 0 && <p class="cw-dim">{store.dayRead(t) ? 'Nothing planned.' : (t === today ? S.todayFailed : !!S.loadError) ? 'Couldn’t be read.' : 'Loading…'}</p>}
    </div>
  );
}

export function Overview({ popped = false }: { popped?: boolean }) {
  store.tick.value;
  const e = S.sel.size === 1 ? S.events.get([...S.sel][0]!) : undefined;
  return (
    <div class="cw-over">
      <SmallCalendar popped={popped} />
      <Day day={store.today()} />
      {S.mark !== null && S.mark !== store.today() && <Day day={S.mark} />}
      {e && !e.gone && <div class="cw-below cw-picked"><Details e={e} /></div>}
    </div>
  );
}
