import { openJson, sealJson } from '../crypto/seal';
import type { KeyRing } from '../crypto/keys';
import type { Sql } from '../brain/sql';
import type { CalendarEvent, ConnectionRole } from '../google/types';

/**
 * What the calendar page changed, so it can be undone for 7 days. One entry is one thing you
 * did (moving nine events is one entry); it holds, per event, the fields before and after.
 */
export const HISTORY_MS = 7 * 86_400_000;

/** The event fields an edit can touch, as Google writes them; '' or null = empty. */
export type Fields = Partial<Pick<CalendarEvent, 'summary' | 'location' | 'description' | 'start' | 'end' | 'recurrence' | 'transparency'>> & {
  colorId?: string | null;
  reminders?: CalendarEvent['reminders'];
  /** Your own answer (a guest entry in Google). */
  answer?: string;
};

export type Change = {
  role: ConnectionRole;
  cal: string;
  id: string;
  /** When the event starts, to find it again on the page. */
  at: number;
  /** Set once undone (an undo may take several requests). */
  undone?: boolean;
  /** The undo or redo left it alone: it was changed since, or is gone. */
  skipped?: boolean;
} & (
  | { t: 'patch'; a: Fields; b: Fields }
  | { t: 'move'; to: string }
  | { t: 'create' }
  | { t: 'delete' }
);

export interface Entry {
  id: string;
  session: string;
  at: number;
  undone: boolean;
  label: string;
  changes: Change[];
}

interface Row { id: string; session: string; at: number; sealed: string; undone: number }
type Store = { sql: Sql; keys: KeyRing; now(): number };
const ctx = (id: string) => `calendar_history/${id}`;

async function fromRow(s: Store, r: Row): Promise<Entry> {
  const body = await openJson<{ label: string; changes: Change[] }>(s.keys, r.sealed, ctx(r.id));
  return { id: r.id, session: r.session, at: r.at, undone: r.undone === 1, ...body };
}

export function purgeHistory(s: Pick<Store, 'sql' | 'now'>): void {
  s.sql.run('DELETE FROM calendar_history WHERE at < ?', s.now() - HISTORY_MS);
}

export async function listEntries(s: Store): Promise<Entry[]> {
  purgeHistory(s);
  return Promise.all(s.sql.all<Row>('SELECT * FROM calendar_history ORDER BY at DESC, rowid DESC').map((r) => fromRow(s, r)));
}

export async function getEntry(s: Store, id: string): Promise<Entry | null> {
  const r = s.sql.one<Row>('SELECT * FROM calendar_history WHERE id = ? AND at >= ?', id, s.now() - HISTORY_MS);
  return r ? fromRow(s, r) : null;
}

export async function saveEntry(s: Store, e: Entry): Promise<void> {
  if (e.changes.length === 0) {
    s.sql.run('DELETE FROM calendar_history WHERE id = ?', e.id);
    return;
  }
  s.sql.run(
    `INSERT INTO calendar_history (id, session, at, sealed, undone) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET at = excluded.at, sealed = excluded.sealed, undone = excluded.undone`,
    e.id, e.session, e.at, await sealJson(s.keys, { label: e.label, changes: e.changes }, ctx(e.id)), e.undone ? 1 : 0
  );
}

/** Points earlier entries at events that got a new name, so they can still be undone. */
export async function renameInHistory(s: Store, rename: (id: string) => string | null): Promise<void> {
  for (const e of await listEntries(s)) {
    let some = false;
    for (const c of e.changes) {
      const id = rename(c.id);
      if (id && id !== c.id) { c.id = id; some = true; }
    }
    if (some) await saveEntry(s, e);
  }
}

/** Whether two values of a field mean the same to you ('' = missing; times compared as moments). */
export function sameField(key: string, x: unknown, y: unknown): boolean {
  if (key === 'start' || key === 'end') {
    const v = (t: unknown) => {
      const d = t as CalendarEvent['start'] | null | undefined;
      return d?.dateTime ? String(Date.parse(d.dateTime)) : d?.date ?? '';
    };
    return v(x) === v(y);
  }
  if (key === 'transparency') return (x ?? 'opaque') === (y ?? 'opaque');
  if (key === 'reminders') {
    const v = (r: unknown) => {
      const m = r as CalendarEvent['reminders'];
      if (!m || m.useDefault) return 'default';
      return JSON.stringify((m.overrides ?? []).map((o) => `${o.minutes}${o.method}`).sort());
    };
    return v(x) === v(y);
  }
  return JSON.stringify(x || '') === JSON.stringify(y || '');
}

/**
 * Adds changes to an entry. Repeating the same action keeps the first "before" and takes the
 * latest "after"; what ends up where it was drops out.
 */
export function mergeChanges(into: Change[], more: Change[]): Change[] {
  const out = into.map((c) => ({ ...c }));
  for (const c of more) {
    const old = out.find((o) => o.t === c.t && o.role === c.role && o.id === c.id);
    if (c.t === 'patch' && old?.t === 'patch') {
      old.a = { ...c.a, ...old.a };
      old.b = { ...old.b, ...c.b };
      old.at = c.at;
    } else if (c.t === 'move' && old?.t === 'move') old.to = c.to;
    else if (!old) out.push({ ...c });
  }
  return out.filter((c) => {
    if (c.t === 'move') return c.to !== c.cal;
    if (c.t !== 'patch') return true;
    for (const k of Object.keys(c.b) as Array<keyof Fields>) {
      if (sameField(k, c.a[k], c.b[k])) { delete c.a[k]; delete c.b[k]; }
    }
    return Object.keys(c.b).length > 0;
  });
}
