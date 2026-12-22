/**
 * Rule templates (UI-SPEC 2.5): list, create, rename, edit rules, set the default; delete
 * with undo. A template still in use answers 409 {count}: the row offers to move those
 * sources to another template first. The default can't be deleted (409 is_default).
 */
import { useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { BackLink, PageHeader } from '../../components/Page';
import { offerUndo } from '../../components/Snackbar';
import { Button, Card, Chip, EmptyState, InlineError, Select, Skeleton, TextField, Tooltip } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { errorText } from '../../wording';
import { DEFAULT_RULES, rulesSummary, sourceTitle, validTemplateName } from './logic';
import { fromPlain, RulesEditor } from './RulesEditor';
import { bumpSources } from './store';
import { cx } from '../../lib/cx';

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function TemplatesPage() {
  const tpls = useResource(() => api.templates());
  const sources = useResource(() => api.sources());
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleted, setDeleted] = useState<Array<{ t: T.Template; undo: () => Promise<void> }>>([]);

  const list = tpls.data?.templates ?? [];
  const update = (t: T.Template) => tpls.set((old) => old && { ...old, templates: old.templates.map((x) => (x.id === t.id ? t : x)) });

  const afterDelete = (t: T.Template, moved: Array<{ id: string; from: string }>) => {
    tpls.set((old) => old && { ...old, templates: old.templates.filter((x) => x.id !== t.id) });
    let done: Promise<void> | null = null;
    const undo = () => (done ??= (async () => {
      await api.restoreTemplate(t.id);
      for (const m of moved) await api.patchSource(m.id, { template_id: m.from });
      setDeleted((d) => d.filter((x) => x.t.id !== t.id));
      await Promise.all([tpls.reload(), sources.reload()]);
      bumpSources();
    })().catch((e) => { done = null; throw e; }));
    setDeleted((d) => [...d, { t, undo }]);
    if (moved.length) { void tpls.reload(); void sources.reload(); }
    offerUndo({ text: moved.length ? `Deleted ${t.name}, moved ${plural(moved.length, 'source')}` : `Deleted ${t.name}`, undo });
    return undo;
  };

  return (
    <>
      <BackLink to="/sources" label="Sources" />
      <PageHeader title="Rule templates" phone={<Button size="sm" variant="tinted" icon="plus" onClick={() => setCreating(true)}>New</Button>}>
        <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>New template</Button>
      </PageHeader>
      <p class="meta page-intro">Each source takes its rules from a template, and can change single rules for itself. Changing a template changes every source that uses it, except the rules a source set for itself.</p>

      {creating && (
        <NewTemplate templates={list} onCancel={() => setCreating(false)}
          onCreated={(t) => { tpls.set((old) => old && { ...old, templates: [...old.templates, t] }); setCreating(false); setOpen(t.id); }} />
      )}

      <Card class="tpl-card">
        {tpls.loading ? (
          [0, 1].map((i) => <div class="tpl-row" key={i}><div class="tpl-head"><Skeleton w="md" /><Skeleton w="lg" /></div></div>)
        ) : tpls.error && !tpls.data ? (
          <InlineError error={tpls.error} onRetry={() => void tpls.reload()} />
        ) : (
          <>
            {list.map((t) => (
              <TemplateRow key={t.id} t={t} all={list} sources={sources.data?.sources ?? []} open={open === t.id}
                onToggle={() => setOpen(open === t.id ? null : t.id)} onChanged={update}
                onDefault={async () => { await api.patchTemplate(t.id, { is_default: true }); await tpls.reload(); }}
                onDeleted={afterDelete} reloadSources={() => sources.reload()} />
            ))}
            {deleted.map((d) => <DeletedTemplate key={d.t.id} t={d.t} undo={d.undo} />)}
            {list.length === 0 && deleted.length === 0 && <EmptyState title="No templates">Create one with New template.</EmptyState>}
          </>
        )}
      </Card>
    </>
  );
}

