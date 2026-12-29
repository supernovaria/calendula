/**
 * Rules, the simple layer (UI-SPEC 2.6, 4.2, 4.3): buffer before events and before trips, travel blocks for
 * Maybe answers, and the colour of the Travel calendars with a light/dark preview.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import { Answer } from '../../components/Gcal';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { Button, Card, PendingNote, Segmented, Slider, Switch, Tooltip } from '../../components/ui';
import { colourStatusText } from '../../wording';
import { FALLBACK_COLOUR, GOOGLE_PALETTE, normalizeHex, presetName, readableOn } from './colours';
import { useCssVars } from './cssvars';
import { HelpQ, type HelpSection } from './helpLink';
import type { TravelState } from './state';
import { CATEGORY_ICON, MODE_EMOJI } from './upcoming';

const MAYBE_MODES: Array<{ value: T.MaybeMode; label: string; text: ComponentChildren }> = [
  { value: 'off', label: 'Off', text: <>No travel block for events you answered <Answer>Maybe</Answer>.</> },
  { value: 'same_as_yes', label: 'Same as Yes', text: 'Maybe events get the same travel block as events you’re going to.' },
  { value: 'marked', label: 'Marked', text: 'A travel block shown as free, its title starting with “Maybe · ”, so it doesn’t make you look busy.' },
];

const MODES: Array<{ value: T.TravelMode; label: string; text: string }> = [
  { value: 'transit', label: '🚋 Public transport', text: 'Every journey timed by public transport, from live times.' },
  { value: 'drive', label: '🚕 Car', text: 'Every journey timed by car or rideshare, with the traffic expected then.' },
  { value: 'bicycle', label: '🚲 Bike', text: 'Every journey timed by bike.' },
  { value: 'walk', label: '🚶 On foot', text: 'Every journey timed on foot.' },
  { value: 'fastest', label: 'Fastest', text: 'For each journey, the quickest of the four; there and back are decided separately.' },
];

export function RulesCard({ travel }: { travel: TravelState }) {
  const t = travel.data;
  if (!t) return null;
  const separate = t.maybe_mode === 'marked' && t.maybe_calendar === 'separate';
  // Colours are applied once the Travel calendar exists, which needs travel blocks on and a home.
  const waiting = !t.enabled || !t.home_address;

  return (
    <Card title="Rules" class="rules-card">
      <HowYouGo travel={travel} />

      <div class="rules-grid">
        <div class="rules-cell">
          <Slider label="Buffer before events" value={t.buffer_minutes} min={0} max={180} unit="min"
            pending={!!travel.saving.buffer_minutes} onChange={(v) => void travel.save('buffer_minutes', () => ({ buffer_minutes: v }))} />
          <FieldMsg error={travel.errors.buffer_minutes} hint="Arrive this many minutes early." />
        </div>

        <div class="rules-cell">
          <span class="field-label" id="maybe-label">Maybe answers</span>
          <Segmented labelledBy="maybe-label" value={t.maybe_mode} options={MAYBE_MODES.map((m) => ({ id: m.value, label: m.label }))} pending={!!travel.saving.maybe_mode}
            onChange={(v) => void travel.save('maybe_mode', () => ({ maybe_mode: v }))} />
          <FieldMsg error={travel.errors.maybe_mode} hint={MAYBE_MODES.find((m) => m.value === t.maybe_mode)?.text ?? ''} tall />
          {t.maybe_mode === 'marked' && (
            <div class="maybe-separate">
              <Switch label="Own calendar for Maybe blocks, with its own colour" checked={t.maybe_calendar === 'separate'} pending={!!travel.saving.maybe_calendar}
                onChange={(on) => void travel.save('maybe_calendar', () => ({ maybe_calendar: on ? 'separate' : 'same' }))} />
              <FieldMsg error={travel.errors.maybe_calendar} hint="Called “Travel (maybe)” in Google Calendar." />
            </div>
          )}
        </div>
      </div>

      <TripBuffers travel={travel} />

      <div class="rules-grid">
        <div class="rules-cell">
          <ColourPicker label="Travel colour" value={t.colour.value} status={t.colour.status} waiting={waiting}
            pending={!!travel.saving.colour} error={travel.errors.colour}
            onPick={(hex) => void travel.save('colour', () => ({ colour: hex }))} />
          {separate && (
            <ColourPicker label="Maybe colour" value={t.maybe_colour.value} status={t.maybe_colour.status} waiting
              pending={!!travel.saving.maybe_colour} error={travel.errors.maybe_colour}
              onPick={(hex) => void travel.save('maybe_colour', () => ({ maybe_colour: hex }))} />
          )}
          <p class="meta">Your phone may show a slightly different shade.</p>
        </div>

        <div class="rules-cell">
          <span class="field-label">Preview</span>
          <Preview buffer={t.trip_buffers.other} block={t.trip_buffer_block} colour={t.colour.value ?? FALLBACK_COLOUR} maybeColour={separate ? t.maybe_colour.value ?? t.colour.value ?? FALLBACK_COLOUR : t.colour.value ?? FALLBACK_COLOUR}
            mode={t.maybe_mode} emoji={(t.mode_emoji ?? MODE_EMOJI)[t.travel_mode === 'fastest' ? 'transit' : t.travel_mode] ?? ''} />
          <p class="meta preview-hint">{t.maybe_mode === 'marked' ? 'Shown as free and labelled Maybe · either way; the colour is extra.' : '\u00a0'}</p>
        </div>
      </div>
    </Card>
  );
}

// ---- How you get there: the mode every journey is timed by -----------------------------------------

function HowYouGo({ travel }: { travel: TravelState }) {
  const t = travel.data!;
  const mode = t.travel_mode ?? 'transit';
  const beta = mode === 'walk' || mode === 'bicycle' || mode === 'fastest';
  return (
    <div class="modes-cell">
      <div class="trips-head">
        <span class="field-label" id="mode-label">How you get there</span>
        <HelpQ section="modes" />
      </div>
      <Segmented labelledBy="mode-label" value={mode} options={MODES.map((m) => ({ id: m.value, label: m.label }))}
        pending={!!travel.saving.travel_mode} onChange={(v) => void travel.save('travel_mode', () => ({ travel_mode: v }))} />
      <FieldMsg error={travel.errors.travel_mode} hint={MODES.find((m) => m.value === mode)?.text ?? ''} />
      {mode === 'fastest' && (
        <div class="mode-slack">
          <Slider label="Walk if at most" value={t.walk_slack_minutes ?? 10} min={0} max={60} unit="min slower"
            pending={!!travel.saving.walk_slack_minutes} onChange={(v) => void travel.save('walk_slack_minutes', () => ({ walk_slack_minutes: v }))} />
          <FieldMsg error={travel.errors.walk_slack_minutes} hint="Walking wins over a quicker tram or car by up to this much." />
        </div>
      )}
      <p class="meta">
        Each block’s title starts with how you’re going: {Object.values(t.mode_emoji ?? MODE_EMOJI).join(' ')}.
        {beta && ' Google still calls its walking and cycling routes a test, so paths may be missing.'}
      </p>
    </div>
  );
}

// ---- Trips: how early to arrive per kind of transport ---------------------------------------------

const TRIP_KINDS: Array<{ id: T.TripCategory; label: string }> = [
  { id: 'train', label: 'Train' }, { id: 'plane', label: 'Plane' }, { id: 'bus', label: 'Bus' },
  { id: 'ferry', label: 'Ferry' }, { id: 'other', label: 'Other (arrow only)' },
];

function TripBuffers({ travel }: { travel: TravelState }) {
  const t = travel.data!;
  const error = TRIP_KINDS.map((k) => travel.errors[`trip_buffers.${k.id}`]).find(Boolean);
  return (
    <div class="trips-cell">
      <div class="trips-head">
        <span class="field-label">Arrive early for trips</span>
        <HelpQ section="buffers" />
      </div>
      <FieldMsg error={error} hint="Events that are a journey (a transport emoji or an arrow in the title) use these instead of the buffer above." />
      <div class="trips-grid">
        {TRIP_KINDS.map((k) => (
          <div class="trip-buffer" key={k.id}>
            <Icon name={CATEGORY_ICON[k.id]} size={14} class="trip-buffer-icon" />
            <Slider label={k.label} value={t.trip_buffers[k.id]} min={0} max={600} step={5} unit="min"
              pending={!!travel.saving[`trip_buffers.${k.id}`]}
              onChange={(v) => void travel.save(`trip_buffers.${k.id}`, () => ({ trip_buffers: { [k.id]: v } }))} />
          </div>
        ))}
        <div class="trip-buffer-block">
          <Switch label="Buffer as its own block" checked={t.trip_buffer_block} pending={!!travel.saving.trip_buffer_block}
            onChange={(on) => void travel.save('trip_buffer_block', () => ({ trip_buffer_block: on }))} />
          <FieldMsg error={travel.errors.trip_buffer_block}
            hint={t.trip_buffer_block ? 'A busy “Buffer · …” event right before the trip.' : 'No separate event: the travel block arrives earlier.'} />
        </div>
      </div>
    </div>
  );
}

/** A setting's one-line hint (or its error) with a "?" to the help page. */
export function HintQ({ error, hint, section }: { error?: string; hint: string; section: HelpSection }) {
  return (
    <span class="hint-q">
      <FieldMsg error={error} hint={hint} />
      <HelpQ section={section} />
    </span>
  );
}

