/**
 * Work (backend travel/work.ts): the work address, which events are work (work calendars, or a
 * title starting with a keyword), and how long a gap at one place you stay through.
 */
import { Card, Skeleton, Slider } from '../../components/ui';
import { WordList } from '../../components/WordList';
import { canAdd, toggleWorkCalendar } from './calendars';
import { HelpQ } from './helpLink';
import { FieldMsg } from './Rules';
import type { TravelState } from './state';
import { AddressRow, CalendarPicker, full, type MainCalendarsState } from './Where';
import { addKeyword, DEFAULT_STAY_GAP, MAX_STAY_GAP, stayHint } from './work-rules';

export function WorkCard({ travel, cals }: { travel: TravelState; cals: MainCalendarsState }) {
  const t = travel.data;
  const gap = t?.stay_gap_minutes ?? DEFAULT_STAY_GAP;
  return (
    <Card title="Work" class="work-card" actions={<HelpQ section="work" />}>
      <AddressRow travel={travel} field="work_address" label="Work address" optional
        hint="Work events without a place of their own go here, unless they’re video calls. Leave it empty to turn this off." />

      <CalendarPicker travel={travel} cals={cals} saveKey="work_calendars" label="Events in these calendars are work"
        selected={t?.work_calendars ?? []}
        hint="Calendula reads these for travel blocks too, even if they’re off above."
        unavailable={(id, on) => (on || canAdd(id, t?.calendars ?? [], t?.work_calendars ?? []) ? undefined : full(t))}
        toggle={(x, id) => {
          const next = toggleWorkCalendar(x.work_calendars, id, x.calendars);
          return next === x.work_calendars ? null : { work_calendars: next };
        }} />

      <div class="tr-row">
        <span class="field-label">And events whose title starts with</span>
        {t ? (
          <WordList words={t.work_keywords} add={addKeyword} placeholder="Add a word" inputLabel="Add a work keyword"
            removeLabel={(w) => `Remove “${w}”`} disabled={!!travel.saving.work_keywords}
            onChange={(words) => travel.save('work_keywords', () => ({ work_keywords: words }))} />
        ) : <Skeleton w="md" />}
        <FieldMsg error={travel.errors.work_keywords} hint="Any case. An emoji works too, and emoji before the word are skipped." />
      </div>

      <div class="tr-row work-gap">
        {t ? (
          <Slider label="Stay at one place for gaps up to" value={gap} min={0} max={MAX_STAY_GAP} step={5} unit="min"
            pending={!!travel.saving.stay_gap_minutes} onChange={(v) => void travel.save('stay_gap_minutes', () => ({ stay_gap_minutes: v }))} />
        ) : <Skeleton w="md" />}
        <FieldMsg error={travel.errors.stay_gap_minutes} hint={stayHint(gap)} />
      </div>
    </Card>
  );
}
