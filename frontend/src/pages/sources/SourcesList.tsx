/**
 * Sources (UI-SPEC 2.2): grouped list (sender calendars, iCal links, the Maybe calendar),
 * per row on/off, name, rules in one line, upcoming count and health; "+ Add source".
 * Data: GET /sources (polled while any source is pending), GET /templates.
 */
import { useEffect, useState } from 'preact/hooks';
import { api } from '../../api/client';
import { poll } from '../../api/poll';
import type * as T from '../../api/types';
import { hrefFor, navigate } from '../../app/router';
import { Icon } from '../../components/icons';
import { AppLink, PageHeader } from '../../components/Page';
import { offerUndo } from '../../components/Snackbar';
import { Button, Card, InlineError, PendingNote, Skeleton, Switch, Tooltip } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { pendingText } from '../../wording';
import { AddSource, SettingsLink, type AddTab } from './AddSource';
import { GROUPS, groupSources, isNew, rulesSummary, sourceTitle } from './logic';
import { HealthBadge, NewMarker } from './parts';
import { publishSourceSearch } from './search';
import { sourcesChanged } from './store';
import { cx } from '../../lib/cx';


/** Runs `fn` once; later calls get the same promise (inline Undo and the snackbar's Undo share it). */
function once<R>(fn: () => Promise<R>): () => Promise<R> {
  let p: Promise<R> | null = null;
  return () => (p ??= fn().catch((e) => { p = null; throw e; }));
}

