/**
 * Appearance (UI-DESIGN 1, 4): mode Auto / Light / Dark and the colour theme, each theme
 * previewed with the mark and its fill and ink. Saved through setAppearance() (theme/appearance.ts:
 * applied at once, then PATCH /appearance).
 */
import { Mark } from '../../components/Mark';
import { Icon } from '../../components/icons';
import { Card, InlineError, Segmented, Spinner } from '../../components/ui';
import { appearanceError, appearanceSaving, appearanceSynced, mode, resolvedMode, setAppearance, theme } from '../../theme/appearance';
import { MODES, THEME_IDS, THEMES, type Mode } from '../../theme/themes';

const MODE_LABEL: Record<Mode, string> = { auto: 'Auto', light: 'Light', dark: 'Dark' };

/** Arrow keys move through the themes and pick one, as in any radio group; Tab stops once. */
function onThemeKey(e: KeyboardEvent) {
  const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
  if (!fwd && e.key !== 'ArrowLeft' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const i = THEME_IDS.indexOf(theme.value);
  const next = THEME_IDS[(i + (fwd ? 1 : THEME_IDS.length - 1)) % THEME_IDS.length]!;
  void setAppearance({ theme: next });
  const root = e.currentTarget as HTMLElement;
  requestAnimationFrame(() => root.querySelector<HTMLElement>(`[data-theme="${next}"]`)?.focus());
}

export function AppearanceCard() {
  const m = resolvedMode.value;
  const status = appearanceSaving.value ? <span class="meta save-state"><Spinner size={12} />Saving…</span>
    : appearanceSynced.value === false ? <span class="meta save-state">This device only</span>
    : null;
  return (
    <Card title="Appearance" class="settings-card" actions={status}>
      <div class="set-row">
        <div class="set-text">
          <span class="set-label" id="mode-label">Mode</span>
          <span class="meta">{mode.value === 'auto' ? `Follows this device: ${m} now.` : 'The same on every device.'}</span>
        </div>
        <div class="set-control">
          <Segmented labelledBy="mode-label" value={mode.value} options={MODES.map((x) => ({ id: x, label: MODE_LABEL[x] }))}
            onChange={(x) => void setAppearance({ mode: x })} />
        </div>
      </div>
      <div class="set-row theme-row">
        <div class="set-text">
          <span class="set-label" id="theme-label">Colour</span>
          <span class="meta">On Android the app icon updates when Chrome next refreshes it; on iPhone it keeps the icon from install.</span>
        </div>
        <div class="theme-grid set-wide" role="radiogroup" aria-labelledby="theme-label" onKeyDown={onThemeKey}>
          {THEME_IDS.map((id) => {
            const on = theme.value === id;
            return (
              <button type="button" key={id} role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-theme={id} data-mode={m}
                class={on ? 'theme-tile is-on' : 'theme-tile'} onClick={() => void setAppearance({ theme: id })}>
                <Mark theme={id} mode={m} size={34} class="theme-mark" />
                <span class="theme-name">{THEMES[id].name}</span>
                <span class="theme-swatch" aria-hidden="true"><span class="sw-fill" /><span class="sw-ink">Aa</span></span>
                <span class="theme-check" aria-hidden="true">{on && <Icon name="check" size={11} strokeWidth={3.2} />}</span>
              </button>
            );
          })}
        </div>
        {appearanceSynced.value === false && (
          <p class="set-note set-wide">The server doesn’t store the appearance yet, so other devices keep their own.</p>
        )}
        {appearanceError.value ? <div class="set-wide"><InlineError error={appearanceError.value} /></div> : null}
      </div>
    </Card>
  );
}