export function FieldMsg({ error, hint, tall }: { error?: string; hint: ComponentChildren; tall?: boolean }) {
  return <span class={`field-msg${error ? ' is-error' : ''}${tall ? ' is-tall' : ''}`}>{error ?? hint}</span>;
}

// ---- Segmented control (one of a few, keyboard: arrows) ---------------------------------------

// ---- Colour picker: Google's calendar colours as presets, or any hex ------------------------------

function Swatch({ hex, name, selected, onPick, disabled }: { hex: string; name: string; selected: boolean; onPick: () => void; disabled?: boolean }) {
  const ref = useCssVars<HTMLButtonElement>({ '--sw': hex, '--sw-on': readableOn(hex) });
  return (
    <Tooltip text={name}>
      <button ref={ref} type="button" class={`swatch${selected ? ' is-on' : ''}`} aria-label={name} aria-pressed={selected} disabled={disabled} onClick={onPick}>
        {selected && <Icon name="check" size={12} strokeWidth={3} />}
      </button>
    </Tooltip>
  );
}

function ColourPicker({ label, value, status, waiting, pending, error, onPick }: {
  label: string; value: string | null; status: T.ColourStatus; waiting: boolean; pending: boolean; error?: string; onPick: (hex: string) => void;
}) {
  const id = useId();
  const custom = value && !presetName(value) ? value : null;
  const [hex, setHex] = useState(custom ?? '');
  const [hexError, setHexError] = useState<string | null>(null);
  // Picking the same colour again retries it once Google has refused it (the backend re-queues on any PATCH).
  const refused = status === 'error' || status === 'missing_scope';
  const worth = (n: string) => n !== value || refused;
  useEffect(() => { setHex(custom ?? ''); setHexError(null); }, [value]);
  const customRef = useCssVars<HTMLLabelElement>({ '--sw': custom ?? 'transparent', '--sw-on': custom ? readableOn(custom) : 'currentColor' });

  const useHex = () => {
    const n = normalizeHex(hex);
    if (!n) { setHexError('Use a colour like #7986cb.'); return; }
    setHexError(null);
    if (worth(n)) onPick(n);
  };

  const statusText = colourStatusText(status, { waiting });
  const msg = hexError ?? error;
  return (
    <div class="colour-picker">
      <div class="colour-head">
        <span class="field-label" id={`${id}-l`}>{label}</span>
        <span class="meta">{value ? presetName(value) ?? value : 'Not set: Google’s own colour'}</span>
      </div>
      <div class="swatches" role="group" aria-labelledby={`${id}-l`}>
        {GOOGLE_PALETTE.map((c) => (
          <Swatch key={c.hex} hex={c.hex} name={c.name} selected={value === c.hex} disabled={pending} onPick={() => worth(c.hex) && onPick(c.hex)} />
        ))}
      </div>
      <div class="custom-row">
        <Tooltip text="Pick any colour">
          <label ref={customRef} class={`swatch swatch-custom${custom ? ' is-on is-set' : ''}`}>
            {custom ? <Icon name="check" size={12} strokeWidth={3} /> : <Icon name="plus" size={12} strokeWidth={2.2} />}
            <input type="color" class="sr-only" value={custom ?? value ?? FALLBACK_COLOUR} disabled={pending} aria-label={`${label}: pick any colour`}
              onChange={(e) => { const n = normalizeHex((e.target as HTMLInputElement).value); if (n && worth(n)) onPick(n); }} />
          </label>
        </Tooltip>
        <label class="sr-only" for={`${id}-hex`}>{label}: custom hex</label>
        <input id={`${id}-hex`} class={`text-input hex-input num${msg ? ' is-invalid' : ''}`} value={hex} placeholder="#rrggbb" spellcheck={false} autoComplete="off"
          aria-invalid={!!msg || undefined}
          onInput={(e) => { setHex((e.target as HTMLInputElement).value); setHexError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); useHex(); } }} />
        <Button size="sm" pending={pending} disabled={!hex.trim()} onClick={useHex}>Use</Button>
      </div>
      <span class={`field-msg${msg || status === 'error' || status === 'missing_scope' ? ' is-error' : ''}`}>
        {msg ?? (status === 'pending' && !waiting ? <PendingNote>{statusText}</PendingNote> : statusText ?? '')}
      </span>
    </div>
  );
}

