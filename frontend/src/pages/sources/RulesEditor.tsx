/**
 * The six rules (UI-SPEC 2.3), used by one source (with inheritance: each field shows where
 * its value comes from, and can be reset) and by a rule template (plain values).
 * Every change is saved at once; the stored result comes back from the parent.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import type * as T from '../../api/types';
import { ApiError } from '../../api/client';
import { Icon } from '../../components/icons';
import { Button, Slider, Spinner, Switch, Tooltip } from '../../components/ui';
import { errorText } from '../../wording';
import { addMuteWord, DAY_SHORT, isHHMM, MAX_HORIZON_DAYS, originText, resetText, WEEKDAYS, type Origin } from './logic';
import { cx } from '../../lib/cx';


export interface RuleValue<K extends T.RuleField> { value: T.Rules[K]; origin: Origin | null }
export type RuleValues = { [K in T.RuleField]: RuleValue<K> };

export interface RulesEditorProps {
  rules: RuleValues;
  /** Saves one field (as an override for a source, into the template for a template). */
  onSet: <K extends T.RuleField>(field: K, value: T.Rules[K]) => Promise<unknown>;
  /** Sources only: drops the override so the field inherits again. */
  onReset?: (field: T.RuleField) => Promise<unknown>;
  /** The template a reset goes back to (null: the built-in default). */
  templateName?: string | null;
}

const LABELS: Record<T.RuleField, string> = {
  weekdays: 'Days',
  time_window: 'Hours',
  skip_online: 'Online events',
  mute_words: 'Mute words',
  horizon_days: 'How far ahead',
  add_travel_info: 'Travel info',
};

export function RulesEditor({ rules, onSet, onReset, templateName = null }: RulesEditorProps) {
  const [busy, setBusy] = useState<Partial<Record<T.RuleField, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<T.RuleField, string>>>({});

  const run = async (field: T.RuleField, fn: () => Promise<unknown>) => {
    setBusy((b) => ({ ...b, [field]: true }));
    setErrors((e) => ({ ...e, [field]: undefined }));
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof ApiError && e.code === 'invalid' && e.field?.endsWith(field) ? invalidText(field) : errorText(e);
      setErrors((x) => ({ ...x, [field]: msg }));
    } finally {
      setBusy((b) => ({ ...b, [field]: false }));
    }
  };
  const set = <K extends T.RuleField>(field: K) => (value: T.Rules[K]) => void run(field, () => onSet(field, value));

  const row = (field: T.RuleField, control: ComponentChildren, hint?: string) => {
    const o = rules[field].origin;
    const inherited = !!o && o.kind !== 'source';
    return (
      <div class={cx('rule-row', inherited && 'is-inherited')} key={field}>
        <div class="rule-label">{LABELS[field]}</div>
        <div class="rule-control">
          {control}
          {(errors[field] || hint) && <span class={cx('rule-msg', errors[field] && 'is-error')}>{errors[field] ?? hint}</span>}
        </div>
        <div class="rule-origin">
          {busy[field] ? <Spinner size={12} />
            : o?.kind === 'source' && onReset ? (
              <Tooltip text={resetText(templateName)}>
                <button type="button" class="reset-btn" onClick={() => void run(field, () => onReset(field))}>
                  <Icon name="undo" size={12} strokeWidth={2} />Reset
                </button>
              </Tooltip>
            ) : o ? <span class="origin-text">{originText(o)}</span> : null}
        </div>
      </div>
    );
  };

  const days = rules.weekdays.value;
  return (
    <div class="rules">
      {row('weekdays', (
        <div class="day-picks" role="group" aria-label="Days of the week">
          {WEEKDAYS.map((d) => {
            const on = days.includes(d);
            return (
              <button key={d} type="button" class={cx('day-pick', on && 'is-on')} aria-pressed={on}
                onClick={() => set('weekdays')(on ? days.filter((x) => x !== d) : WEEKDAYS.filter((x) => x === d || days.includes(x)))}>
                {DAY_SHORT[d]}
              </button>
            );
          })}
        </div>
      ), days.length === 0 ? 'No days: nothing from this source is sent.' : undefined)}

      {row('time_window', (
        <div class="hours">
          <HoursLine label="Weekdays" value={rules.time_window.value.weekday}
            onChange={(r) => set('time_window')({ ...rules.time_window.value, weekday: r })} />
          <HoursLine label="Weekends" value={rules.time_window.value.weekend}
            onChange={(r) => set('time_window')({ ...rules.time_window.value, weekend: r })} />
        </div>
      ), 'Checked on the event’s start.')}

      {row('skip_online', (
        <Switch label="Skip online events" checked={rules.skip_online.value} pending={busy.skip_online} onChange={set('skip_online')} />
      ))}

      {row('mute_words', <MuteWords words={rules.mute_words.value} onChange={set('mute_words')} />, 'Matched in the title or place, any case.')}

      {row('horizon_days', (
        <Slider label="Days ahead" value={rules.horizon_days.value} min={1} max={MAX_HORIZON_DAYS} unit="days"
          pending={busy.horizon_days} onChange={set('horizon_days')} />
      ))}

      {row('add_travel_info', (
        <Switch label="Add travel time and clashes to each invitation" checked={rules.add_travel_info.value}
          pending={busy.add_travel_info} onChange={set('add_travel_info')} />
      ), 'Only for single events, and only when Travel has your home address.')}
    </div>
  );
}

