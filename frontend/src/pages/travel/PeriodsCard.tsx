/**
 * Trips & pauses (UI-SPEC 2.6): one list, past ones folded. A trip moves "home" to a
 * temporary address for some days; a pause makes no travel blocks. Add and edit in place;
 * delete at once with Undo (soft delete + POST /periods/:id/restore).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { offerUndo } from '../../components/Snackbar';
import { Button, Card, Chip, EmptyState, IconButton, InlineError, Skeleton, TextField } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { errorText } from '../../wording';
import { checkDraft, draftOf, periodFieldText, periodName, rangeText, splitPeriods, todayPlain, whenOf, type PeriodDraft } from './periods';

type Editing = { id: string | null; kind: 'trip' | 'pause' } | null;

export function PeriodsCard() {
  const res = useResource(() => api.periods());
  const [editing, setEditing] = useState<Editing>(null);
  const [showPast, setShowPast] = useState(false);
  const [rowError, setRowError] = useState<{ id: string; error: unknown } | null>(null);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  const today = todayPlain();
  const { active, past } = splitPeriods(res.data?.periods ?? [], today);

  const put = (p: T.Period) => res.set((d) => ({ periods: [...(d?.periods ?? []).filter((x) => x.id !== p.id), p] }));

  const remove = async (p: T.Period) => {
    if (deleting.has(p.id)) return;
    setRowError(null);
    setDeleting((d) => new Set(d).add(p.id));
    try {
      await api.deletePeriod(p.id);
      res.set((d) => ({ periods: (d?.periods ?? []).filter((x) => x.id !== p.id) }));
      offerUndo({
        text: `Deleted ${p.kind === 'trip' ? 'time away' : 'pause'} “${periodName(p)}”`,
        undo: async () => put(await api.restorePeriod(p.id)),
      });
    } catch (error) {
      setRowError({ id: p.id, error });
    } finally {
      setDeleting((d) => { const n = new Set(d); n.delete(p.id); return n; });
    }
  };

  const add = (kind: 'trip' | 'pause') => { setRowError(null); setEditing({ id: null, kind }); };

  const row = (p: T.Period) => editing?.id === p.id ? (
    <PeriodForm key={p.id} period={p} kind={p.kind} today={today} onCancel={() => setEditing(null)} onSaved={(n) => { put(n); setEditing(null); }} />
  ) : (
    <PeriodRow key={p.id} p={p} today={today} deleting={deleting.has(p.id)} error={rowError?.id === p.id ? rowError.error : null}
      onEdit={() => { if (deleting.has(p.id)) return; setRowError(null); setEditing({ id: p.id, kind: p.kind }); }} onDelete={() => void remove(p)} />
  );

  return (
    <Card
      title="Away & pauses"
      class="periods-card"
      actions={(
        <>
          <Button size="sm" variant="tinted" icon="map-pin" onClick={() => add('trip')} disabled={!res.data}>Add time away</Button>
          <Button size="sm" variant="outline" icon="circle-pause" onClick={() => add('pause')} disabled={!res.data}>Add pause</Button>
        </>
      )}
    >
      {editing?.id === null && (
        <PeriodForm key={`new-${editing.kind}`} period={null} kind={editing.kind} today={today} onCancel={() => setEditing(null)} onSaved={(n) => { put(n); setEditing(null); }} />
      )}
      {res.loading ? (
        <>{[0, 1].map((i) => <div class="period-row" key={i}><Skeleton h="icon" w="xs" /><div class="period-text"><Skeleton w="md" /><Skeleton w="lg" /></div></div>)}</>
      ) : res.error && !res.data ? (
        <InlineError error={res.error} onRetry={() => void res.reload()} />
      ) : active.length === 0 && past.length === 0 && !editing ? (
        <EmptyState icon="map-pin" title="No time away or pauses">Time away uses another address as home for some days; a pause makes no travel blocks.</EmptyState>
      ) : (
        <>
          {active.map(row)}
          {active.length === 0 && past.length > 0 && !editing && <EmptyState icon="map-pin" title="Nothing coming up" />}
          {past.length > 0 && (
            <button type="button" class="past-toggle" aria-expanded={showPast} onClick={() => setShowPast(!showPast)}>
              <Icon name={showPast ? 'chevron-up' : 'chevron-down'} size={14} />
              {showPast ? 'Hide past' : `Past (${past.length})`}
            </button>
          )}
          {showPast && past.map(row)}
        </>
      )}
    </Card>
  );
}

function PeriodRow({ p, today, deleting, error, onEdit, onDelete }: {
  p: T.Period; today: string; deleting: boolean; error: unknown; onEdit: () => void; onDelete: () => void;
}) {
  const when = whenOf(p, today);
  const range = rangeText(p, today);
  const meta = p.kind === 'trip' ? [range, p.label ? p.address : null].filter(Boolean).join(' · ') : `${range} · no travel blocks`;
  return (
    <div class={`period-row${when === 'past' ? ' is-past' : ''}`}>
      <span class="period-icon"><Icon name={p.kind === 'trip' ? 'map-pin' : 'circle-pause'} size={14} strokeWidth={1.9} /></span>
      <div class="period-text">
        <span class="period-name">{periodName(p)}{when === 'now' && <Chip>Now</Chip>}</span>
        <span class="meta">{meta}</span>
      </div>
      <div class="period-actions">
        <IconButton icon="pencil" label={`Edit ${periodName(p)}`} onClick={onEdit} />
        {deleting ? <span class="icon-btn"><Icon name="loader" size={16} class="spin" /></span>
          : <IconButton icon="trash" label={`Delete ${periodName(p)}`} onClick={onDelete} />}
      </div>
      {error ? <InlineError error={error} /> : null}
    </div>
  );
}

function PeriodForm({ period, kind, today, onCancel, onSaved }: {
  period: T.Period | null; kind: 'trip' | 'pause'; today: string; onCancel: () => void; onSaved: (p: T.Period) => void;
}) {
  const [d, setD] = useState<PeriodDraft>(() => draftOf(period, kind, today));
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [times, setTimes] = useState(!!(period?.start_time || period?.end_time));
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // Keyboard-first: the form opens with its first field focused.
  useEffect(() => { formRef.current?.querySelector('input')?.focus(); }, []);

  const set = (k: keyof PeriodDraft) => (v: string) => { setD((x) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };

  const submitting = useRef(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (submitting.current) return; // a double click sends one request
    setFormError(null);
    const checked = checkDraft(times ? d : { ...d, start_time: '', end_time: '' });
    if ('field' in checked) { setErrors({ [checked.field]: periodFieldText(checked.field) }); return; }
    submitting.current = true;
    setSaving(true);
    try {
      onSaved(period ? await api.patchPeriod(period.id, checked.input) : await api.addPeriod(checked.input));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid' && err.field && err.field !== 'body') setErrors({ [err.field]: periodFieldText(err.field, err.params) });
      else if (err instanceof ApiError && err.code === 'invalid') setFormError(periodFieldText('body', err.params));
      else setFormError(errorText(err));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const noun = kind === 'trip' ? 'time away' : 'pause';
  return (
    <form ref={formRef} class="period-form" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
      <div class="period-form-title">
        <Icon name={kind === 'trip' ? 'map-pin' : 'circle-pause'} size={14} strokeWidth={1.9} />
        {period ? `Edit ${noun}` : `New ${noun}`}
      </div>
      <div class="period-fields">
        <TextField type="date" label="First day" value={d.start_date} onChange={set('start_date')} error={errors.start_date} class="f-date" />
        <TextField type="date" label="Last day" value={d.end_date} onChange={set('end_date')} error={errors.end_date} hint="Included" class="f-date" />
        {kind === 'trip' && (
          <TextField label="Address while away" value={d.address} onChange={set('address')} error={errors.address} autoComplete="off"
            placeholder="Hotel, friend’s place…" hint="Used as home for these days" class="f-wide" />
        )}
        <TextField label="Name (optional)" value={d.label} onChange={set('label')} error={errors.label} placeholder={kind === 'trip' ? 'Hamburg' : 'Holiday'} class="f-label" />
      </div>
      {times ? (
        <div class="period-fields">
          <TextField type="time" label="Starts at" value={d.start_time} onChange={set('start_time')} error={errors.start_time} hint="On the first day; empty = all day" class="f-date" />
          <TextField type="time" label="Ends at" value={d.end_time} onChange={set('end_time')} error={errors.end_time} hint="On the last day; empty = all day" class="f-date" />
          <button type="button" class="card-link times-toggle" onClick={() => { setTimes(false); setD((x) => ({ ...x, start_time: '', end_time: '' })); }}>Whole days instead</button>
        </div>
      ) : null}
      {formError && <InlineError>{formError}</InlineError>}
      <div class="period-form-actions">
        <Button type="submit" variant="primary" pending={saving}>{period ? 'Save' : `Add ${noun}`}</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        {!times && <button type="button" class="card-link times-toggle" onClick={() => setTimes(true)}>Set start and end times</button>}
      </div>
    </form>
  );
}