// ---- Preview: a trip of the kind "Other" and a Maybe event, on a light and a dark calendar -----------

/** The trip leaves at 20:00; a bigger buffer means leaving home sooner. Minutes of the day. */
const TRIP_AT = 20 * 60;
const WAY = 32;
const MAYBE_AT = TRIP_AT + 45 + 15;
/** Pixels an hour: 32 minutes are just high enough for a line. Less for a long buffer, so the trip still fits (--tr-preview-h). */
const HOUR = 39;
const HEIGHT = 176;
const LINE = 20;

function Preview({ buffer, block, colour, maybeColour, mode, emoji }: { buffer: number; block: boolean; colour: string; maybeColour: string; mode: T.MaybeMode; emoji: string }) {
  const ref = useCssVars<HTMLDivElement>({ '--blk': colour, '--blk-on': readableOn(colour), '--mb': maybeColour, '--mb-on': readableOn(maybeColour) });
  const e = emoji ? `${emoji} ` : '';
  const hour = Math.min(HOUR, (HEIGHT - 8 - LINE - 24) / ((buffer + 12) / 60));
  const leave = TRIP_AT - buffer;
  const y = (t: number) => 8 + LINE + ((t - leave) / 60) * hour;
  const at = (start: number, minutes: number) => ({ top: `${y(start)}px`, height: `${Math.max(2, (minutes / 60) * hour - 1)}px` });
  /** The way there: a line high at least, ending when you arrive. */
  const way = (arrive: number) => { const h = Math.max(LINE, (WAY / 60) * hour); return { top: `${y(arrive) - h}px`, height: `${h - 1}px` }; };
  const first = Math.ceil((leave - ((LINE + 4) / hour) * 60) / 60);
  const hours = Array.from({ length: Math.ceil(HEIGHT / hour) }, (_, i) => first + i);
  /** Squeezed for a long buffer, the picture is only the trip. */
  const maybeFits = hour === HOUR;
  const small = (buffer / 60) * hour < 13;
  return (
    <div class="cal-previews" ref={ref} role="img" aria-label={`Preview: a trip at 20:00, ${buffer} minutes of buffer before it${block ? ' as its own block' : ''}, and the way there before that`}>
      {(['light', 'dark'] as const).map((m) => (
        <div class={`cal-preview is-${m}`} key={m} aria-hidden="true">
          <div class="cal-hours">{hours.map((h) => <span key={h} style={{ top: at(h * 60, 0).top }}>{((h % 24) + 24) % 24}</span>)}</div>
          <div class="cal-col">
            {hours.map((h) => <i key={h} style={{ top: at(h * 60, 0).top }} />)}
            <div class="cal-block blk-yes" style={way(leave)}><b>{e}Leave for Harbour → Island</b></div>
            {block && buffer > 0 && <div class="cal-block blk-yes" style={at(TRIP_AT - buffer, buffer)}>{!small && <b>Buffer · Harbour → Island</b>}</div>}
            <div class="cal-event" style={{ ...at(TRIP_AT, 45), minHeight: `${LINE}px` }}>Harbour → Island</div>
            {maybeFits && mode !== 'off' && <div class="cal-block blk-maybe" style={way(MAYBE_AT + WAY)}><b>{e}{mode === 'marked' && 'Maybe · '}Leave for Club night</b></div>}
            {maybeFits && <div class="cal-event" style={at(MAYBE_AT + WAY, 60)}>Club night</div>}
          </div>
        </div>
      ))}
    </div>
  );
}
