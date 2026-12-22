/**
 * Settings › Advanced (UI-SPEC 2.7): invitations config (GET/PATCH /invitations/config) and
 * System (GET /system): errors in detail, the job queue, recent runs, API use this month,
 * watched calendars. The backend has no export or delete-all endpoint yet, so neither shows.
 */
import { useEffect, useState } from 'preact/hooks';
import { api } from '../../api/client';
import type * as T from '../../api/types';
import { AppLink, BackLink, PageHeader } from '../../components/Page';
import { Card, Chip, EmptyState, IconButton, InlineError, Skeleton, Slider, TextField, Tooltip, useVisibleInterval } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { useSaves } from '../../lib/saves';
import { hhmm, whenPast } from '../../lib/time';
import { apiName, errorText, jobKindName, jobStatusText, reasonText, ROLE_NAME } from '../../wording';
import { count, dueText, durationText } from './logic';

export function Advanced() {
  const sys = useResource(() => api.system());
  const [asOf, setAsOf] = useState<number | null>(null);
  useEffect(() => { if (sys.data) setAsOf(Date.now()); }, [sys.data]);
  useVisibleInterval(() => { void sys.reload(); }, 60_000);
  const now = Date.now();
  const d = sys.data;
  const dead = d?.queue.filter((j) => j.status === 'dead') ?? [];
  const waiting = d?.queue.filter((j) => j.status !== 'dead') ?? [];
  const calErrors = d?.calendars.filter((c) => c.last_error_code) ?? [];

  const refresh = (
    <>
      {/* A refresh that failed says so in place, with the time of what's still shown. */}
      <span class="meta">
        {sys.error && d ? <span class="stale-note" title={errorText(sys.error)}>Couldn’t refresh · as of <time>{asOf ? hhmm(asOf) : ''}</time></span>
          : asOf ? <>As of <time>{hhmm(asOf)}</time></> : null}
      </span>
      <IconButton icon="refresh-cw" label="Refresh" onClick={() => void sys.reload()} class={sys.refreshing ? 'is-busy' : undefined} />
    </>
  );

  const body = (render: (d: T.SystemInfo) => preact.ComponentChildren, rows = 2) =>
    sys.loading ? Array.from({ length: rows }, (_, i) => <div class="sys-row" key={i}><Skeleton w="lg" /><Skeleton w="sm" /></div>)
      : sys.error && !d ? <InlineError error={sys.error} onRetry={() => void sys.reload()} />
      : render(d!);

  return (
    <>
      <BackLink to="/settings" label="Settings" />
      <PageHeader title="Advanced" phone={refresh}>{refresh}</PageHeader>

      <InvitationsConfigCard />

      <Card title="Errors" count={dead.length + calErrors.length} class="settings-card">
        {body(() => dead.length + calErrors.length === 0 ? (
          <EmptyState icon="check" title="No errors">Failed background tasks and calendars that can’t be read show up here.</EmptyState>
        ) : (
          <>
            {dead.map((j) => (
              <div class="sys-row sys-error" key={`j${j.id}`}>
                <div class="sys-main">
                  <span class="set-label">{jobKindName(j.kind)} failed</span>
                  <span class="meta">
                    {j.last_error_code ? reasonText(j.last_error_code) : 'No error recorded'} · after {j.attempts} of {j.max_attempts} tries
                    {j.last_error_at ? ` · ${whenPast(j.last_error_at, now)}` : ''}
                  </span>
                </div>
                <code class="sys-code">{j.kind}{j.last_error_code ? ` · ${j.last_error_code}` : ''}</code>
              </div>
            ))}
            {calErrors.map((c) => (
              <div class="sys-row sys-error" key={c.calendar_key}>
                <div class="sys-main">
                  <span class="set-label">Can’t read a calendar in the {roleName(c.role)}</span>
                  <span class="meta">{reasonText(c.last_error_code!)}{c.last_checked_at ? ` · last tried ${whenPast(c.last_checked_at, now)}` : ''}</span>
                </div>
                <code class="sys-code">{c.calendar_key} · {c.last_error_code}</code>
              </div>
            ))}
            <p class="sys-foot meta">Retry a failed task from Needs you on the Overview.</p>
          </>
        ))}
      </Card>

      <Card title="Queue" count={waiting.length} class="settings-card">
        {body(() => waiting.length === 0 ? <EmptyState icon="check" title="Nothing waiting" /> : (
          <>
            {waiting.map((j) => (
              <div class="sys-row" key={j.id}>
                <div class="sys-main">
                  <span class="set-label">{jobKindName(j.kind)}</span>
                  <span class="meta">
                    {j.status === 'running' ? 'Running now' : dueText(j.due_at, now)}
                    {j.attempts > 0 ? ` · try ${j.attempts + 1} of ${j.max_attempts}` : ''}
                    {j.last_error_code ? ` · last time: ${reasonText(j.last_error_code).toLowerCase()}` : ''}
                  </span>
                </div>
                {j.status === 'running' ? <Chip>{jobStatusText(j.status)}</Chip> : <span />}
                <code class="sys-code">{j.kind}</code>
              </div>
            ))}
          </>
        ), 3)}
      </Card>

      <div class="sys-pair">
        <Card title="Recent runs" class="settings-card">
          {body(() => d!.runs.length === 0 ? <EmptyState title="No runs yet" /> : (
            <div class="runs" role="table" aria-label="Recent runs">
              <div class="runs-row runs-head meta" role="row"><span role="columnheader">Started</span><span role="columnheader">Took</span><span role="columnheader">Tasks</span><span role="columnheader">Requests</span></div>
              {d!.runs.slice(0, 10).map((r) => (
                <div class="runs-row num" key={r.id} role="row">
                  <span role="cell">{whenPast(r.started_at, now) === hhmm(r.started_at) ? hhmm(r.started_at) : `${whenPast(r.started_at, now)} ${hhmm(r.started_at)}`}</span>
                  <span role="cell">{r.finished_at ? durationText(r.finished_at - r.started_at) : 'running'}</span>
                  <span role="cell">{r.jobs_done}{r.jobs_failed ? <span class="runs-failed"> · {r.jobs_failed} failed</span> : ''}</span>
                  <span role="cell">{r.requests_used}</span>
                </div>
              ))}
            </div>
          ), 4)}
        </Card>

        <Card title="API use this month" class="settings-card">
          {body(() => d!.api_usage.length === 0 ? <EmptyState title="Nothing used yet this month" /> : (
            <>
              {[...d!.api_usage].sort((a, b) => b.count - a.count).map((u) => (
                <div class="usage-row" key={u.api}>
                  <span>{apiName(u.api)}</span>
                  <span class="num usage-count">{count(u.count)}</span>
                </div>
              ))}
            </>
          ), 4)}
        </Card>
      </div>

      <Card title="Watched calendars" class="settings-card">
        {body(() => d!.calendars.length === 0 ? <EmptyState title="No calendars watched yet" /> : (
          <>
            {d!.calendars.map((c) => (
              <div class="sys-row" key={c.calendar_key}>
                <div class="sys-main">
                  <span class="set-label">{calendarName(c.calendar_key)}</span>
                  <span class="meta">
                    {c.last_checked_at ? `Checked ${whenPast(c.last_checked_at, now)}` : 'Not checked yet'}
                    {c.last_changed_at ? ` · last change ${whenPast(c.last_changed_at, now)}` : ''}
                  </span>
                </div>
                {c.last_error_code ? <Chip tone="warn" icon="alert">{reasonText(c.last_error_code)}</Chip> : <Chip icon="check">Working</Chip>}
              </div>
            ))}
          </>
        ))}
      </Card>
    </>
  );
}

