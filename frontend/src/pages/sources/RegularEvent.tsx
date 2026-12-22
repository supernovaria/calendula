/**
 * Regular events (UI-SPEC 2.4): a small create-only form. It makes one recurring event in
 * the sender's Optional calendar (POST /regular-events); changes happen in Google Calendar.
 */
import { useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import { AppLink } from '../../components/Page';
import { Icon } from '../../components/icons';
import { Button, InlineError, Segmented, Slider, Switch, TextField } from '../../components/ui';
import { buildRegularRequest, durationText, nthWeekday, repeatSentence, validateRegular, ymd, type RegularDraft, type RegularErrors, type RepeatKind } from './logic';
import { ExternalLink } from './parts';

const GOOGLE_CALENDAR = 'https://calendar.google.com/calendar/r';

function freshDraft(): RegularDraft {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return { title: '', place: '', firstDate: ymd(d.getTime()), startTime: '20:00', durationMinutes: 180, repeat: 'weekly', everyN: 2, hasEnd: false, endDate: '' };
}

/** Field names in the backend's 400 answers → the form's fields. */
const FIELD_MAP: Record<string, keyof RegularErrors> = {
  title: 'title', place: 'place', first_date: 'first_date', start_time: 'start_time', duration_minutes: 'duration_minutes',
  repeat: 'repeat', 'repeat.kind': 'repeat', 'repeat.n': 'repeat', end_date: 'end_date',
};

export function RegularEventForm({ onDone }: { onDone?: () => void }) {
  const [d, setD] = useState<RegularDraft>(freshDraft);
  const [shown, setShown] = useState<RegularErrors>({});
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [senderMissing, setSenderMissing] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const patch = (p: Partial<RegularDraft>) => {
    const next = { ...d, ...p };
    setD(next);
    if (tried) setShown(validateRegular(next));
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    setTried(true);
    const errs = validateRegular(d);
    setShown(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setError(null);
    setSenderMissing(false);
    try {
      await api.addRegularEvent(buildRegularRequest(d));
      setCreated(repeatSentence(d));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid' && err.field === 'sender') setSenderMissing(true);
      else if (err instanceof ApiError && err.code === 'invalid' && err.field && FIELD_MAP[err.field]) {
        setShown({ [FIELD_MAP[err.field]!]: 'Not accepted. Check this value.' });
      } else setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <div class="regular-done">
        <span class="done-tick"><Icon name="check" size={13} strokeWidth={3} /></span>
        <div class="regular-done-text">
          <p class="strong">“{d.title.trim()}” is being created in your Optional calendar.</p>
          <p class="meta">{created} It shows up with the other events once Google has it. To change, pause or delete it later, use Google Calendar.</p>
          <div class="regular-done-actions">
            <ExternalLink href={GOOGLE_CALENDAR}>Open Google Calendar</ExternalLink>
            <Button size="sm" variant="ghost" icon="plus" onClick={() => { setD(freshDraft()); setCreated(null); setTried(false); setShown({}); }}>Add another</Button>
            {onDone && <Button size="sm" variant="ghost" onClick={onDone}>Close</Button>}
          </div>
        </div>
      </div>
    );
  }

  const nw = nthWeekday(d.firstDate);
  const repeatOptions: Array<{ id: RepeatKind; label: string }> = [
    { id: 'weekly', label: 'Weekly' },
    { id: 'every_n_weeks', label: 'Every few weeks' },
    { id: 'monthly_nth_weekday', label: nw ? `Monthly, ${nw.nth} ${nw.weekday.slice(0, 3)}` : 'Monthly' },
  ];
  const sentence = repeatSentence(d);

  return (
    <form class="regular-form" onSubmit={submit} noValidate>
      <div class="form-grid">
        <TextField class="span-2" label="Title" value={d.title} onChange={(v) => patch({ title: v })} error={shown.title} placeholder="Bar night" />
        <TextField class="span-2" label="Place (optional)" value={d.place} onChange={(v) => patch({ place: v })} error={shown.place} placeholder="Address or venue" />
        <TextField label="First date" type="date" value={d.firstDate} onChange={(v) => patch({ firstDate: v })} error={shown.first_date} />
        <TextField label="Starts at" type="time" value={d.startTime} onChange={(v) => patch({ startTime: v })} error={shown.start_time} />
        <div class="span-2 field">
          <Slider label={`Duration · ${durationText(d.durationMinutes)}`} value={d.durationMinutes} min={15} max={1440} step={15} unit="min"
            onChange={(v) => patch({ durationMinutes: v })} />
          <span class="field-msg is-error">{shown.duration_minutes ?? ''}</span>
        </div>
        <div class="span-2 field">
          <span class="field-label">Repeats</span>
          <div class="repeat-row">
            <Segmented label="Repeats" value={d.repeat} options={repeatOptions} onChange={(v) => patch({ repeat: v })} />
            <span class={d.repeat === 'every_n_weeks' ? 'every-n' : 'every-n is-hidden'}>
              every
              <button type="button" class="step" aria-label="Fewer weeks apart" disabled={d.everyN <= 2} onClick={() => patch({ everyN: d.everyN - 1 })}><Icon name="minus" size={13} /></button>
              <span class="num every-n-value" aria-live="polite">{d.everyN}</span>
              <button type="button" class="step" aria-label="More weeks apart" disabled={d.everyN >= 12} onClick={() => patch({ everyN: d.everyN + 1 })}><Icon name="plus" size={13} /></button>
              weeks
            </span>
          </div>
          <span class="field-msg is-error">{shown.repeat ?? ''}</span>
        </div>
        <div class="span-2 end-row">
          <Switch label="Ends on a date" checked={d.hasEnd} onChange={(v) => patch({ hasEnd: v, endDate: v && !d.endDate ? d.firstDate : d.endDate })} />
          <TextField class={d.hasEnd ? 'end-date' : 'end-date is-hidden'} label="Last date" hideLabel type="date" value={d.endDate}
            onChange={(v) => patch({ endDate: v })} error={shown.end_date} disabled={!d.hasEnd} />
        </div>
      </div>
      <p class="repeat-sentence meta">{sentence || ' '}</p>
      {senderMissing && (
        <InlineError>
          The sender account isn’t connected, so there’s nowhere to create it.{' '}
          <AppLink to="/settings">Connect it in Settings</AppLink>
        </InlineError>
      )}
      {error ? <InlineError error={error} /> : null}
      <div class="form-actions">
        <Button type="submit" variant="primary" icon="calendar-plus" pending={busy}>Create in Optional</Button>
        <span class="meta">Editing and deleting stay in Google Calendar.</span>
      </div>
    </form>
  );
}
