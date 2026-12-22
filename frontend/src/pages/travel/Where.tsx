/**
 * Home address and the calendars travel blocks are made for (UI-SPEC 2.6, 8), and the parts the
 * Work card reuses: an address row and a calendar picker over one shared calendar list.
 * Addresses are sensitive: they live only in component state and the request, never in
 * localStorage, the URL or a log.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../../api/client';
import { poll } from '../../api/poll';
import type * as T from '../../api/types';
import { Button, Card, Chip, InlineError, PendingNote, Skeleton, Switch, TextField } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { canAdd, MAX_CALENDARS, readCount, toggleCalendar } from './calendars';
import type { SaveKey, TravelState } from './state';

/** The main account's calendars (GET /connections/main/calendars), polled while the backend fetches them. Read once per page. */
export function useMainCalendars() {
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

  return { list, stalled, retry: () => { setStalled(false); void list.reload(); } };
}

export type MainCalendarsState = ReturnType<typeof useMainCalendars>;

export function WhereCard({ travel, cals }: { travel: TravelState; cals: MainCalendarsState }) {
  const t = travel.data;
  return (
    <Card title="Home and calendars" class="where-card">
      <AddressRow travel={travel} field="home_address" label="Home address"
        hint="Travel blocks start and end here, except during time away." />
      <CalendarPicker travel={travel} cals={cals} saveKey="calendars" label="Make travel blocks for events in"
        selected={t?.calendars ?? []}
        count={<span class="meta num">{readCount(t?.calendars ?? [], t?.work_calendars ?? [])} of {MAX_CALENDARS} at most</span>}
        unavailable={(id, on) => {
          const sel = t?.calendars ?? [];
          if (on) return sel.length === 1 ? 'At least one calendar is needed.' : undefined;
          return canAdd(id, sel, t?.work_calendars ?? []) ? undefined : full(t);
        }}
        toggle={(x, id) => {
          const next = toggleCalendar(x.calendars, id, x.work_calendars);
          return next === x.calendars ? null : { calendars: next };
        }} />
    </Card>
  );
}

/** Why another calendar can't be turned on. */
export const full = (t: T.Travel | null) => (t?.work_calendars.length
  ? `At most ${MAX_CALENDARS} calendars, work calendars included: each one is read on every run.`
  : `At most ${MAX_CALENDARS} calendars: each one is read on every run.`);

/** An address with its own Save. `optional`: an empty field clears it (the work address). */
export function AddressRow({ travel, field, label, hint, optional }: {
  travel: TravelState; field: 'home_address' | 'work_address'; label: string; hint: string; optional?: boolean;
}) {
  const stored = travel.data?.[field] ?? '';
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
    if (!v && !optional) { travel.setError(field, 'Enter an address.'); return; }
    if (!changed) return;
    // Typing on while it saved: keep following the field, not the stored value.
    if (await travel.save(field, () => ({ [field]: v || null })) && draftRef.current.trim() === v) setTouched(false);
  };

  return (
    <form class="tr-row home-row" onSubmit={submit}>
      {travel.loading ? (
        <div class="field home-field"><span class="field-label">{label}</span><Skeleton h="row" /><span class="field-msg" /></div>
      ) : (
        <TextField
          label={label}
          value={draft}
          autoComplete="off"
          placeholder="Street, number, city"
          onChange={(v) => { setDraft(v); setTouched(true); if (travel.errors[field]) travel.setError(field, undefined); }}
          error={travel.errors[field]}
          hint={hint}
          class="home-field"
        />
      )}
      <Button type="submit" variant={changed ? 'primary' : 'outline'} pending={!!travel.saving[field]}
        disabled={travel.loading || !changed} class="home-save">{optional && changed && !draft.trim() ? 'Remove' : 'Save'}</Button>
    </form>
  );
}

/**
 * A switch per calendar of the main account. `toggle` builds the PATCH from the latest stored
 * settings (null = nothing to change); `unavailable` says why a switch can't flip.
 */
export function CalendarPicker({ travel, cals, saveKey, label, selected, count, unavailable, toggle, hint }: {
  travel: TravelState; cals: MainCalendarsState; saveKey: SaveKey; label: string; selected: string[]; count?: ComponentChildren;
  unavailable: (id: string, on: boolean) => string | undefined; toggle: (t: T.Travel, id: string) => T.TravelPatch | null; hint?: string;
}) {
  const { list, stalled, retry } = cals;
  const all = list.data?.calendars ?? [];
  // A chosen calendar that's gone from the list (deleted, unshared) stays visible so it can be turned off.
  const missing = selected.filter((id) => !all.some((c) => c.id === id));
  const rows = [...all.map((c) => ({ id: c.id, name: c.name ?? 'Unnamed calendar', primary: c.primary, gone: false })),
    ...missing.map((id) => ({ id, name: id, primary: false, gone: true }))];
  const loading = list.loading || travel.loading || (!!list.data?.pending && all.length === 0);

  const [flipping, setFlipping] = useState<string[]>([]);
  const flip = async (id: string) => {
    setFlipping((f) => [...f, id]);
    await travel.save(saveKey, (t) => toggle(t, id));
    setFlipping((f) => f.filter((x) => x !== id));
  };

  return (
    <div class="tr-row">
      <div class="tr-row-head">
        <span class="field-label">{label}</span>
        {list.data?.pending && !stalled ? <PendingNote>Loading your calendars…</PendingNote> : !loading && count}
      </div>
      {list.error && !list.data ? (
        <InlineError error={list.error} onRetry={() => void list.reload()} />
      ) : stalled && all.length === 0 ? (
        <InlineError onRetry={retry}>Your calendars didn’t load. Google may be slow or the main account needs a look.</InlineError>
      ) : loading ? (
        <div class="cal-grid">{[0, 1, 2].map((i) => <div class="cal-item" key={i}><Skeleton w="lg" /></div>)}</div>
      ) : (
        <div class="cal-grid">
          {rows.map((c) => {
            const on = selected.includes(c.id);
            return (
              <div class="cal-item" key={c.id}>
                <Switch checked={on} label={c.name} onChange={() => void flip(c.id)} pending={flipping.includes(c.id)} unavailable={unavailable(c.id, on)} />
                {c.primary && <Chip tone="neutral">Primary</Chip>}
                {c.gone && <Chip tone="warn">Not found</Chip>}
              </div>
            );
          })}
        </div>
      )}
      {travel.errors[saveKey] ? <span class="field-msg is-error">{travel.errors[saveKey]}</span> : hint && <span class="field-msg">{hint}</span>}
    </div>
  );
}
