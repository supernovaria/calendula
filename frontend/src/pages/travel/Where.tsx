/**
 * Home address and the calendars travel blocks are made for (UI-SPEC 2.6, 8).
 * The address is sensitive: it lives only in component state and the request, never in
 * localStorage, the URL or a log.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../../api/client';
import { poll } from '../../api/poll';
import type * as T from '../../api/types';
import { Button, Card, Chip, InlineError, PendingNote, Skeleton, Switch, TextField } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { MAX_CALENDARS, toggleCalendar } from './calendars';
import type { TravelState } from './state';

export function WhereCard({ travel }: { travel: TravelState }) {
  return (
    <Card title="Home and calendars" class="where-card">
      <HomeRow travel={travel} />
      <CalendarsRow travel={travel} />
    </Card>
  );
}

function HomeRow({ travel }: { travel: TravelState }) {
  const stored = travel.data?.home_address ?? '';
  const [draft, setDraft] = useState(stored);
  const [touched, setTouched] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Follow the stored value until the field is edited.
  useEffect(() => { if (!touched) setDraft(stored); }, [stored]);
  const changed = draft.trim() !== stored;

  const submit = async (e?: Event) => {
    e?.preventDefault();
    const v = draft.trim();
    if (!v) { travel.setError('home_address', 'Enter an address.'); return; }
    if (!changed) return;
    // Typing on while it saved: keep following the field, not the stored value.
    if (await travel.save('home_address', () => ({ home_address: v })) && draftRef.current.trim() === v) setTouched(false);
  };

  return (
    <form class="tr-row home-row" onSubmit={submit}>
      {travel.loading ? (
        <div class="field home-field"><span class="field-label">Home address</span><Skeleton h="row" /><span class="field-msg" /></div>
      ) : (
        <TextField
          label="Home address"
          value={draft}
          autoComplete="off"
          placeholder="Street, number, city"
          onChange={(v) => { setDraft(v); setTouched(true); if (travel.errors.home_address) travel.setError('home_address', undefined); }}
          error={travel.errors.home_address}
          hint="Travel blocks start and end here, except during time away."
          class="home-field"
        />
      )}
      <Button type="submit" variant={changed ? 'primary' : 'outline'} pending={!!travel.saving.home_address}
        disabled={travel.loading || !changed} class="home-save">Save</Button>
    </form>
  );
}

function CalendarsRow({ travel }: { travel: TravelState }) {
  const list = useResource(() => api.mainCalendars());
  const polling = useRef(false);
  const [stalled, setStalled] = useState(false);
  // `pending` is an object, new on every answer: depend on whether it's set, or each answer restarts the poll.
  const isPending = !!list.data?.pending;

  useEffect(() => {
    if (!isPending || polling.current) return;
    polling.current = true;
    setStalled(false);
    const h = poll(() => api.mainCalendars(), undefined, { onUpdate: (v) => list.set(v as T.MainCalendars) });
    void h.done.then((r) => { polling.current = false; if (r.timedOut) setStalled(true); });
    return () => { h.cancel(); polling.current = false; };
  }, [isPending, stalled]);

  const selected = travel.data?.calendars ?? [];
  const cals = list.data?.calendars ?? [];
  // A chosen calendar that's gone from the list (deleted, unshared) stays visible so it can be turned off.
  const missing = selected.filter((id) => !cals.some((c) => c.id === id));
  const rows = [...cals.map((c) => ({ id: c.id, name: c.name ?? 'Unnamed calendar', primary: c.primary, gone: false })),
    ...missing.map((id) => ({ id, name: id, primary: false, gone: true }))];
  const loading = list.loading || travel.loading || (!!list.data?.pending && cals.length === 0);

  const [flipping, setFlipping] = useState<string[]>([]);
  const flip = async (id: string) => {
    setFlipping((f) => [...f, id]);
    await travel.save('calendars', (t) => {
      const next = toggleCalendar(t.calendars, id);
      return next === t.calendars ? null : { calendars: next };
    });
    setFlipping((f) => f.filter((x) => x !== id));
  };

  return (
    <div class="tr-row">
      <div class="tr-row-head">
        <span class="field-label">Make travel blocks for events in</span>
        {list.data?.pending && !stalled ? <PendingNote>Loading your calendars…</PendingNote> : !loading && <span class="meta num">{selected.length} of {MAX_CALENDARS} at most</span>}
      </div>
      {list.error && !list.data ? (
        <InlineError error={list.error} onRetry={() => void list.reload()} />
      ) : stalled && cals.length === 0 ? (
        <InlineError onRetry={() => { setStalled(false); void list.reload(); }}>Your calendars didn’t load. Google may be slow or the main account needs a look.</InlineError>
      ) : loading ? (
        <div class="cal-grid">{[0, 1, 2].map((i) => <div class="cal-item" key={i}><Skeleton w="lg" /></div>)}</div>
      ) : (
        <div class="cal-grid">
          {rows.map((c) => {
            const on = selected.includes(c.id);
            const unavailable = on && selected.length === 1 ? 'At least one calendar is needed.'
              : !on && selected.length >= MAX_CALENDARS ? `At most ${MAX_CALENDARS} calendars: each one is read on every run.`
              : undefined;
            return (
              <div class="cal-item" key={c.id}>
                <Switch checked={on} label={c.name} onChange={() => void flip(c.id)} pending={flipping.includes(c.id)} unavailable={unavailable} />
                {c.primary && <Chip tone="neutral">Primary</Chip>}
                {c.gone && <Chip tone="warn">Not found</Chip>}
              </div>
            );
          })}
        </div>
      )}
      {travel.errors.calendars && <span class="field-msg is-error">{travel.errors.calendars}</span>}
    </div>
  );
}
