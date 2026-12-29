/**
 * "Grow your own": a seed packet with a calendula on its front, seen from above (the first mark, M1: simpler, so it reads when small).
 * The packet is an outline icon in the text colour; the mark keeps the theme's own colours.
 */
import { Icon } from './icons';
import { Mark } from './Mark';

export function GrowIcon({ size = 17, strong = false }: { size?: number; strong?: boolean }) {
  return (
    <span class="grow-icon" aria-hidden="true">
      <Icon name="seed-packet" size={size} strong={strong} />
      <Mark view="front" size={Math.round(size * 0.56)} class="grow-icon-mark" />
    </span>
  );
}