const roleName = (r: string) => (r === 'main' || r === 'sender' ? ROLE_NAME[r] : `${r} account`);

/** "main:primary" → "Main account · primary calendar". */
function calendarName(key: string): string {
  const [role, ...rest] = key.split(':');
  const cal = rest.join(':');
  const who = role === 'main' ? 'Main account' : role === 'sender' ? 'Sender account' : role ?? '';
  return cal === 'primary' ? `${who} · own calendar` : `${who} · ${cal}`;
}

// ---- Invitations config ----------------------------------------------------------------------

type ConfigPatch = Parameters<typeof api.patchInvitationsConfig>[0];

function InvitationsConfigCard() {
  const cfg = useResource(() => api.invitationsConfig());
  const [draft, setDraft] = useState<Record<string, string>>({});
  const saves = useSaves<T.InvitationsConfig>((v) => cfg.set(v));
  const dropDraft = (key: string, unless?: string) =>
    setDraft((d) => { if (!(key in d) || (unless !== undefined && d[key] !== unless)) return d; const n = { ...d }; delete n[key]; return n; });

  const save = (key: keyof ConfigPatch, value: unknown) => saves.save(key, () => api.patchInvitationsConfig({ [key]: value } as ConfigPatch));

  const c = cfg.data;
  const text = (key: 'relay_calendar' | 'landing_calendar' | 'invite_address', label: string, hint: string, nullable = false) => {
    const stored = c?.[key] ?? '';
    const v = draft[key] ?? stored;
    const commit = async () => {
      if (draft[key] === undefined) return;
      // Back to what's stored: nothing to save, and an old error no longer applies.
      if (v.trim() === stored) { dropDraft(key); saves.clearError(key); return; }
      // Saved: the field shows the stored value again, unless it was edited once more meanwhile.
      if (await save(key, nullable && !v.trim() ? null : v.trim())) dropDraft(key, v);
    };
    const err = saves.error(key);
    return (
      <div class="cfg-field">
        <TextField label={label} value={v} hint={saves.pending(key) ? 'Saving…' : hint}
          error={err ? errorText(err) : null}
          onChange={(x) => setDraft((d) => ({ ...d, [key]: x }))} onBlur={() => void commit()} />
      </div>
    );
  };
  const paceError = saves.error('pace_per_hour');

  return (
    <Card title="Invitations" class="settings-card">
      {cfg.loading ? (
        <div class="cfg-grid">{[0, 1, 2, 3].map((i) => <div class="cfg-field" key={i}><Skeleton w="sm" /><Skeleton h="row" /></div>)}</div>
      ) : cfg.error && !c ? (
        <InlineError error={cfg.error} onRetry={() => void cfg.reload()} />
      ) : c ? (
        <>
          <div class="cfg-grid">
            {text('relay_calendar', 'Sent from', 'The sender account’s calendar that holds the copies. “primary” is its own calendar.')}
            {text('landing_calendar', 'Answers read from', 'The main account’s calendar the invitations land in. “primary” is its own calendar.')}
            {text('invite_address', 'Invite address', 'Leave empty to invite the main account itself.', true)}
            <div class="cfg-field">
              <Slider label="Pace" value={c.pace_per_hour} min={1} max={200} unit="an hour" pending={saves.pending('pace_per_hour')}
                onChange={(v) => void save('pace_per_hour', v)} />
              <span class={paceError ? 'field-msg is-error' : 'field-msg'} aria-live="polite">
                {paceError ? errorText(paceError) : 'New invitations go out at most this fast, to stay clear of Gmail’s limits.'}
              </span>
            </div>
          </div>
          <div class="cfg-readonly">
            <Tooltip text="Made by Calendula; set by the backend"><span class="meta">Maybe calendar</span></Tooltip>
            <code class="sys-code">{c.maybe_calendar ?? 'not made yet'}</code>
            <Tooltip text="Adopted from the sender account; set by the backend"><span class="meta">Optional calendar</span></Tooltip>
            <code class="sys-code">{c.optional_calendar ?? 'not found yet'}</code>
            <Tooltip text="The installation’s time zone, also used for quiet hours"><span class="meta">Time zone</span></Tooltip>
            <span class="cfg-tz"><code class="sys-code">{c.timezone}</code> <AppLink to="/travel" class="link-quiet">Change in Travel › Advanced</AppLink></span>
          </div>
        </>
      ) : null}
    </Card>
  );
}
