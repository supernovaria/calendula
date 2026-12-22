/**
 * The travel settings on this page: GET /travel once, PATCH per change (serialised, so two
 * quick changes never race), the stored result shown (honest state), and a poll while the
 * backend is still planning or setting a colour.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import { poll, type PollHandle } from '../../api/poll';
import type * as T from '../../api/types';
import { useResource } from '../../lib/resource';
import { errorText } from '../../wording';

/** A setting being saved; trip buffers one per category, so each slider shows its own pending state. */
export type SaveKey = keyof T.TravelPatch | `trip_buffers.${T.TripCategory}`;

/** Words for a travel field the backend refused (PATCH /travel validation, travel/feature.ts). */
export function travelFieldText(field: string): string {
  switch (field) {
    case 'home_address': return 'Enter an address, up to 300 characters.';
    case 'calendars': return 'Pick 1 to 8 calendars.';
    case 'buffer_minutes': return 'Use a whole number of minutes from 0 to 180.';
    case 'min_trip_minutes': return 'Use a whole number of minutes from 0 to 180.';
    case 'return_home_window_minutes':
    case 'min_home_minutes': return 'Use a whole number of minutes from 0 to 720.';
    case 'home_worth_ratio': return 'Use a number from 0 to 20.';
    case 'same_place_radius_m': return 'Use a whole number of metres from 0 to 5000.';
    case 'colour':
    case 'maybe_colour': return 'Use a colour like #7986cb.';
    case 'timezone': return 'That time zone isn’t known.';
    case 'trip_buffers': return 'Use a whole number of minutes from 0 to 600.';
    case 'trip_arrival_hours': return 'Use whole hours from 0 to 168.';
    case 'trip_pair_days': return 'Use whole days from 0 to 60.';
    case 'work_address': return 'Use an address up to 300 characters.';
    case 'work_calendars': return 'Travel and work calendars together: at most 8.';
    case 'work_keywords': return 'At most 20 words, each up to 40 characters.';
    case 'stay_gap_minutes': return 'Use a whole number of minutes from 0 to 480.';
    default: return 'That value isn’t accepted.';
  }
}

/** Worth polling for: a replan, or a colour Google can apply now (one that waits for the Travel calendar to be made isn't). */
const busy = (t: T.Travel | null) => !!t && (t.pending !== null || (t.enabled && !!t.home_address && (
  t.colour.status === 'pending' || (t.maybe_mode === 'marked' && t.maybe_calendar === 'separate' && t.maybe_colour.status === 'pending'))));

export function useTravel() {
  const res = useResource(() => api.travel());
  const [saving, setSaving] = useState<Partial<Record<SaveKey, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<SaveKey, string>>>({});
  const latest = useRef<T.Travel | null>(null);
  latest.current = res.data;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const polling = useRef<PollHandle<T.Travel> | null>(null);
  /** Saves waiting or running per key (the control shows pending from the click on, not from its turn). */
  const waiting = useRef<Partial<Record<SaveKey, number>>>({});
  /** Bumped when a PATCH starts; a poll answer that began before it (or during one) is older than what's shown. */
  const saveEpoch = useRef(0);
  const inFlight = useRef(0);
  const pollStale = useRef(false);

  useEffect(() => {
    if (!busy(res.data) || polling.current) return;
    // A colour can wait for the Travel calendar to exist: don't poll for that for long.
    const load = async () => {
      const epoch = saveEpoch.current;
      const v = await api.travel();
      pollStale.current = epoch !== saveEpoch.current || inFlight.current > 0;
      return v;
    };
    const h = poll(load, busy, { maxMs: 3 * 60_000, onUpdate: (v) => { if (!pollStale.current) res.set(v as T.Travel); } });
    polling.current = h;
    void h.done.then(() => { if (polling.current === h) polling.current = null; });
  }, [res.data]);
  useEffect(() => () => polling.current?.cancel(), []);

  /** Saves one setting; `make` builds the body from the latest stored state (null = nothing to send). */
  const save = (key: SaveKey, make: (t: T.Travel) => T.TravelPatch | null): Promise<boolean> => {
    let ok = false;
    waiting.current[key] = (waiting.current[key] ?? 0) + 1;
    setSaving((s) => ({ ...s, [key]: true }));
    queue.current = queue.current.then(async () => {
      try {
        const t = latest.current;
        const body = t && make(t);
        if (!body) return;
        setErrors((e) => ({ ...e, [key]: undefined }));
        saveEpoch.current++;
        inFlight.current++;
        try {
          const next = await api.patchTravel(body);
          latest.current = next;
          res.set(next);
          ok = true;
        } catch (e) {
          const msg = e instanceof ApiError && e.code === 'invalid' && e.field ? travelFieldText(e.field) : errorText(e);
          setErrors((er) => ({ ...er, [key]: msg }));
        } finally {
          inFlight.current--;
        }
      } finally {
        const left = (waiting.current[key] ?? 1) - 1;
        waiting.current[key] = left;
        if (left === 0) setSaving((s) => ({ ...s, [key]: false }));
      }
    });
    return queue.current.then(() => ok);
  };

  const setError = (key: SaveKey, msg: string | undefined) => setErrors((e) => ({ ...e, [key]: msg }));

  return { ...res, saving, errors, save, setError };
}

export type TravelState = ReturnType<typeof useTravel>;
