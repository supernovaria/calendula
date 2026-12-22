/**
 * Shared building blocks (UI-DESIGN 5). Styles: src/styles/components.css. No inline
 * styles anywhere (the CSP forbids them): sizes and variants are classes.
 */
import { cloneElement, isValidElement, type ButtonHTMLAttributes, type ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import { errorText } from '../wording';
import { cx } from '../lib/cx';


// ---- Tooltip ----------------------------------------------------------------------------

export interface TooltipProps {
  /** What the control does. */
  text: string;
  /** Its keyboard shortcut, shown as keys ("Ctrl K", "1"). */
  shortcut?: string;
  side?: 'top' | 'bottom' | 'right';
  children: ComponentChildren;
  class?: string;
}

/**
 * Hover or keyboard focus shows it after a short delay; Esc isn't needed (it never traps focus).
 * Screen readers hear it as the control's description (`describe={false}` when it only repeats the name).
 */
export function Tooltip({ text, shortcut, side = 'top', children, class: cls, describe = true }: TooltipProps & { describe?: boolean }) {
  const id = useId();
  const child = describe && isValidElement(children) ? cloneElement(children, { 'aria-describedby': id } as Record<string, unknown>) : children;
  return (
    <span class={cx('tip', `tip-${side}`, cls)}>
      {child}
      <span class="tip-bubble" role="tooltip" id={id}>
        {text}
        {shortcut && <Keys keys={shortcut} />}
      </span>
    </span>
  );
}

export function Keys({ keys }: { keys: string }) {
  return <span class="keys">{keys.split(' ').map((k) => <kbd key={k}>{k}</kbd>)}</span>;
}

// ---- Segmented --------------------------------------------------------------------------

/** A row of mutually exclusive buttons (filters, tabs, repeat kinds). Arrow keys move along it. */
export function Segmented<V extends string>({ label, labelledBy, value, options, onChange, pending, class: cls }: {
  /** Its name for screen readers; or `labelledBy` the id of a visible label. */
  label?: string;
  labelledBy?: string;
  value: V;
  options: Array<{ id: V; label: ComponentChildren; count?: number; unavailable?: string }>;
  onChange: (v: V) => void;
  /** Saving the choice: the selected button dims and changes wait. */
  pending?: boolean;
  class?: string;
}) {
  const pick = (v: V) => { if (!pending && v !== value) onChange(v); };
  const usable = options.filter((o) => !o.unavailable);
  // The one Tab stops at: the selected option, or the first usable one when that's unavailable or unknown.
  const tabStop = usable.some((o) => o.id === value) ? value : usable[0]?.id;
  const onKey = (e: KeyboardEvent) => {
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    if (!fwd && e.key !== 'ArrowLeft' && e.key !== 'ArrowUp') return;
    const i = usable.findIndex((o) => o.id === value);
    const next = i === -1 ? (fwd ? usable[0] : usable[usable.length - 1]) : usable[(i + (fwd ? 1 : usable.length - 1)) % usable.length];
    if (!next) return;
    e.preventDefault();
    if (pending) return;
    onChange(next.id);
    const root = (e.currentTarget as HTMLElement);
    requestAnimationFrame(() => root.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus());
  };
  return (
    <div class={cx('segmented', pending && 'is-pending', cls)} role="radiogroup" aria-label={label} aria-labelledby={labelledBy}
      aria-busy={pending || undefined} onKeyDown={onKey}>
      {options.map((o) => {
        const on = o.id === value;
        const btn = (
          <button key={o.id} type="button" role="radio" aria-checked={on} data-id={o.id} tabIndex={o.id === tabStop ? 0 : -1}
            class={cx('seg', on && 'is-on')} disabled={!!o.unavailable} onClick={() => pick(o.id)}>
            {o.label}
            {o.count !== undefined && <span class="seg-count num">{o.count}</span>}
          </button>
        );
        return o.unavailable ? <Tooltip key={o.id} text={o.unavailable}>{btn}</Tooltip> : btn;
      })}
    </div>
  );
}

// ---- Button -----------------------------------------------------------------------------

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon' | 'size' | 'type'> {
  variant?: 'primary' | 'tinted' | 'ghost' | 'outline';
  size?: 'md' | 'sm';
  icon?: IconName;
  /** Shows a spinner in place of the icon and blocks clicks, keeping the button's size. */
  pending?: boolean;
  /** Disabled with a reason: stays visible, dimmed, the reason in a tooltip. */
  unavailable?: string;
  type?: 'button' | 'submit';
}

