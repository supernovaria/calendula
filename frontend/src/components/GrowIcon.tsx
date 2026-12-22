/**
 * "Grow your own": a seed packet with the Calendula mark on its front (G1a on the design canvas).
 * The packet is an outline icon in the text colour; the mark keeps the theme's own colours.
 */
import { Icon } from './icons';
import { Mark } from './Mark';

export function GrowIcon({ size = 17, strong = false }: { size?: number; strong?: boolean }) {
  return (
    <span class="grow-icon" aria-hidden="true">
      <Icon name="seed-packet" size={size} strong={strong} />
      <Mark size={Math.round(size * 0.52)} class="grow-icon-mark" />
    </span>
  );
}
