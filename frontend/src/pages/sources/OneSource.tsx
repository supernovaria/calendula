/**
 * One source (UI-SPEC 2.3): on/off, rules (each inherited from the template or set here),
 * then the next days' events with their states and actions in place.
 * Data: GET /sources/:id (polled while pending), GET /sources/:id/events, GET /templates.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import { poll } from '../../api/poll';
import type * as T from '../../api/types';
import { navigate } from '../../app/router';
import { Icon } from '../../components/icons';
import { AppLink, BackLink, PageHeader } from '../../components/Page';
import { offerUndo } from '../../components/Snackbar';
import { Button, Card, Chip, EmptyState, InlineError, PendingNote, Segmented, Select, Skeleton, Switch, TextField, Tooltip } from '../../components/ui';
import { whenPast } from '../../lib/time';
import { useResource, type Resource } from '../../lib/resource';
import { errorText, EVENT_ACTION, EVENT_STATE, pendingText, reasonText } from '../../wording';
import {
  EVENT_FILTERS, eventSpan, eventWhen, filterCounts, isNew, KIND_NAME, linkLabel, matchesFilter, originOf, sourceTitle, type EventFilter,
} from './logic';
import { ExternalLink, HealthBadge, NewMarker } from './parts';
import { fromEffective, RulesEditor } from './RulesEditor';
import { bumpSources } from './store';
import { cx } from '../../lib/cx';


export function OneSourcePage({ params }: { params: Record<string, string> }) {
  const id = params.id!;
  const src = useResource(() => api.source(id), [id]);
  const templates = useResource(() => api.templates());
  const events = useResource(() => api.sourceEvents(id), [id]);
  const config = useResource(() => api.invitationsConfig().catch(() => null));
  const [saving, setSaving] = useState<'enabled' | 'template' | null>(null);
  const [headError, setHeadError] = useState<unknown>(null);
  const [renaming, setRenaming] = useState(false);
  const [wasNew, setWasNew] = useState(false);
  const s = src.data;

  // Opening an auto-added source clears its "New" marker (it stays on this visit).
  useEffect(() => {
    if (!s || !isNew(s)) return;
    setWasNew(true);
    api.patchSource(id, { seen: true }).then((d) => { src.set(d); bumpSources(); }).catch(() => undefined);
  }, [s?.id]);

  // While something runs (backfill, applying rules), reload the source; then the events.
  const pendingKind = s?.pending?.kind ?? null;
  useEffect(() => {
    if (!pendingKind) return;
    const h = poll(() => api.source(id), undefined, { onUpdate: (v) => src.set(v as T.SourceDetail) });
    return () => h.cancel();
  }, [pendingKind, id]);
  // When it's done, the events have changed too.
  const wasPending = useRef<string | null>(null);
  useEffect(() => {
    if (wasPending.current && !pendingKind) { void events.reload(); bumpSources(); }
    wasPending.current = pendingKind;
  }, [pendingKind]);

  const save = async (what: 'enabled' | 'template', body: T.SourcePatch) => {
    setSaving(what);
    setHeadError(null);
    try { src.set(await api.patchSource(id, body)); bumpSources(); } catch (e) { setHeadError(e); } finally { setSaving(null); }
  };

  const remove = async () => {
    if (!s) return;
    try {
      await api.deleteSource(id);
    } catch (e) {
      setHeadError(e);
      return;
    }
    navigate('/sources');
    bumpSources();
    offerUndo({ text: `Deleted ${sourceTitle(s)}`, undo: async () => { await api.restoreSource(id); bumpSources(); } });
  };

  if (src.error && !s) {
    const gone = src.error instanceof ApiError && src.error.code === 'not_found';
    return (
      <>
        <BackLink to="/sources" label="Sources" />
        <PageHeader title="Source" />
        {gone ? (
          <Card><EmptyState icon="inbox" title="This source isn’t there any more">It may have been deleted. Deleted sources can be restored for 24 hours from the undo bar.</EmptyState></Card>
        ) : <InlineError error={src.error} onRetry={() => void src.reload()} />}
      </>
    );
  }

  const tpls = templates.data?.templates ?? [];
  const tpl = tpls.find((t) => t.id === s?.template_id) ?? null;
  const onOff = s && (
    <Switch label={s.enabled ? 'On' : 'Off'} checked={s.enabled} pending={saving === 'enabled'} onChange={(v) => void save('enabled', { enabled: v })} />
  );

  return (
    <>
      <BackLink to="/sources" label="Sources" />
      <PageHeader title={s ? sourceTitle(s) : ' '} phone={onOff}>
        {s && (
          <>
            <Button variant="ghost" icon="pencil" onClick={() => setRenaming(!renaming)}>Rename</Button>
            <Button variant="ghost" icon="trash" onClick={() => void remove()}>Delete</Button>
            {onOff}
          </>
        )}
      </PageHeader>

      <div class="source-sub">
        {s ? (
          <>
            {wasNew && <NewMarker />}
            <span class="meta">{KIND_NAME[s.kind]}</span>
            <span class="sub-sep" aria-hidden="true">·</span>
            {s.pending?.kind === 'backfill' && config.data ? (
              <PendingNote>{pendingText(s.pending)} · {config.data.pace_per_hour} an hour, to stay clear of Gmail’s limits</PendingNote>
            ) : <HealthBadge source={s} now={Date.now()} />}
            <span class="phone-only sub-actions">
              <Button size="sm" variant="ghost" icon="pencil" onClick={() => setRenaming(!renaming)}>Rename</Button>
              <Button size="sm" variant="ghost" icon="trash" onClick={() => void remove()}>Delete</Button>
            </span>
          </>
        ) : <Skeleton w="md" />}
      </div>
      {headError ? <InlineError error={headError} /> : null}
      {renaming && s && <RenameForm source={s} onDone={(d) => { if (d) { src.set(d); bumpSources(); } setRenaming(false); }} />}

      <Card
        title="Rules"
        class="rules-card"
        actions={s && templates.data && (
          <span class="tpl-pick">
            <Select label="Template" hideLabel value={s.template_id ?? ''} pending={saving === 'template'}
              options={[...(s.template_id ? [] : [{ value: '', label: 'No template' }]), ...tpls.map((t) => ({ value: t.id, label: `Template: ${t.name}` }))]}
              onChange={(v) => v && void save('template', { template_id: v })} />
            <AppLink to="/sources/templates" class="link-quiet desktop-only">Edit templates</AppLink>
          </span>
        )}
      >
        {!s || templates.loading ? (
          <div class="rules">{[0, 1, 2, 3, 4, 5].map((i) => <div class="rule-row" key={i}><Skeleton w="sm" /><Skeleton w="lg" h="row" /><span /></div>)}</div>
        ) : (
          <RulesEditor
            rules={fromEffective(s.rules, (from) => originOf(from, tpls))}
            templateName={tpl?.name ?? null}
            onSet={async (field, value) => { src.set(await api.patchSource(id, { overrides: { [field]: value } })); bumpSources(); }}
            onReset={async (field) => { src.set(await api.patchSource(id, { overrides: { [field]: null } })); bumpSources(); }}
          />
        )}
      </Card>

      <EventsCard sourceId={id} source={s} events={events} pace={config.data?.pace_per_hour ?? null} />
    </>
  );
}

function RenameForm({ source, onDone }: { source: T.SourceDetail; onDone: (d: T.SourceDetail | null) => void }) {
  const [name, setName] = useState(source.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (name.trim().length > 100) { setError('At most 100 characters.'); return; }
    setBusy(true);
    try { onDone(await api.patchSource(source.id, { name: name.trim() || null })); } catch (err) { setError(errorText(err)); setBusy(false); }
  };
  return (
    <form class="card rename-form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone(null)}>
      <TextField label="Name" value={name} onChange={setName} error={error}
        hint={source.kind === 'ical' ? 'Leave it empty to show it as “Unnamed link”.' : 'Only changes the name here, not in Google.'} />
      <div class="form-actions">
        <Button type="submit" variant="primary" pending={busy}>Save</Button>
        <Button variant="ghost" onClick={() => onDone(null)}>Cancel</Button>
      </div>
    </form>
  );
}

// ---- Events ---------------------------------------------------------------------------------

function EventsCard({ sourceId, source, events, pace }: {
  sourceId: string; source: T.SourceDetail | null; events: Resource<T.SourceEvents>; pace: number | null;
}) {
  const [filter, setFilter] = useState<EventFilter>('all');
  const [busy, setBusy] = useState<Record<string, 'running' | 'late'>>({});
  const [errors, setErrors] = useState<Record<string, unknown>>({});
  const data = events.data;
  const all = data?.events ?? [];
  const counts = filterCounts(all);
  const rows = all.filter((e) => matchesFilter(e.state, filter));
  const horizon = source?.rules.horizon_days.value ?? 60;

  const act = async (e: T.SourceEvent, action: T.SourceEventAction) => {
    setBusy((b) => ({ ...b, [e.id]: 'running' }));
    setErrors((x) => ({ ...x, [e.id]: undefined }));
    try {
      await api.sourceEventAction(sourceId, e.id, action);
      // Wait until the row's state changes (the backend does the work in the background).
      const h = poll(() => api.sourceEvents(sourceId), (v) => v.pending !== null || v.events.find((x) => x.id === e.id)?.state === e.state,
        { maxMs: 60_000, onUpdate: (v) => events.set(v as T.SourceEvents) });
      const r = await h.done;
      setBusy((b) => { const n = { ...b }; if (r.timedOut) n[e.id] = 'late'; else delete n[e.id]; return n; });
      bumpSources();
    } catch (err) {
      setErrors((x) => ({ ...x, [e.id]: err }));
      setBusy((b) => { const n = { ...b }; delete n[e.id]; return n; });
    }
  };

  return (
    <Card
      title={<>Next {horizon} days{data && all.length > 0 && <span class="group-count num">{all.length}</span>}</>}
      class="events-card"
      actions={data && <span class="meta as-of">{data.as_of ? <>as of <time>{whenPast(data.as_of)}</time></> : 'Not read yet'}</span>}
    >
      <div class="events-tools">
        <Segmented label="Show" value={filter} onChange={setFilter}
          options={EVENT_FILTERS.map((f) => ({ id: f.id, label: f.label, count: data ? counts[f.id] : undefined }))} />
        {data?.pending && !source?.pending && (
          <PendingNote>{pendingText(data.pending)}{data.pending.kind === 'backfill' && pace ? ` · ${pace} an hour` : ''}</PendingNote>
        )}
      </div>
      {events.loading ? (
        [0, 1, 2, 3].map((i) => <div class="event-row" key={i}><Skeleton w="sm" /><div class="event-main"><Skeleton w="lg" /><Skeleton w="md" /></div><Skeleton w="sm" h="row" /></div>)
      ) : events.error && !data ? (
        <InlineError error={events.error} onRetry={() => void events.reload()} />
      ) : rows.length === 0 ? (
        <EmptyState icon="calendar" title={all.length === 0 ? `Nothing in the next ${horizon} days` : `No ${EVENT_FILTERS.find((f) => f.id === filter)!.label.toLowerCase()} events`}>
          {all.length === 0 ? (source?.enabled === false ? 'This source is off.' : 'Events from this source show up here once it has been read.') : null}
        </EmptyState>
      ) : (
        rows.map((e) => <EventRow key={e.id} e={e} busy={busy[e.id]} error={errors[e.id]} onAct={(a) => void act(e, a)} />)
      )}
    </Card>
  );
}

function stateChip(state: string): { label: string; tone: 'accent' | 'neutral' | 'warn' } {
  const label = (EVENT_STATE as Record<string, string>)[state] ?? `Unknown (${state})`;
  return { label, tone: state === 'going' ? 'accent' : 'neutral' };
}

function reasonLine(e: T.SourceEvent): string | null {
  if (!e.reason) return null;
  if (e.reason.code === 'duplicate_withdrawn') return 'You got the organiser’s own invitation.';
  return reasonText(e.reason.code, e.reason.params);
}

function EventRow({ e, busy, error, onAct }: { e: T.SourceEvent; busy?: 'running' | 'late'; error?: unknown; onAct: (a: T.SourceEventAction) => void }) {
  const chip = stateChip(e.state);
  const reason = reasonLine(e);
  const span = eventSpan(e);
  return (
    <div class={cx('event-row', `is-${e.state}`)}>
      <div class="event-when">
        <time class="event-day" dateTime={e.start}>{eventWhen(e)}</time>
        {span && <span class="meta num">{span}</span>}
      </div>
      <div class="event-main">
        <span class="event-title">
          {e.title}
          {e.series && <Tooltip text="Repeats: shown once per week"><span class="series-icon"><Icon name="repeat" size={12} /></span></Tooltip>}
        </span>
        <span class="meta event-meta">
          <Chip tone={chip.tone} icon={e.state === 'going' ? 'check' : undefined}>{chip.label}</Chip>
          {reason && <span class="event-reason">{reason}</span>}
          {!reason && e.place && <span class="event-place">{e.place}</span>}
        </span>
        {error ? <InlineError error={error} /> : null}
      </div>
      <div class="event-actions">
        {busy === 'running' ? <PendingNote>{pendingText({ kind: e.actions.includes('undo-decline') ? 'answer' : 'apply_rules', since: 0 })}</PendingNote>
          : busy === 'late' ? <span class="meta">Sent. It shows here after the next check.</span>
          : e.actions.map((a) => <Button key={a} size="sm" variant="tinted" onClick={() => onAct(a)}>{EVENT_ACTION[a]}</Button>)}
        {e.link ? <ExternalLink href={e.link} iconOnly label={linkLabel(e.state)} /> : <span class="icon-btn-slot" />}
      </div>
    </div>
  );
}