export function Button({ variant = 'outline', size = 'md', icon, pending, unavailable, children, class: cls, disabled, type = 'button', ...rest }: ButtonProps) {
  // Unavailable stays focusable (aria-disabled), so keyboard users reach the tooltip saying why.
  // Pending or unavailable: the click is cancelled, which also stops a submit button sending its form again.
  const blocked = !!pending || !!unavailable;
  const btn = (
    <button
      type={type}
      class={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', pending && 'is-pending', cls as string)}
      disabled={disabled}
      aria-disabled={unavailable ? true : undefined}
      aria-busy={pending || undefined}
      {...rest}
      onClick={blocked ? (e: MouseEvent) => e.preventDefault() : rest.onClick}
    >
      {pending ? <Spinner size={size === 'sm' ? 12 : 14} /> : icon && <Icon name={icon} size={size === 'sm' ? 13 : 14} strokeWidth={2} />}
      {children}
    </button>
  );
  return unavailable ? <Tooltip text={unavailable}>{btn}</Tooltip> : btn;
}

export function IconButton({ icon, label, shortcut, onClick, class: cls }: { icon: IconName; label: string; shortcut?: string; onClick?: () => void; class?: string }) {
  return (
    <Tooltip text={label} shortcut={shortcut} side="bottom" describe={false}>
      <button type="button" class={cx('icon-btn', cls)} aria-label={label} onClick={onClick}>
        <Icon name={icon} size={16} />
      </button>
    </Tooltip>
  );
}

// ---- Card ---------------------------------------------------------------------------------

export interface CardProps {
  title?: ComponentChildren;
  count?: number;
  actions?: ComponentChildren;
  children: ComponentChildren;
  class?: string;
  /** Rows touch the card's edges (lists); otherwise the body has padding. */
  flush?: boolean;
  footer?: ComponentChildren;
}

export function Card({ title, count, actions, children, class: cls, flush = true, footer }: CardProps) {
  return (
    <section class={cx('card', cls)}>
      {title !== undefined && (
        <header class="card-head">
          <h2>{title}</h2>
          {count !== undefined && count > 0 && <Chip>{count}</Chip>}
          {actions && <div class="card-actions">{actions}</div>}
        </header>
      )}
      <div class={cx('card-body', !flush && 'card-pad')}>{children}</div>
      {footer && <footer class="card-foot">{footer}</footer>}
    </section>
  );
}

// ---- Status tiles ----------------------------------------------------------------------------

export interface Tile {
  label: string;
  value: ComponentChildren;
  /** ok: check mark; warn: alert mark; plain: value only. */
  state?: 'ok' | 'warn' | 'plain';
}

export function StatusTiles({ tiles, loading, columns = 4 }: { tiles: Tile[]; loading?: boolean; columns?: 2 | 4 }) {
  return (
    <div class={cx('tiles', columns === 2 ? 'tiles-2' : 'tiles-4')}>
      {tiles.map((t) => (
        <div class="tile" key={t.label}>
          <span class="tile-label">{t.label}</span>
          {loading ? (
            <Skeleton w="md" h="value" />
          ) : (
            <span class={cx('tile-value', t.state === 'warn' && 'is-warn')}>
              {t.state === 'ok' && <span class="tick"><Icon name="check" size={11} strokeWidth={3.2} /></span>}
              {t.state === 'warn' && <span class="tick tick-warn"><Icon name="alert" size={11} strokeWidth={2.6} /></span>}
              <span class="tile-text">{t.value}</span>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

// ---- Chip / pill -----------------------------------------------------------------------------

export function Chip({ children, tone = 'accent', icon, class: cls }: { children: ComponentChildren; tone?: 'accent' | 'neutral' | 'warn' | 'danger'; icon?: IconName; class?: string }) {
  return (
    <span class={cx('chip', `chip-${tone}`, cls)}>
      {icon && <Icon name={icon} size={11} strokeWidth={icon === 'check' ? 3.2 : 2.4} />}
      {children}
    </span>
  );
}

// ---- Switch ----------------------------------------------------------------------------------

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  /** Saving: shows the stored value with a subtle pending state. */
  pending?: boolean;
  unavailable?: string;
  hideLabel?: boolean;
}

export function Switch({ checked, onChange, label, pending, unavailable, hideLabel }: SwitchProps) {
  const sw = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      aria-busy={pending || undefined}
      class={cx('switch', checked && 'is-on', pending && 'is-pending')}
      aria-disabled={unavailable ? true : undefined}
      onClick={() => !pending && !unavailable && onChange(!checked)}
    >
      <span class="switch-track"><span class="switch-thumb" /></span>
      {!hideLabel && <span class="switch-label">{label}</span>}
    </button>
  );
  return unavailable ? <Tooltip text={unavailable}>{sw}</Tooltip> : sw;
}

// ---- Slider with steppers -------------------------------------------------------------------

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
  /** Saving: the stored value stays, dimmed; further changes wait until it's done. */
  pending?: boolean;
  disabled?: boolean;
}

/**
 * What a typed or stepped value commits to: snapped to the step (rounded to its decimals, so a 0.1 step
 * gives 1.5, not 1.5000000000000002) and kept within min–max; null when blank, unreadable or unchanged.
 */
export function sliderValue(input: string | number, value: number, min: number, max: number, step = 1): number | null {
  if (typeof input === 'string' && !input.trim()) return null;
  const v = Number(input);
  if (!Number.isFinite(v)) return null;
  const decimals = (String(step).split('.')[1] ?? '').length;
  const c = Math.min(max, Math.max(min, Number((Math.round(v / step) * step).toFixed(decimals))));
  return c === value ? null : c;
}

export function Slider({ label, value, min, max, step = 1, unit, onChange, pending, disabled }: SliderProps) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  // Back to the stored value whenever it changes or a save ends (a failed save leaves no unsaved number behind).
  useEffect(() => { if (!pending) setDraft(String(value)); }, [value, pending]);
  const commit = (input: string | number) => {
    const next = pending || disabled ? null : sliderValue(input, value, min, max, step);
    if (next === null) setDraft(String(value));
    else { setDraft(String(next)); onChange(next); }
  };
  // The range follows the draft while dragging (bound to `value`, every re-render would snap the thumb back).
  const shown = Number(draft);
  const rangeValue = draft.trim() && Number.isFinite(shown) ? Math.min(max, Math.max(min, shown)) : value;
  return (
    <div class={cx('slider', pending && 'is-pending')} aria-busy={pending || undefined}>
      <label for={id} class="field-label">{label}</label>
      <div class="slider-row">
        <input id={id} type="range" min={min} max={max} step={step} value={rangeValue} disabled={disabled}
          onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          onChange={(e) => commit((e.target as HTMLInputElement).value)} />
        <button type="button" class="step" aria-label={`Less ${label.toLowerCase()}`} disabled={disabled || value <= min} onClick={() => commit(value - step)}><Icon name="minus" size={13} /></button>
        <input class="num-input num" inputMode="decimal" aria-label={label} value={draft} disabled={disabled}
          onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(draft); if (e.key === 'ArrowUp') { e.preventDefault(); commit(value + step); } if (e.key === 'ArrowDown') { e.preventDefault(); commit(value - step); } }} />
        <button type="button" class="step" aria-label={`More ${label.toLowerCase()}`} disabled={disabled || value >= max} onClick={() => commit(value + step)}><Icon name="plus" size={13} /></button>
        {unit && <span class="unit">{unit}</span>}
      </div>
    </div>
  );
}

// ---- Select ---------------------------------------------------------------------------------

export interface SelectProps<V extends string> {
  label: string;
  value: V;
  options: Array<{ value: V; label: string; disabled?: string }>;
  onChange: (v: V) => void;
  hideLabel?: boolean;
  pending?: boolean;
}

export function Select<V extends string>({ label, value, options, onChange, hideLabel, pending }: SelectProps<V>) {
  const id = useId();
  return (
    <div class={cx('field', pending && 'is-pending')}>
      <label for={id} class={hideLabel ? 'sr-only' : 'field-label'}>{label}</label>
      <span class="select">
        <select id={id} value={value} aria-busy={pending || undefined} onChange={(e) => {
          const el = e.target as HTMLSelectElement;
          // While the last choice saves, a new one waits: put the stored value back on screen.
          if (pending) el.value = value;
          else onChange(el.value as V);
        }}>
          {options.map((o) => <option key={o.value} value={o.value} disabled={!!o.disabled} title={o.disabled}>{o.label}</option>)}
        </select>
        <Icon name="chevron-down" size={14} class="select-arrow" />
      </span>
    </div>
  );
}

// ---- Text field ------------------------------------------------------------------------------

export interface TextFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** Shown next to the field (inline, not a popup). */
  error?: string | null;
  hint?: string;
  hideLabel?: boolean;
  type?: 'text' | 'email' | 'url' | 'search' | 'tel' | 'time' | 'date';
  placeholder?: string;
  autoComplete?: string;
  disabled?: boolean;
  onBlur?: () => void;
  class?: string;
}

export function TextField({ label, value, onChange, error, hint, hideLabel, class: cls, type = 'text', placeholder, autoComplete, disabled, onBlur }: TextFieldProps) {
  const id = useId();
  const msgId = `${id}-msg`;
  return (
    <div class={cx('field', error && 'has-error', cls)}>
      <label for={id} class={hideLabel ? 'sr-only' : 'field-label'}>{label}</label>
      <input id={id} class="text-input" value={value} aria-invalid={!!error || undefined} aria-describedby={error || hint ? msgId : undefined}
        type={type as 'text'} placeholder={placeholder} autoComplete={autoComplete} disabled={disabled} onBlur={onBlur}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)} />
      <span id={msgId} class={cx('field-msg', error && 'is-error')}>{error ?? hint ?? ''}</span>
    </div>
  );
}

