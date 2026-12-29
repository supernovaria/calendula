/**
 * Advanced travel settings, folded (UI-SPEC 2.6; backend travel/planner.ts decideGap):
 * going home between events, same-place radius, minimum trip, time zone.
 */
import { useMemo, useRef, useState } from 'preact/hooks';
import { Icon } from '../../components/icons';
import { Select, Slider, Switch } from '../../components/ui';
import { FieldMsg, HintQ } from './Rules';
import type { TravelState } from './state';

/** Backend default (travel/schema.ts return_home_window_s 2700). */
const DEFAULT_WINDOW = 45;

export function AdvancedCard({ travel }: { travel: TravelState }) {
  const [open, setOpen] = useState(false);
  const t = travel.data;
  return (
    <section class={`card advanced-card${open ? ' is-open' : ''}`}>
      <h2 class="advanced-h">
        <button type="button" class="advanced-head" aria-expanded={open && !!t} aria-controls="travel-advanced" disabled={!t} onClick={() => setOpen(!open)}>
          <span class="advanced-name">Advanced</span>
          <span class="meta">Going home between events, trips, same place, short travel, time zone</span>
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} class="advanced-chevron" />
        </button>
      </h2>
      {open && t && <AdvancedBody travel={travel} />}
    </section>
  );
}

function AdvancedBody({ travel }: { travel: TravelState }) {
  const t = travel.data!;
  const lastWindow = useRef(t.return_home_window_minutes || DEFAULT_WINDOW);
  if (t.return_home_window_minutes > 0) lastWindow.current = t.return_home_window_minutes;
  const goingHome = t.return_home_window_minutes > 0;
  const zones = useMemo(() => {
    const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    return [...new Set([t.timezone, ...all])].sort().map((z) => ({ value: z, label: z.replace(/_/g, ' ') }));
  }, [t.timezone]);

  return (
    <div class="card-body" id="travel-advanced">
      <div class="tr-row">
        <div class="tr-row-head"><h3>Going home between events</h3></div>
        <Switch label="Travel home after events" checked={goingHome} pending={!!travel.saving.return_home_window_minutes}
          onChange={(on) => void travel.save('return_home_window_minutes', () => ({ return_home_window_minutes: on ? lastWindow.current : 0 }))} />
        <FieldMsg error={travel.errors.return_home_window_minutes}
          hint={goingHome ? 'Between two events, a block home and a block out again, when going home is worth it:' : 'No blocks home after events, and events are never chained.'} />
        {goingHome && (
          <div class="adv-grid">
            <div>
              <Slider label="Minimum time at home" value={t.min_home_minutes} min={0} max={720} step={5} unit="min"
                pending={!!travel.saving.min_home_minutes} onChange={(v) => void travel.save('min_home_minutes', () => ({ min_home_minutes: v }))} />
              <FieldMsg error={travel.errors.min_home_minutes} hint="Shorter stays go straight on to the next event." />
            </div>
            <div>
              <Slider label="Time at home per minute of detour" value={t.home_worth_ratio} min={0} max={10} step={0.1} unit="×"
                pending={!!travel.saving.home_worth_ratio} onChange={(v) => void travel.save('home_worth_ratio', () => ({ home_worth_ratio: v }))} />
              <FieldMsg error={travel.errors.home_worth_ratio} hint={`At ${fmt(t.home_worth_ratio)}, going home that adds 20 min of travel needs ${Math.round(t.home_worth_ratio * 20)} min at home. 0 ignores the detour.`} />
            </div>
            <div>
              <Slider label="Without travel times, go home for gaps over" value={t.return_home_window_minutes} min={5} max={720} step={5} unit="min"
                pending={!!travel.saving.return_home_window_minutes} onChange={(v) => void travel.save('return_home_window_minutes', () => ({ return_home_window_minutes: v }))} />
              <FieldMsg error={undefined} hint="Used only when Maps can’t find a travel time." />
            </div>
          </div>
        )}
      </div>

      <div class="tr-row">
        <div class="tr-row-head"><h3>Trips</h3></div>
        <div class="adv-grid">
          <div>
            <Slider label="Next event starts from the arrival within" value={t.trip_arrival_hours} min={0} max={168} unit="h"
              pending={!!travel.saving.trip_arrival_hours} onChange={(v) => void travel.save('trip_arrival_hours', () => ({ trip_arrival_hours: v }))} />
            <HintQ section="trips" error={travel.errors.trip_arrival_hours}
              hint={t.trip_arrival_hours === 0 ? 'The next event always starts from home.' : `Later than ${t.trip_arrival_hours} h after arriving, it starts from home. 0: always from home.`} />
          </div>
          <div>
            <Slider label="Round trip: way back within" value={t.trip_pair_days} min={0} max={60} unit="days"
              pending={!!travel.saving.trip_pair_days} onChange={(v) => void travel.save('trip_pair_days', () => ({ trip_pair_days: v }))} />
            <HintQ section="round-trips" error={travel.errors.trip_pair_days}
              hint={t.trip_pair_days === 0 ? 'Trips are never paired: each way gets a block from home.' : 'The trip back gets no block from home, and Calendula asks whether you’re away in between. 0 turns it off.'} />
          </div>
        </div>
      </div>

      <div class="tr-row adv-grid">
        <div>
          <Slider label="Same place within" value={t.same_place_radius_m} min={0} max={5000} step={10} unit="m"
            pending={!!travel.saving.same_place_radius_m} onChange={(v) => void travel.save('same_place_radius_m', () => ({ same_place_radius_m: v }))} />
          <FieldMsg error={travel.errors.same_place_radius_m} hint="Events this close together count as one place: no travel between them. 0 turns it off." />
        </div>
        <div>
          <Slider label="Shortest travel" value={t.min_trip_minutes} min={0} max={180} unit="min"
            pending={!!travel.saving.min_trip_minutes} onChange={(v) => void travel.save('min_trip_minutes', () => ({ min_trip_minutes: v }))} />
          <FieldMsg error={travel.errors.min_trip_minutes} hint="Shorter travel gets no block. 0 makes one every time." />
        </div>
        <div>
          <Select label="Time zone" value={t.timezone} options={zones} pending={!!travel.saving.timezone}
            onChange={(v) => void travel.save('timezone', () => ({ timezone: v }))} />
          <FieldMsg error={travel.errors.timezone} hint="Calendula’s time zone: travel blocks and quiet hours both use it." />
        </div>
      </div>
    </div>
  );
}

const fmt = (n: number) => (Number.isInteger(n) ? `${n}` : n.toFixed(1));
