/**
 * "+ Add source" (UI-SPEC 2.2): a sender calendar not used yet, an iCal link, or a regular
 * event. An inline panel under the header (it opens where the user asked for it).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import { poll } from '../../api/poll';
import type * as T from '../../api/types';
import { AppLink } from '../../components/Page';
import { Button, EmptyState, IconButton, InlineError, PendingNote, Segmented, Select, Skeleton, TextField, Tooltip } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { pendingText } from '../../wording';
import { checkIcalUrl } from './logic';
import { ColorDot } from './parts';
import { RegularEventForm } from './RegularEvent';

export type AddTab = 'calendar' | 'ical' | 'regular';

export interface AddSourceProps {
  tab: AddTab;
  onTab: (t: AddTab) => void;
  templates: T.Templates | null;
  onAdded: (s: T.SourceDetail) => void;
  onClose: () => void;
}

export function AddSource({ tab, onTab, templates, onAdded, onClose }: AddSourceProps) {
  const [templateId, setTemplateId] = useState<string>('');
  const tplId = templateId || templates?.default_id || '';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const tplPicker = templates && templates.templates.length > 1 && tab !== 'regular' ? (
    <Select label="Rules from" value={tplId} onChange={setTemplateId}
      options={templates.templates.map((t) => ({ value: t.id, label: t.name }))} />
  ) : null;

  return (
    <section class="card add-panel" aria-label="Add a source">
      <header class="card-head">
        <h2>Add a source</h2>
        <Segmented label="What to add" value={tab} onChange={onTab} class="add-tabs" options={[
          { id: 'calendar', label: 'Sender calendar' },
          { id: 'ical', label: 'iCal link' },
          { id: 'regular', label: 'Regular event' },
        ]} />
        <div class="card-actions"><IconButton icon="x" label="Close" shortcut="Esc" onClick={onClose} /></div>
      </header>
      <div class="add-body">
        {tab === 'calendar' && <CalendarPick templateId={tplId} picker={tplPicker} onAdded={onAdded} />}
        {tab === 'ical' && <IcalForm templateId={tplId} picker={tplPicker} onAdded={onAdded} />}
        {tab === 'regular' && (
          <>
            <p class="meta add-intro">A repeating event, such as a weekly bar night, made in the sender’s Optional calendar. It then comes in like any other event.</p>
            <RegularEventForm onDone={onClose} />
          </>
        )}
      </div>
    </section>
  );
}

function CalendarPick({ templateId, picker, onAdded }: { templateId: string; picker: ComponentChildren; onAdded: (s: T.SourceDetail) => void }) {
  const cals = useResource(() => api.senderCalendars());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; e: unknown } | null>(null);

  // The first read of the sender's list runs in the background: wait for it.
  useEffect(() => {
    if (!cals.data?.pending) return;
    const h = poll(() => api.senderCalendars(), undefined, { onUpdate: (v) => cals.set(v as T.SenderCalendars) });
    return () => h.cancel();
  }, [!!cals.data?.pending]);

  const add = async (c: T.SenderCalendar) => {
    setBusy(c.calendar_id);
    setError(null);
    try {
      const res = await api.addSource({ kind: 'calendar', calendar_id: c.calendar_id, ...(templateId ? { template_id: templateId } : {}) });
      if ('id' in res) onAdded(res);
      void cals.reload();
    } catch (e) {
      setError({ id: c.calendar_id, e });
    } finally {
      setBusy(null);
    }
  };

  const list = cals.data?.calendars ?? [];
  const free = list.filter((c) => !c.source_id);
  const used = list.filter((c) => c.source_id);
  return (
    <div class="add-cal">
      <div class="add-toolbar">
        <span class="meta">{cals.data ? (free.length ? `${free.length} not used yet` : list.length ? 'All of them are sources already' : '') : ''}</span>
        {picker}
      </div>
      {cals.loading ? (
        <div class="cal-list">{[0, 1, 2].map((i) => <div class="cal-row" key={i}><Skeleton w="md" /><Skeleton w="xs" h="row" /></div>)}</div>
      ) : cals.error && !cals.data ? (
        <InlineError error={cals.error} onRetry={() => void cals.reload()} />
      ) : cals.data?.pending && list.length === 0 ? (
        <div class="cal-list"><div class="cal-row"><PendingNote>{pendingText(cals.data.pending)}</PendingNote></div></div>
      ) : list.length === 0 ? (
        <EmptyState icon="calendar" title="No calendars in the sender account">
          Subscribe to a calendar there, or <SettingsLink>check the connection in Settings</SettingsLink>.
        </EmptyState>
      ) : (
        <div class="cal-list">
          {[...free, ...used].map((c) => (
            <div class={c.source_id ? 'cal-row is-used' : 'cal-row'} key={c.calendar_id}>
              <ColorDot color={c.color} />
              <span class="cal-name">{c.name ?? c.calendar_id}{c.is_optional && <span class="meta"> · your regular events</span>}</span>
              {c.source_id ? (
                <Tooltip text="Already a source: open it">
                  <AppLink class="link-quiet" to={`/sources/${encodeURIComponent(c.source_id)}`}>Already added</AppLink>
                </Tooltip>
              ) : (
                <Button size="sm" variant="tinted" icon="plus" pending={busy === c.calendar_id} disabled={!!busy && busy !== c.calendar_id} onClick={() => void add(c)}>Add</Button>
              )}
              {error?.id === c.calendar_id && <div class="cal-error"><AddError error={error.e} /></div>}
            </div>
          ))}
        </div>
      )}
      <p class="meta add-foot">Missing one? Subscribe to it in the sender account; it’s added on its own within a few hours. <SettingsLink>Manage calendars in Settings › Google accounts</SettingsLink></p>
    </div>
  );
}

function IcalForm({ templateId, picker, onAdded }: { templateId: string; picker: ComponentChildren; onAdded: (s: T.SourceDetail) => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: Event) => {
    e.preventDefault();
    const c = checkIcalUrl(url);
    setUrlError('error' in c ? c.error : null);
    setNameError(name.trim().length > 100 ? 'At most 100 characters.' : null);
    if ('error' in c || name.trim().length > 100) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.addSource({ kind: 'ical', url: c.url, name: name.trim() || null, ...(templateId ? { template_id: templateId } : {}) });
      if ('id' in res) { onAdded(res); setUrl(''); setName(''); }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid' && err.field === 'url') setUrlError('Calendula doesn’t accept this link. It needs to be a public https:// or webcal:// address.');
      else if (err instanceof ApiError && err.code === 'invalid' && err.field === 'name') setNameError('At most 100 characters.');
      else setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="ical-form" onSubmit={submit} noValidate>
      <div class="ical-fields">
        <TextField class="ical-url" label="Link" type="url" value={url} placeholder="webcal://… or https://….ics" autoComplete="off"
          onChange={(v) => { setUrl(v); if (urlError) setUrlError(null); }} error={urlError}
          hint="The calendar’s “subscribe” or “iCal” link." onBlur={() => url.trim() && setUrlError(((r) => ('error' in r ? r.error : null))(checkIcalUrl(url)))} />
        <TextField class="ical-name" label="Name (optional)" value={name} onChange={setName} error={nameError} placeholder="From the calendar if empty" />
      </div>
      {error ? <AddError error={error} /> : null}
      <div class="form-actions">
        <Button type="submit" variant="primary" icon="plus" pending={busy}>Add link</Button>
        {picker}
      </div>
    </form>
  );
}

function AddError({ error }: { error: unknown }) {
  if (error instanceof ApiError && error.code === 'conflict' && error.params.source_id) {
    const href = `/sources/${encodeURIComponent(String(error.params.source_id))}`;
    return (
      <InlineError>
        This is already a source. <AppLink to={href}>Open it</AppLink>
      </InlineError>
    );
  }
  return <InlineError error={error} />;
}

export function SettingsLink({ children }: { children: ComponentChildren }) {
  return <AppLink to="/settings">{children}</AppLink>;
}