// ---- Feedback: skeleton, empty, error, pending --------------------------------------------------

/** A placeholder at the final size of what's loading (nothing jumps). */
export function Skeleton({ w = 'full', h = 'line', class: cls }: { w?: 'xs' | 'sm' | 'md' | 'lg' | 'full'; h?: 'line' | 'value' | 'row' | 'icon'; class?: string }) {
  return <span class={cx('skeleton', `sk-w-${w}`, `sk-h-${h}`, cls)} aria-hidden="true" />;
}

export function EmptyState({ icon = 'inbox', title, children }: { icon?: IconName; title: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <Icon name={icon} size={18} />
      <div>
        <p class="empty-title">{title}</p>
        {children && <p class="meta">{children}</p>}
      </div>
    </div>
  );
}

export function InlineError({ error, onRetry, children }: { error?: unknown; onRetry?: () => void; children?: ComponentChildren }) {
  return (
    <div class="inline-error" role="alert">
      <Icon name="alert" size={14} />
      <span class="inline-error-text">{children ?? errorText(error)}</span>
      {onRetry && <Button size="sm" variant="ghost" icon="refresh-cw" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <Icon name="loader" size={size} strokeWidth={2} class="spin" />;
}

/** What's running in the background, quietly (UI-SPEC 3 pending objects). */
export function PendingNote({ children }: { children: ComponentChildren }) {
  return (
    <span class="pending-note" role="status">
      <Spinner size={12} />
      {children}
    </span>
  );
}

// ---- Small helpers -------------------------------------------------------------------------------

/** Calls `fn` every `ms` while the page is visible (and once when it becomes visible again). */
export function useVisibleInterval(fn: () => void, ms: number): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!timer) timer = setInterval(() => ref.current(), ms); };
    const stop = () => { if (timer) clearInterval(timer); timer = null; };
    const onVis = () => { if (document.visibilityState === 'visible') { ref.current(); start(); } else stop(); };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [ms]);
}