export function SourcesPage() {
  const list = useResource(() => api.sources());
  const templates = useResource(() => api.templates());
  const config = useResource(() => api.invitationsConfig().catch(() => null));
  const [adding, setAdding] = useState<AddTab | null>(null);
  const [deleted, setDeleted] = useState<Map<string, { source: T.Source; undo: () => Promise<unknown> }>>(new Map());
  const [maybeSetup, setMaybeSetup] = useState<'idle' | 'busy' | 'waiting' | 'late'>('idle');
  const [maybeError, setMaybeError] = useState<unknown>(null);
  const now = Date.now();

  const sources = list.data?.sources ?? [];
  const changed = sourcesChanged.value;
  useEffect(() => { if (changed) void list.reload(); }, [changed]);
  useEffect(() => { if (list.data) publishSourceSearch(list.data.sources); }, [list.data]);

  // Pending sources (backfill, applying rules): reload the list until they settle.
  const anyPending = sources.some((s) => s.pending);
  useEffect(() => {
    if (!anyPending) return;
    const h = poll(() => api.sources(), (v) => v.sources.some((s) => s.pending), { onUpdate: (v) => list.set(v as { sources: T.Source[] }) });
    return () => h.cancel();
  }, [anyPending]);

  const replace = (s: T.Source) => list.set((old) => old && { sources: old.sources.map((x) => (x.id === s.id ? { ...x, ...s } : x)) });

  const onAdded = (s: T.SourceDetail) => {
    list.set((old) => ({ sources: [...(old?.sources ?? []).filter((x) => x.id !== s.id), s] }));
    void templates.reload();
  };

  const remove = async (s: T.Source) => {
    await api.deleteSource(s.id);
    const undo = once(async () => {
      await api.restoreSource(s.id);
      setDeleted((m) => { const n = new Map(m); n.delete(s.id); return n; });
      await list.reload();
    });
    setDeleted((m) => new Map(m).set(s.id, { source: s, undo }));
    list.set((old) => old && { sources: old.sources.filter((x) => x.id !== s.id) });
    offerUndo({ text: `Deleted ${sourceTitle(s)}`, undo });
  };

  const setUpMaybe = async () => {
    setMaybeSetup('busy');
    setMaybeError(null);
    try {
      await api.addSource({ kind: 'maybe' });
      setMaybeSetup('waiting');
      const h = poll(() => api.sources(), (v) => !v.sources.some((s) => s.kind === 'maybe'), { maxMs: 120_000, onUpdate: (v) => list.set(v as { sources: T.Source[] }) });
      const r = await h.done;
      setMaybeSetup(r.timedOut ? 'late' : 'idle');
    } catch (e) {
      setMaybeError(e);
      setMaybeSetup('idle');
    }
  };

  const groups = groupSources(sources);
  const deletedIn = (kind: T.SourceKind) => [...deleted.values()].filter((d) => d.source.kind === kind);
  const tplName = (id: string | null) => templates.data?.templates.find((t) => t.id === id)?.name ?? null;
  const pace = config.data?.pace_per_hour;

  return (
    <>
      <PageHeader title="Sources" phone={<Button size="sm" variant="tinted" icon="plus" onClick={() => setAdding(adding ? null : 'calendar')}>Add</Button>}>
        <Button variant="ghost" onClick={() => navigate('/sources/templates')}>Rule templates</Button>
        <Button variant="primary" icon="plus" onClick={() => setAdding(adding ? null : 'calendar')} aria-expanded={!!adding}>Add source</Button>
      </PageHeader>

      {adding && (
        <AddSource tab={adding} onTab={setAdding} templates={templates.data} onAdded={(s) => { onAdded(s); setAdding(null); }} onClose={() => setAdding(null)} />
      )}

      {list.error && !list.data ? (
        <InlineError error={list.error} onRetry={() => void list.reload()} />
      ) : (
        GROUPS.map((g) => (
          <Card key={g.kind} title={<>{g.title}{groups[g.kind].length > 0 && <span class="group-count num">{groups[g.kind].length}</span>}</>} class="source-group">
            {list.loading ? (
              [0, 1].slice(0, g.kind === 'maybe' ? 1 : 2).map((i) => <SkeletonRow key={i} />)
            ) : (
              <>
                {groups[g.kind].map((s) => (
                  <SourceRow key={s.id} source={s} now={now} templateName={tplName(s.template_id)} pace={pace}
                    onChanged={replace} onDelete={() => remove(s)} />
                ))}
                {deletedIn(g.kind).map((d) => <DeletedRow key={d.source.id} source={d.source} undo={d.undo} />)}
                {groups[g.kind].length === 0 && deletedIn(g.kind).length === 0 && (
                  <EmptyGroup kind={g.kind} onAdd={setAdding} maybeSetup={maybeSetup} onSetUpMaybe={() => void setUpMaybe()} maybeError={maybeError} />
                )}
              </>
            )}
          </Card>
        ))
      )}

      <p class="sources-foot meta">
        <SettingsLink>Manage calendars in Settings › Google accounts</SettingsLink>
        <AppLink to="/sources/templates" class="phone-only">Rule templates</AppLink>
      </p>
    </>
  );
}

function SkeletonRow() {
  return (
    <div class="source-row is-skeleton">
      <Skeleton w="xs" h="line" class="sk-switch" />
      <div class="source-main"><Skeleton w="md" /><Skeleton w="lg" /></div>
      <Skeleton w="sm" class="desktop-only" />
    </div>
  );
}

