/**
 * Overview (UI-DESIGN 6; reference: docs/design/reference/RFDesktop.dc.html, RFPhone.dc.html).
 * Header with "Checked 14:05" + Check now, status tiles, Needs you, Log.
 * Data: GET /status (every 60 s while visible), GET /activity (paged), GET /sources (names).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PageDef } from '../../app/router';
import { navigate } from '../../app/router';
import { api, isMissingEndpoint, navigateAway } from '../../api/client';
import { rememberLinking, startLinking } from '../../lib/linking';
import { poll, type PollHandle } from '../../api/poll';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { PageHeader } from '../../components/Page';
import { offerUndo } from '../../components/Snackbar';
import { Button, Card, Chip, EmptyState, InlineError, Skeleton, StatusTiles, useVisibleInterval, type Tile } from '../../components/ui';
import { hhmm, whenPast } from '../../lib/time';
import { useResource } from '../../lib/resource';
import { activityWords, connectionText, errorText, needsYouWords, pendingText, problemsText, queueText, type NeedsYouButton, type WordContext } from '../../wording';
import './overview.css';

const LOG_ROWS = 5;
const REFRESH_MS = 60_000;

function Overview() {
  const status = useResource(() => api.status());
  // Only for names: while it fails, items say "a source", and the next refresh tries again.
  const sources = useResource(() => api.sources());
  const activity = useActivity();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  // Needs-you items dismissed but still undoable: hidden here, sent when the undo window ends.
  const [held, setHeld] = useState<Set<string>>(new Set());

  useVisibleInterval(() => { void status.reload(); if (sources.error) void sources.reload(); }, REFRESH_MS);

  const ctx: WordContext = useMemo(() => {
    const byId = new Map((sources.data?.sources ?? []).map((s) => [s.id, s]));
    return { now: Date.now(), sourceName: (id) => byId.get(id)?.name, source: (id) => byId.get(id) };
  }, [sources.data, status.data]);

  const s = status.data;
  const lastChecked = s ? Math.max(0, ...s.connections.map((c) => c.last_checked_at ?? 0)) || null : null;
  const problems = s ? s.connections.filter((c) => c.status !== 'ok').length + s.errors : 0;

  // A check runs while /status has `pending` (also one started on another device): poll until it clears.
  const checkPending = s?.pending?.kind === 'check';
  const polling = useRef<PollHandle<T.Status> | null>(null);
  const waitForCheck = async () => {
    if (polling.current) return;
    polling.current = poll(() => api.status(), (v) => v.pending?.kind === 'check',
      { intervals: [1500, 2500, 4000], maxMs: 5 * 60_000, onUpdate: (v) => status.set(v as T.Status) });
    const r = await polling.current.done;
    polling.current = null;
    if (!r.cancelled) void activity.reload(); // cancelled: the page is gone
  };
  useEffect(() => { if (checkPending) void waitForCheck(); }, [checkPending]);
  useEffect(() => () => polling.current?.cancel(), []);

  const checkNow = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const r = await api.checkNow();
      if (r.pending) {
        status.set((old) => (old ? { ...old, pending: r.pending } : old));
        await waitForCheck();
      } else {
        await status.reload();
      }
    } catch (e) {
      // An older backend has no "check now": a fresh status is the honest fallback.
      if (!isMissingEndpoint(e)) setCheckError(e);
      await status.reload();
    } finally {
      setChecking(false);
      void activity.reload();
      if (sources.error) void sources.reload();
    }
  };

  const tiles: Tile[] = s ? [
    { label: 'Status', value: problemsText(problems), state: problems ? 'warn' : 'ok' },
    ...(['main', 'sender'] as const).map((role): Tile => {
      const c = s.connections.find((x) => x.role === role);
      // No sender is a choice (travel blocks only), not a problem; a sender that needs reconnecting is.
      const unused = role === 'sender' && (!c || c.status === 'not_connected');
      return { label: role === 'main' ? 'Main account' : 'Sender account', value: c ? connectionText(c) : 'Not connected', state: c?.status === 'ok' ? 'ok' : unused ? 'plain' : 'warn' };
    }),
    { label: 'Queue', value: queueText(s.queue_depth, s.next_run_at), state: 'plain' },
  ] : [{ label: 'Status', value: '' }, { label: 'Main account', value: '' }, { label: 'Sender account', value: '' }, { label: 'Queue', value: '' }];

  const phoneTiles: Tile[] = s ? [
    { label: 'Main', value: connectionText(s.connections.find((c) => c.role === 'main') ?? { status: 'not_connected', pending: null }), state: 'plain' },
    { label: 'Sender', value: connectionText(s.connections.find((c) => c.role === 'sender') ?? { status: 'not_connected', pending: null }), state: 'plain' },
    { label: 'Last check', value: lastChecked ? whenPast(lastChecked) : 'Not yet', state: 'plain' },
    { label: 'Queue', value: s.queue_depth === 0 ? 'Empty' : `${s.queue_depth} ${s.queue_depth === 1 ? 'job' : 'jobs'}`, state: 'plain' },
  ] : [{ label: 'Main', value: '' }, { label: 'Sender', value: '' }, { label: 'Last check', value: '' }, { label: 'Queue', value: '' }];

  const needs = (s?.needs_you ?? []).filter((n) => !held.has(n.id));

  const dismiss = (item: T.NeedsYouItem) => {
    setHeld((h) => new Set(h).add(item.id));
    offerUndo({
      text: 'Dismissed',
      undo: () => setHeld((h) => { const n = new Set(h); n.delete(item.id); return n; }),
      commitError: 'Couldn’t dismiss it',
      // A failure comes back in the snackbar; the item shows again either way (from a fresh status).
      commit: async () => {
        try {
          await api.needsYou(item.id, 'dismiss');
        } finally {
          await status.reload();
          setHeld((h) => { const n = new Set(h); n.delete(item.id); return n; });
        }
      },
    });
  };

  return (
    <>
      <PageHeader
        title="Overview"
        phone={s && <Chip tone={problems ? 'warn' : 'accent'} icon={problems ? 'alert' : 'check'}>{problemsText(problems)}</Chip>}
      >
        <span class="checked meta">
          {checkError ? <span class="check-error">{errorText(checkError)}</span>
            : checking || checkPending ? pendingText({ kind: 'check', since: 0 })
            : status.error && s ? <span class="stale-note" title={errorText(status.error)}>Couldn’t refresh{lastChecked ? <> · checked <time>{hhmm(lastChecked)}</time></> : null}</span>
            : s ? (lastChecked ? <>Checked <time>{hhmm(lastChecked)}</time></> : 'Not checked yet') : status.error ? null : <Skeleton w="sm" />}
        </span>
        <Button icon="refresh-cw" pending={checking || checkPending} onClick={checkNow}>Check now</Button>
      </PageHeader>

      {status.error && !s ? (
        <InlineError error={status.error} onRetry={() => void status.reload()} />
      ) : (
        <>
          <div class="desktop-only"><StatusTiles tiles={tiles} loading={status.loading} /></div>
          <div class="phone-only"><StatusTiles tiles={phoneTiles} loading={status.loading} columns={2} /></div>
        </>
      )}

      <div class="overview-cards">
        <Card title="Needs you" count={needs.length} class="needs-card">
          {status.loading ? (
            <>{[0, 1].map((i) => <div class="needs-item" key={i}><Skeleton w="lg" /><Skeleton w="sm" /><Skeleton w="md" h="row" /></div>)}</>
          ) : status.error && !s ? (
            <InlineError error={status.error} />
          ) : needs.length === 0 ? (
            <EmptyState icon="check" title="Nothing needs you">New problems and decisions show up here.</EmptyState>
          ) : (
            needs.map((item) => <NeedsYouRow key={item.id} item={item} ctx={ctx} onDismiss={() => dismiss(item)} onDone={() => { void status.reload(); void activity.reload(); }} />)
          )}
        </Card>

        <LogCard activity={activity} ctx={ctx} />
      </div>
    </>
  );
}

// ---- Needs you ----------------------------------------------------------------------------

function NeedsYouRow({ item, ctx, onDismiss, onDone }: { item: T.NeedsYouItem; ctx: WordContext; onDismiss: () => void; onDone: () => void }) {
  const w = needsYouWords(item, ctx);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const run = async (b: NeedsYouButton) => {
    if (busy) return; // one action per item at a time (Dismiss included)
    setError(null);
    if (b.kind === 'open') { navigate(b.href); return; }
    if (b.kind === 'api' && b.action === 'dismiss') { onDismiss(); return; }
    setBusy(b.label);
    try {
      if (b.kind === 'reconnect') await startLinking(b.role);
      else {
        const res = await api.needsYou(item.id, b.action);
        if ('url' in res) { rememberLinking(item.params?.role); navigateAway(res.url); }
        else onDone();
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="needs-item">
      <div class="needs-text">
        <span class="needs-title">{w.title}</span>
        <span class="meta">{w.meta}</span>
      </div>
      <div class="needs-actions">
        {w.buttons.map((b) => (
          <Button key={b.label} size="sm" variant={b.primary ? 'tinted' : 'ghost'} pending={busy === b.label} onClick={() => void run(b)}>
            {b.label}
          </Button>
        ))}
      </div>
      {error ? <InlineError error={error} /> : null}
    </div>
  );
}

// ---- Log ------------------------------------------------------------------------------------

function useActivity() {
  const first = useResource(() => api.activity());
  const [more, setMore] = useState<T.ActivityEntry[]>([]);
  const [cursor, setCursor] = useState<number | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  // A reload starts a new generation: an older page still loading is dropped, not appended to the new first page.
  const gen = useRef(0);
  const inFlight = useRef(false);
  const next = cursor === undefined ? first.data?.next_cursor ?? null : cursor;
  return {
    ...first,
    entries: [...(first.data?.entries ?? []), ...more],
    hasMore: next !== null,
    loadingMore,
    moreError,
    reload: async () => {
      const mine = ++gen.current;
      const v = await first.reload();
      // Older pages are dropped only once the new first page is here (nothing blanks meanwhile).
      if (v !== null && mine === gen.current) { setMore([]); setCursor(undefined); setMoreError(null); }
      return v;
    },
    loadMore: async () => {
      if (next === null || inFlight.current) return;
      const mine = gen.current;
      inFlight.current = true;
      setLoadingMore(true);
      setMoreError(null);
      try {
        const page = await api.activity(next);
        if (mine !== gen.current) return;
        setMore((m) => [...m, ...page.entries]);
        setCursor(page.next_cursor);
      } catch (e) {
        if (mine === gen.current) setMoreError(e);
      } finally {
        inFlight.current = false;
        setLoadingMore(false);
      }
    },
  };
}

function LogCard({ activity, ctx }: { activity: ReturnType<typeof useActivity>; ctx: WordContext }) {
  const [all, setAll] = useState(false);
  const rows = all ? activity.entries : activity.entries.slice(0, LOG_ROWS);
  const canExpand = activity.entries.length > LOG_ROWS || activity.hasMore;

  // A failed background reload keeps the rows and the expand links; it says so under them.
  const staleError = activity.error && activity.data ? activity.error : null;
  const stale = staleError ? <InlineError error={staleError} onRetry={() => void activity.reload()} /> : null;
  let footer = null;
  if (!activity.loading && activity.data && canExpand) {
    const showAll = <button type="button" class="card-link" onClick={() => setAll(true)}>Show all</button>;
    footer = !all ? (
      stale ? <>{stale}{showAll}</> : showAll
    ) : (
      <div class="log-foot">
        {activity.hasMore && (
          <Button size="sm" variant="ghost" pending={activity.loadingMore} onClick={() => void activity.loadMore()}>Show older</Button>
        )}
        <button type="button" class="card-link" onClick={() => setAll(false)}>Show fewer</button>
        {activity.moreError ? <InlineError error={activity.moreError} /> : null}
        {stale}
      </div>
    );
  } else if (stale) footer = stale;

  return (
    <Card title="Log" class={all ? 'log-card' : 'log-card is-collapsed'} footer={footer}>
      {activity.loading ? (
        <>{Array.from({ length: LOG_ROWS }, (_, i) => <div class="log-row" key={i}><Skeleton h="icon" w="xs" /><Skeleton w="lg" /><Skeleton w="xs" /></div>)}</>
      ) : activity.error && !activity.data ? (
        <InlineError error={activity.error} onRetry={() => void activity.reload()} />
      ) : rows.length === 0 ? (
        <EmptyState icon="inbox" title="Nothing yet">What Calendula does shows up here: invitations sent, travel blocks made or moved.</EmptyState>
      ) : (
        rows.map((e) => {
          const w = activityWords(e, ctx);
          return (
            <div class="log-row" key={e.id}>
              <span class="log-icon"><Icon name={w.icon} size={14} strokeWidth={1.9} /></span>
              <span class="log-text">{w.text}</span>
              <time class="log-time" dateTime={new Date(e.at).toISOString()} title={new Date(e.at).toLocaleString()}>{whenPast(e.at, ctx.now)}</time>
            </div>
          );
        })
      )}
    </Card>
  );
}


export const page: PageDef = { id: 'overview', path: '/overview', title: 'Overview', icon: 'compass', key: '1', component: Overview, keywords: ['status', 'log', 'needs you'] };