function invalidText(field: T.RuleField): string {
  switch (field) {
    case 'time_window': return 'Use times like 18:00.';
    case 'mute_words': return 'Words are 1 to 60 characters, at most 100 of them.';
    case 'horizon_days': return `Between 1 and ${MAX_HORIZON_DAYS} days.`;
    default: return 'That value isn’t accepted.';
  }
}

/** "Weekdays  [Any time | Between]  18:00 – 23:00". The times stay visible (dimmed) while "Any time" is on. */
function HoursLine({ label, value, onChange }: { label: string; value: T.TimeRange | null; onChange: (r: T.TimeRange | null) => void }) {
  const id = useId();
  const [from, setFrom] = useState(value?.from ?? '18:00');
  const [to, setTo] = useState(value?.to ?? '23:00');
  useEffect(() => { if (value) { setFrom(value.from); setTo(value.to); } }, [value?.from, value?.to]);
  const limited = !!value;
  const commit = (f: string, t: string) => {
    if (limited && isHHMM(f) && isHHMM(t) && (f !== value!.from || t !== value!.to)) onChange({ from: f, to: t });
  };
  return (
    <div class="hours-line">
      <span class="hours-label" id={id}>{label}</span>
      <div class="segmented" role="radiogroup" aria-labelledby={id}>
        <button type="button" role="radio" aria-checked={!limited} class={cx('seg', !limited && 'is-on')} onClick={() => limited && onChange(null)}>Any time</button>
        <button type="button" role="radio" aria-checked={limited} class={cx('seg', limited && 'is-on')}
          onClick={() => !limited && isHHMM(from) && isHHMM(to) && onChange({ from, to })}>Between</button>
      </div>
      <span class={cx('hours-times', !limited && 'is-off')}>
        <input type="time" class="text-input time-input" aria-label={`${label}: from`} value={from} disabled={!limited}
          onInput={(e) => setFrom((e.target as HTMLInputElement).value)} onBlur={() => commit(from, to)}
          onKeyDown={(e) => e.key === 'Enter' && commit(from, to)} />
        <span class="dash">–</span>
        <input type="time" class="text-input time-input" aria-label={`${label}: to`} value={to} disabled={!limited}
          onInput={(e) => setTo((e.target as HTMLInputElement).value)} onBlur={() => commit(from, to)}
          onKeyDown={(e) => e.key === 'Enter' && commit(from, to)} />
      </span>
    </div>
  );
}

function MuteWords({ words, onChange }: { words: string[]; onChange: (w: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const r = addMuteWord(words, draft);
    setError(r.error);
    if (!r.error && r.words !== words) { onChange(r.words); setDraft(''); }
  };
  return (
    <div class="mute">
      {words.map((w) => (
        <span class="word-chip" key={w}>
          {w}
          <button type="button" aria-label={`Stop muting “${w}”`} onClick={() => onChange(words.filter((x) => x !== w))}>
            <Icon name="x" size={11} strokeWidth={2.2} />
          </button>
        </span>
      ))}
      <span class="mute-add">
        <input class="text-input mute-input" placeholder="Add a word" aria-label="Add a mute word" value={draft}
          onInput={(e) => { setDraft((e.target as HTMLInputElement).value); setError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button size="sm" variant="ghost" icon="plus" class={draft.trim() ? '' : 'is-hidden'} tabIndex={draft.trim() ? 0 : -1} onClick={add}>Add</Button>
      </span>
      {error && <span class="rule-msg is-error mute-error">{error}</span>}
    </div>
  );
}

/** Rule values for the editor from a source's effective rules. */
export function fromEffective(e: T.EffectiveRules, origin: (f: T.Effective<unknown>['from']) => Origin): RuleValues {
  const out = {} as Record<T.RuleField, RuleValue<T.RuleField>>;
  for (const k of Object.keys(e) as T.RuleField[]) out[k] = { value: e[k].value, origin: origin(e[k].from) } as RuleValue<T.RuleField>;
  return out as RuleValues;
}

/** Rule values for the editor from a template (no inheritance). */
export function fromPlain(r: T.Rules): RuleValues {
  const out = {} as Record<T.RuleField, RuleValue<T.RuleField>>;
  for (const k of Object.keys(r) as T.RuleField[]) out[k] = { value: r[k], origin: null } as RuleValue<T.RuleField>;
  return out as RuleValues;
}