function SourceRow({ source: s, now, templateName, pace, onChanged, onDelete }: {
  source: T.Source; now: number; templateName: string | null; pace: number | undefined;
  onChanged: (s: T.Source) => void; onDelete: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const href = `/sources/${encodeURIComponent(s.id)}`;

  const toggle = async (on: boolean) => {
    setSaving(true);
    setError(null);
    try { onChanged(await api.patchSource(s.id, { enabled: on })); } catch (e) { setError(e); } finally { setSaving(false); }
  };
  const del = async () => {
    setDeleting(true);
    setError(null);
    try { await onDelete(); } catch (e) { setError(e); setDeleting(false); }
  };
  // The whole row opens the source; its own controls don't.
  const open = (e: MouseEvent) => {
    if ((e.target as Element).closest('button, a, [role="switch"]')) return;
    navigate(href);
  };

  const health = <HealthBadge source={s} now={now} compact />;
  const filling = s.pending?.kind === 'backfill' && pace;
  return (
    <div class={cx('source-row', !s.enabled && 'is-off')} onClick={open}>
      <Switch label={s.enabled ? `Turn ${sourceTitle(s)} off` : `Turn ${sourceTitle(s)} on`} hideLabel checked={s.enabled} pending={saving} onChange={(v) => void toggle(v)} />
      <div class="source-main">
        <span class="source-name">
          <a href={hrefFor(href)} onClick={(e) => { e.preventDefault(); navigate(href); }}>{sourceTitle(s)}</a>
          {isNew(s) && <NewMarker />}
        </span>
        <span class="source-rules meta">
          {templateName && templateName !== 'Default' && <span class="source-tpl">{templateName} · </span>}
          {rulesSummary(s.summary)}
        </span>
        <span class="source-state-phone phone-only">{health}<span class="meta num">{upcomingText(s.upcoming_count)}</span></span>
        {error ? <InlineError error={error} /> : null}
      </div>
      <span class="source-count meta num desktop-only">{upcomingText(s.upcoming_count)}</span>
      <span class="source-health desktop-only">
        {filling ? <Tooltip text={`Sending ${pace} an hour to stay clear of Gmail’s limits`}>{health}</Tooltip> : health}
      </span>
      <span class="source-actions desktop-only">
        <Tooltip text="Delete source">
          <button type="button" class="icon-btn row-delete" aria-label={`Delete ${sourceTitle(s)}`} disabled={deleting} onClick={() => void del()}>
            <Icon name="trash" size={15} />
          </button>
        </Tooltip>
      </span>
      <Icon name="chevron-right" size={16} class="row-chevron" />
    </div>
  );
}

function upcomingText(n: number): string {
  return n === 0 ? 'None upcoming' : `${n} upcoming`;
}

function DeletedRow({ source, undo }: { source: T.Source; undo: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try { await undo(); } catch (e) { setError(e); setBusy(false); }
  };
  return (
    <div class="source-row is-deleted">
      <span class="deleted-icon"><Icon name="trash" size={14} /></span>
      <div class="source-main">
        <span class="source-name">Deleted {sourceTitle(source)}</span>
        <span class="meta">Its invitations are withdrawn in a minute. Undo brings it back as it was.</span>
        {error ? <InlineError error={error} /> : null}
      </div>
      <Button size="sm" variant="tinted" icon="undo" pending={busy} onClick={() => void run()}>Undo</Button>
    </div>
  );
}

function EmptyGroup({ kind, onAdd, maybeSetup, onSetUpMaybe, maybeError }: {
  kind: T.SourceKind; onAdd: (t: AddTab) => void; maybeSetup: string; onSetUpMaybe: () => void; maybeError: unknown;
}) {
  if (kind === 'calendar') {
    return (
      <div class="group-empty">
        <span class="meta">None yet. Calendars you subscribe to in the sender account are added on their own.</span>
        <Button size="sm" variant="ghost" icon="plus" onClick={() => onAdd('calendar')}>Add one</Button>
      </div>
    );
  }
  if (kind === 'ical') {
    return (
      <div class="group-empty">
        <span class="meta">None yet. Any calendar with a public iCal link can be a source.</span>
        <Button size="sm" variant="ghost" icon="link" onClick={() => onAdd('ical')}>Paste a link</Button>
      </div>
    );
  }
  return (
    <div class="group-empty">
      <span class="meta">
        {maybeSetup === 'waiting' ? <PendingNote>{pendingText({ kind: 'create', since: 0 })}</PendingNote>
          : maybeSetup === 'late' ? 'Still being set up. It shows up here once it’s ready.'
          : 'Not set up. Put an event in a calendar called Maybe in your account and it comes back as an invitation you can answer.'}
      </span>
      {(maybeSetup === 'idle' || maybeSetup === 'busy') && (
        <Button size="sm" variant="tinted" pending={maybeSetup === 'busy'} onClick={onSetUpMaybe}>Set up</Button>
      )}
      {maybeError ? <InlineError error={maybeError} /> : null}
    </div>
  );
}