function NewTemplate({ templates, onCancel, onCreated }: { templates: T.Template[]; onCancel: () => void; onCreated: (t: T.Template) => void }) {
  const [name, setName] = useState('');
  const [from, setFrom] = useState(templates.find((t) => t.is_default)?.id ?? '');
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    const bad = validTemplateName(name);
    setNameError(bad);
    if (bad) return;
    setBusy(true);
    setError(null);
    try {
      const rules = templates.find((t) => t.id === from)?.rules ?? DEFAULT_RULES;
      onCreated(await api.addTemplate({ name: name.trim(), rules }));
    } catch (err) {
      if (err instanceof ApiError && err.field === 'name') setNameError('Use 1 to 60 characters.');
      else setError(err);
      setBusy(false);
    }
  };
  return (
    <form class="card new-tpl" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <div class="new-tpl-fields">
        <TextField label="Name" value={name} onChange={(v) => { setName(v); setNameError(null); }} error={nameError} placeholder="Weekends only" />
        {templates.length > 0 && (
          <Select label="Start with the rules of" value={from} onChange={setFrom}
            options={[...templates.map((t) => ({ value: t.id, label: t.name })), { value: '', label: 'The built-in defaults' }]} />
        )}
      </div>
      {error ? <InlineError error={error} /> : null}
      <div class="form-actions">
        <Button type="submit" variant="primary" pending={busy}>Create</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function TemplateRow({ t, all, sources, open, onToggle, onChanged, onDefault, onDeleted, reloadSources }: {
  t: T.Template; all: T.Template[]; sources: T.Source[]; open: boolean;
  onToggle: () => void; onChanged: (t: T.Template) => void; onDefault: () => Promise<void>;
  onDeleted: (t: T.Template, moved: Array<{ id: string; from: string }>) => void; reloadSources: () => Promise<unknown>;
}) {
  const [renaming, setRenaming] = useState(false);
  const [blocked, setBlocked] = useState<number | null>(null);
  const [busy, setBusy] = useState<'default' | 'delete' | null>(null);
  const [error, setError] = useState<unknown>(null);

  const del = async () => {
    setBusy('delete');
    setError(null);
    try {
      await api.deleteTemplate(t.id);
      onDeleted(t, []);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict' && typeof e.params.count === 'number' && e.params.count > 0) {
        setBlocked(e.params.count);
        void reloadSources();
      } else setError(e);
    } finally {
      setBusy(null);
    }
  };
  const makeDefault = async () => {
    setBusy('default');
    setError(null);
    try { await onDefault(); } catch (e) { setError(e); } finally { setBusy(null); }
  };

  return (
    <div class={cx('tpl-row', open && 'is-open')}>
      <div class="tpl-head">
        <button type="button" class="tpl-toggle" aria-expanded={open} onClick={onToggle}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={15} />
        </button>
        <div class="tpl-main">
          {renaming ? (
            <RenameTemplate t={t} onDone={(n) => { if (n) onChanged(n); setRenaming(false); }} />
          ) : (
            <span class="tpl-name">
              <button type="button" class="tpl-name-btn" onClick={onToggle}>{t.name}</button>
              {t.is_default && <Tooltip text="The default: new sources get this template"><Chip>For new sources</Chip></Tooltip>}
            </span>
          )}
          <span class="meta">{t.used_by ? `Used by ${plural(t.used_by, 'source')}` : 'Not used'} · {rulesSummary(t.rules)}</span>
        </div>
        <div class="tpl-actions">
          {!t.is_default && (
            <Tooltip text="New sources get this template">
              <Button size="sm" variant="ghost" pending={busy === 'default'} onClick={() => void makeDefault()}>Make default</Button>
            </Tooltip>
          )}
          <Tooltip text="Rename">
            <button type="button" class="icon-btn" aria-label={`Rename ${t.name}`} onClick={() => setRenaming(true)}><Icon name="pencil" size={15} /></button>
          </Tooltip>
          <Tooltip text={t.is_default ? 'The default template can’t be deleted. Make another one the default first.' : 'Delete template'}>
            <button type="button" class="icon-btn" aria-label={`Delete ${t.name}`} disabled={t.is_default || busy === 'delete'} onClick={() => void del()}>
              <Icon name="trash" size={15} />
            </button>
          </Tooltip>
        </div>
      </div>
      {error ? <div class="tpl-error"><InlineError error={error} /></div> : null}
      {blocked !== null && (
        <MoveOffer t={t} count={blocked} all={all} sources={sources.filter((s) => s.template_id === t.id)}
          onCancel={() => setBlocked(null)} onDone={(moved) => { setBlocked(null); onDeleted(t, moved); bumpSources(); }} />
      )}
      {open && (
        <div class="tpl-rules">
          {t.used_by > 0 && <p class="meta tpl-note">Changes apply to {plural(t.used_by, 'source')} at once, except rules a source set for itself.</p>}
          <RulesEditor rules={fromPlain(t.rules)} onSet={async (field, value) => { onChanged(await api.patchTemplate(t.id, { rules: { [field]: value } })); bumpSources(); }} />
        </div>
      )}
    </div>
  );
}

