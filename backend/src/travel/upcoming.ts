import type { ReasonCode } from '../api/reasons';
import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { openJson } from '../crypto/seal';
import type { RouteMode } from './geo';
import { isoWithOffset } from './timezone';
import type { EventKind, OverrideMode, TripCategory } from './trip';

/**
 * The UI's list of upcoming events with (or without) travel blocks, written by each run.
 * Title and the rest are sealed as one value per event and purged once the event has
 * passed or left the window: the same exception as the invitations cache (PLAN 3.1).
 */
export interface Span {
  start: number;
  end: number;
}

export interface UpcomingView {
  title: string;
  category: TripCategory | null;
  /** Where a trip arrives (the text after the arrow), when there is one. */
  arrival: string | null;
  decided_by: EventKind['source'];
  maybe: boolean;
  blocks: { outbound: Span | null; buffer: Span | null; return: Span | null };
  /** Why a leg has no block; null where a block was made (or, for the return, one wasn't due). */
  reasons: { outbound: ReasonCode | null; return: ReasonCode | null };
  /** The mode each block's time is for (a fallback is 'drive'); null where there's no block. Missing in views sealed before travel modes. */
  modes?: { outbound: RouteMode | null; return: RouteMode | null };
  /** A work event (work calendar or keyword). Missing in views sealed before work. */
  work?: boolean;
  /** Its place is the work address: it had none, or one no map finds. */
  at_work_address?: boolean;
}

export const upcomingCtx = (key: string) => `travel_upcoming/${key}/view`;

interface Row {
  event_key: string;
  start_ms: number;
  end_ms: number;
  view_sealed: string;
}

export async function upcomingList(sql: Sql, keys: KeyRing, tz: string, now: number, horizonMs: number) {
  const rows = sql.all<Row>('SELECT * FROM travel_upcoming WHERE end_ms > ? AND start_ms <= ? ORDER BY start_ms, event_key', now, now + horizonMs);
  const overrides = new Map(sql.all<{ event_key: string; mode: OverrideMode }>('SELECT event_key, mode FROM travel_overrides')
    .map((r) => [r.event_key, r.mode]));
  const iso = (t: number) => isoWithOffset(t, tz);
  const span = (x: Span | null) => (x ? { start: iso(x.start), end: iso(x.end) } : null);
  const out = [];
  for (const r of rows) {
    const v = await openJson<UpcomingView>(keys, r.view_sealed, upcomingCtx(r.event_key));
    out.push({
      key: r.event_key,
      start: iso(r.start_ms),
      end: iso(r.end_ms),
      title: v.title,
      category: v.category,
      arrival: v.arrival,
      maybe: v.maybe,
      override: overrides.get(r.event_key) ?? 'auto',
      decided_by: v.decided_by,
      blocks: { outbound: span(v.blocks.outbound), buffer: span(v.blocks.buffer), return: span(v.blocks.return) },
      reasons: v.reasons,
      // The mode to show for the event: its outbound block's, else its return block's.
      mode: v.modes?.outbound ?? v.modes?.return ?? null,
      modes: { outbound: v.modes?.outbound ?? null, return: v.modes?.return ?? null },
      work: v.work ?? false,
      at_work_address: v.at_work_address ?? false,
    });
  }
  return out;
}
