/**
 * The Calendula mark (M1s) in a theme's colours. Path data and gradient stops are generated
 * at build time (scripts/gen-assets.ts → theme/mark.generated.ts). Petals are separated by
 * a 2-unit line in the background colour behind the mark: set `--mark-sep` on a parent
 * (defaults to --bg; cards set it to --surface).
 */
import { useId } from 'preact/hooks';
import { MARK_COLOURS, MARK_GEOMETRY } from '../theme/mark.generated';
import { resolvedMode, theme as currentTheme } from '../theme/appearance';
import type { ResolvedMode, ThemeId } from '../theme/themes';

export interface MarkProps {
  size?: number;
  /** Defaults to the current theme and mode. */
  theme?: ThemeId;
  mode?: ResolvedMode;
  class?: string;
  label?: string;
}

export function Mark({ size = 22, theme, mode, class: cls, label }: MarkProps) {
  const t = theme ?? currentTheme.value;
  const m = mode ?? resolvedMode.value;
  const c = MARK_COLOURS[t][m];
  const id = `mk${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const g = MARK_GEOMETRY;
  const sepClass = c.edge ? 'mark-sep mark-sep-ivory' : 'mark-sep';
  return (
    <svg
      class={cls ? `mark ${cls}` : 'mark'}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
    >
      <defs>
        <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={g.gradient.cx} cy={g.gradient.cy} r={g.gradient.r} gradientTransform={g.gradient.transform}>
          {c.stops.map((s) => <stop key={s.offset} offset={s.offset} stop-color={s.color} />)}
        </radialGradient>
      </defs>
      {g.petals.map((d, i) => <path key={i} d={d} fill={`url(#${id})`} class={sepClass} />)}
      <path d={g.half} fill={`url(#${id})`} />
      <path d={g.halfEdge} fill="none" class={sepClass} />
      <path d={g.centre} fill={c.centre} class={sepClass} />
    </svg>
  );
}
