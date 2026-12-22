/**
 * Coming up (GET /travel/upcoming): the next 14 days' events with their travel blocks, as of
 * the last run, each with Auto / One way / Skip (PUT …/:key/override). The stored choice shows
 * at once; the blocks change once the replan has run (polled while `pending`). Undo puts the
 * previous choice back. Titles stay in memory: nothing here is persisted.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import { hasPending, poll, type PollHandle } from '../../api/poll';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { offerUndo } from '../../components/Snackbar';
import { Card, Chip, EmptyState, InlineError, PendingNote, Segmented, Skeleton, Tooltip } from '../../components/ui';
import { cx } from '../../lib/cx';
import { useResource } from '../../lib/resource';
import { hhmm, whenPast } from '../../lib/time';
import { errorText } from '../../wording';
import { HelpQ } from './helpLink';
import { blockParts, CATEGORY_ICON, CATEGORY_NAME, displayTitle, effective, groupByDay, modeLabel, MODES, MODES_TIP } from './upcoming';

/** Rows shown before "Show all". */
const FIRST = 8;

export function UpcomingCard({ travelBusy }: { travelBusy: boolean }) {
  const res = useResource(() => api.upcoming());
  const [saving, setSaving] = useState<Record<string, T.OverrideMode>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Events whose choice changed and whose blocks wait for the replan. */
  const [updating, setUpdating] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);
  const polling = useRef<PollHandle<T.Upcoming> | null>(null);
  const d = res.data;

  // While the backend replans, poll; once it's done the blocks are current again.
  useEffect(() => {
    if (!d?.pending || polling.current) return;
    const h = poll(() => api.upcoming(), hasPending, { maxMs: 5 * 60_000, onUpdate: (v) => res.set(v as T.Upcoming) });
    polling.current = h;
    void h.done.then(() => { if (polling.current === h) polling.current = null; setUpdating(new Set()); });
  }, [!!d?.pending]);
  useEffect(() => () => polling.current?.cancel(), []);

  // A travel setting changed and its replan finished: the list is stale.
  const wasBusy = useRef(travelBusy);
  useEffect(() => {
    if (wasBusy.current && !travelBusy) void res.reload();
    wasBusy.current = travelBusy;
  }, [travelBusy]);

  /** Stores a choice; throws when the backend refuses (Undo shows that). */
  const put = async (key: string, mode: T.OverrideMode) => {
    const r = await api.setOverride(key, mode);
    res.set((x) => x && { ...x, pending: r.pending ?? x.pending, events: x.events.map((e) => (e.key === r.key ? { ...e, override: r.override } : e)) });
    if (r.pending) setUpdating((u) => new Set(u).add(key));
  };

  const choose = async (e: T.UpcomingEvent, mode: T.OverrideMode) => {
    const prev = e.override;
    setSaving((s) => ({ ...s, [e.key]: mode }));
    setErrors(({ [e.key]: _, ...rest }) => rest);
    try {
      await put(e.key, mode);
      offerUndo({ text: `${modeLabel(mode)} for “${e.title}”`, undo: () => put(e.key, prev) });
    } catch (err) {
      const gone = err instanceof ApiError && err.code === 'not_found';
      setErrors((x) => ({ ...x, [e.key]: gone ? 'This event isn’t in the list any more.' : errorText(err) }));
      if (gone) void res.reload();
    } finally {
      setSaving(({ [e.key]: _, ...rest }) => rest);
    }
  };

  const head = d ? (
    <span class="meta up-asof">
      {d.pending ? <PendingNote>Updating blocks</PendingNote> : d.last_run_at ? `As of ${whenPast(d.last_run_at)}` : null}
    </span>
  ) : null;

  const events = d?.events ?? [];
  const shown = all ? events : events.slice(0, FIRST);
  return (
    <Card title="Coming up" class="upcoming-card" actions={<>{head}<HelpQ section="your-choice" text={MODES_TIP} wide /></>}>
      {res.loading ? (
        <>{[0, 1, 2].map((i) => <div class="up-row" key={i}><Skeleton w="sm" /><div class="up-main"><Skeleton w="md" /><Skeleton w="lg" /></div></div>)}</>
      ) : res.error && !d ? (
        <InlineError error={res.error} onRetry={() => void res.reload()} />
      ) : events.length === 0 ? (
        <EmptyState icon="calendar" title={d?.last_run_at ? 'Nothing coming up' : 'Not planned yet'}>
          {d?.last_run_at ? 'No events with a place in the next 14 days.' : 'Events with a place show here after the first run.'}
        </EmptyState>
      ) : (
        <>
          {groupByDay(shown).map((g) => (
            <div class="up-day" key={g.label} role="group" aria-label={g.label}>
              <div class="up-day-label">{g.label}</div>
              {g.events.map((e) => (
                <UpcomingRow key={e.key} e={e} saving={saving[e.key]} updating={updating.has(e.key) && !!d?.pending}
                  error={errors[e.key]} onChoose={(m) => void choose(e, m)} />
              ))}
            </div>
          ))}
          {events.length > FIRST && (
            <button type="button" class="past-toggle" aria-expanded={all} onClick={() => setAll(!all)}>
              <Icon name={all ? 'chevron-up' : 'chevron-down'} size={14} />
              {all ? 'Show fewer' : `Show all (${events.length})`}
            </button>
          )}
        </>
      )}
    </Card>
  );
}

function UpcomingRow({ e, saving, updating, error, onChoose }: {
  e: T.UpcomingEvent; saving?: T.OverrideMode; updating: boolean; error?: string; onChoose: (m: T.OverrideMode) => void;
}) {
  const eff = effective(e);
  const parts = blockParts(e);
  return (
    <div class={cx('up-row', eff.mode === 'skip' && 'is-skipped')}>
      <span class="up-time num"><span>{hhmm(Date.parse(e.start))}</span><span class="up-end"><span class="up-dash">–</span>{hhmm(Date.parse(e.end))}</span></span>
      <div class="up-main">
        <span class="up-title">
          {e.category && (
            <Tooltip text={`${CATEGORY_NAME[e.category]}: a trip`} class="up-cat">
              <Icon name={CATEGORY_ICON[e.category]} size={14} label={CATEGORY_NAME[e.category]} />
            </Tooltip>
          )}
          <span class="up-title-text">{displayTitle(e)}</span>
          {e.maybe && <Chip tone="neutral">Maybe</Chip>}
          {e.work && (
            <Tooltip text={e.at_work_address ? 'A work event, at your work address' : 'A work event, at its own place'}>
              <Chip tone="neutral">Work</Chip>
            </Tooltip>
          )}
        </span>
        <span class="meta up-blocks">
          {updating ? <PendingNote>Updating blocks</PendingNote> : (
            <>
              {parts.map((p, i) => <span key={i} class={cx('up-part', p.kind === 'none' && 'is-none')}>{p.text}</span>)}
              {eff.from === 'notes' && <span class="up-part is-none">set in the notes</span>}
            </>
          )}
        </span>
        {error && <InlineError>{error}</InlineError>}
      </div>
      <Segmented class="up-modes" label={`Travel blocks for ${e.title}`} value={saving ?? e.override} pending={!!saving}
        options={MODES.map((m) => ({ id: m.id, label: m.label }))} onChange={onChoose} />
    </div>
  );
}