function RenameTemplate({ t, onDone }: { t: T.Template; onDone: (n: T.Template | null) => void }) {
  const [name, setName] = useState(t.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    const bad = validTemplateName(name);
    if (bad) { setError(bad); return; }
    if (name.trim() === t.name) { onDone(null); return; }
    setBusy(true);
    try { onDone(await api.patchTemplate(t.id, { name: name.trim() })); } catch (err) { setError(errorText(err)); setBusy(false); }
  };
  return (
    <form class="tpl-rename" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone(null)}>
      <TextField label="Name" hideLabel value={name} onChange={(v) => { setName(v); setError(null); }} error={error} />
      <Button type="submit" size="sm" variant="primary" pending={busy}>Save</Button>
      <Button size="sm" variant="ghost" onClick={() => onDone(null)}>Cancel</Button>
    </form>
  );
}

/** In use: move its sources to another template, then delete (Undo moves them back). */
function MoveOffer({ t, count, all, sources, onCancel, onDone }: {
  t: T.Template; count: number; all: T.Template[]; sources: T.Source[];
  onCancel: () => void; onDone: (moved: Array<{ id: string; from: string }>) => void;
}) {
  const others = all.filter((x) => x.id !== t.id);
  const [target, setTarget] = useState(others.find((x) => x.is_default)?.id ?? others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const names = sources.map(sourceTitle);

  const run = async () => {
    setBusy(true);
    setError(null);
    const moved: Array<{ id: string; from: string }> = [];
    try {
      for (const s of sources) {
        await api.patchSource(s.id, { template_id: target });
        moved.push({ id: s.id, from: t.id });
      }
      await api.deleteTemplate(t.id);
      onDone(moved);
    } catch (e) {
      // Put back what moved, so nothing is left half done.
      for (const m of moved) await api.patchSource(m.id, { template_id: m.from }).catch(() => undefined);
      setError(e);
      setBusy(false);
    }
  };

  return (
    <div class="move-offer" role="alert">
      <p>
        <strong>{t.name}</strong> is still used by {plural(count, 'source')}{names.length ? `: ${names.join(', ')}` : ''}.
        {others.length ? ` Move ${count === 1 ? 'it' : 'them'} to another template first:` : ` Create another template to move ${count === 1 ? 'it' : 'them'} to first.`}
      </p>
      {others.length > 0 && (
        <div class="move-controls">
          <Select label="Move to" hideLabel value={target} onChange={setTarget} options={others.map((x) => ({ value: x.id, label: x.name }))} />
          <Button variant="primary" size="sm" pending={busy} onClick={() => void run()}>Move and delete</Button>
          <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        </div>
      )}
      {others.length === 0 && <Button variant="ghost" size="sm" onClick={onCancel}>Close</Button>}
      {error ? <InlineError error={error} /> : null}
    </div>
  );
}

function DeletedTemplate({ t, undo }: { t: T.Template; undo: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try { await undo(); } catch (e) { setError(e); setBusy(false); }
  };
  return (
    <div class="tpl-row is-deleted">
      <div class="tpl-head">
        <span class="deleted-icon"><Icon name="trash" size={14} /></span>
        <div class="tpl-main">
          <span class="tpl-name">Deleted {t.name}</span>
          <span class="meta">Undo brings it back, and moves back any sources that were moved.</span>
        </div>
        <Button size="sm" variant="tinted" icon="undo" pending={busy} onClick={() => void run()}>Undo</Button>
      </div>
      {error ? <div class="tpl-error"><InlineError error={error} /></div> : null}
    </div>
  );
}

