/** Small pieces shared by the Sources pages (page-local; the app-wide ones are in components/ui.tsx). */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { Chip, PendingNote, Tooltip } from '../../components/ui';
import { pendingText, sourceHealthText } from '../../wording';
import { cx } from '../../lib/cx';


/** A calendar's own colour (from Google). Set from script: the CSP forbids style attributes. */
export function ColorDot({ color }: { color: string | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.backgroundColor = color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : '';
  }, [color]);
  return <span ref={ref} class={cx('color-dot', !color && 'is-none')} aria-hidden="true" />;
}

/** Health, quietly when fine and clearly when not. Pending work and "off" take its place. */
export function HealthBadge({ source, now, compact }: { source: Pick<T.Source, 'health' | 'pending' | 'enabled'>; now: number; compact?: boolean }) {
  if (source.pending) return <PendingNote>{pendingText(source.pending)}</PendingNote>;
  if (!source.enabled) return <span class="health is-off">Off</span>;
  const h = source.health;
  if (h.status === 'ok') {
    return (
      <span class="health is-ok">
        <Icon name="check" size={12} strokeWidth={2.4} />Working
      </span>
    );
  }
  const text = sourceHealthText(h, now);
  const chip = <Chip tone={h.status === 'error' ? 'danger' : 'warn'} icon="alert" class="health-chip">{compact && h.status === 'error' ? 'Can’t read' : text.replace(/\.$/, '')}</Chip>;
  return compact && h.status === 'error' ? <Tooltip text={text}>{chip}</Tooltip> : chip;
}

/** The small "New" marker on auto-added sources until they're opened. */
export function NewMarker() {
  return (
    <Tooltip text="Added on its own: it’s new in the sender account">
      <span class="new-marker">New</span>
    </Tooltip>
  );
}

/** A link that leaves the app, opening in a new tab. */
export function ExternalLink({ href, children, iconOnly, label }: { href: string; children?: ComponentChildren; iconOnly?: boolean; label?: string }) {
  if (iconOnly) {
    return (
      <Tooltip text={label ?? 'Open'}>
        <a class="icon-btn" href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
          <Icon name="external-link" size={15} />
        </a>
      </Tooltip>
    );
  }
  return (
    <a class="ext-link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon name="external-link" size={12} strokeWidth={2} />
    </a>
  );
}
