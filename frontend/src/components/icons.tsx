/**
 * The icon set: 24 px grid, round caps and joins, currentColor; stroke 1.7 at rest, 1.9
 * when selected (UI-DESIGN 4).
 *
 * Paths copied from Lucide (https://lucide.dev), ISC License:
 *   Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
 *   All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 *   Permission to use, copy, modify, and/or distribute this software for any purpose with or
 *   without fee is hereby granted, provided that the above copyright notice and this permission
 *   notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL
 *   WARRANTIES WITH REGARD TO THIS SOFTWARE.
 * The full notice is in src/assets/LICENSES.md.
 *
 * The Sources icon (J6, two streams joining into a meandering river) is Calendula's own:
 * geometry from docs/design/reference/gen_river2.py (J6).
 */
import type { JSX } from 'preact';

const J6_STREAMS = 'M3 2.2c2 .6 3.4 1.8 4.6 3.2S10.2 7.6 12 8M21 2.2c-2 .6-3.4 1.8-4.6 3.2S13.8 7.6 12 8';
const J6_RIVER = 'M11.84 8.73L12.47 8.88L12.99 9.04L13.43 9.23L13.80 9.44L14.08 9.65L14.29 9.86L14.43 10.05L14.51 10.23L14.54 10.37L14.54 10.50L14.50 10.63L14.44 10.78L14.32 10.94L14.15 11.12L13.91 11.32L13.59 11.51L13.21 11.70L12.74 11.88L12.20 12.04L11.56 12.18L10.78 12.34L10.03 12.56L9.34 12.83L8.73 13.14L8.17 13.49L7.69 13.90L7.28 14.36L6.96 14.88L6.74 15.45L6.63 16.05L6.66 16.66L6.80 17.26L7.06 17.82L7.42 18.34L7.86 18.80L8.37 19.21L8.96 19.57L9.61 19.88L10.33 20.15L11.08 20.35L11.49 20.46L11.81 20.57L12.08 20.68L12.30 20.80L12.49 20.91L12.62 21.01L12.71 21.10L12.76 21.17L12.76 21.20L12.74 21.20L12.70 21.16L12.67 21.08L12.64 20.98L12.63 20.88L12.64 20.80L12.64 20.76L12.63 20.74L12.59 20.76L12.52 20.80L12.35 20.90L14.45 23.70L14.73 23.46L15.04 23.15L15.31 22.81L15.55 22.43L15.73 22.01L15.85 21.55L15.88 21.07L15.84 20.59L15.71 20.14L15.51 19.73L15.26 19.36L14.97 19.04L14.64 18.77L14.29 18.53L13.92 18.32L13.52 18.14L13.10 17.98L12.65 17.85L12.18 17.73L11.72 17.65L11.10 17.51L10.60 17.36L10.17 17.19L9.83 17.01L9.56 16.83L9.36 16.65L9.22 16.50L9.14 16.37L9.09 16.26L9.07 16.15L9.07 16.03L9.10 15.89L9.18 15.71L9.34 15.51L9.56 15.28L9.88 15.05L10.28 14.81L10.76 14.60L11.34 14.40L12.04 14.22L12.77 14.03L13.45 13.79L14.07 13.51L14.62 13.19L15.10 12.84L15.51 12.45L15.85 12.02L16.10 11.56L16.26 11.06L16.31 10.55L16.25 10.03L16.09 9.55L15.83 9.11L15.49 8.71L15.09 8.37L14.62 8.06L14.08 7.80L13.49 7.58L12.84 7.40L12.16 7.27Z';

const ICONS = {
  compass: (
    <>
      <path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" />
      <circle cx="12" cy="12" r="10" />
    </>
  ),
  river: (
    <>
      <path d={J6_STREAMS} stroke-width="1.3" />
      <path d={J6_RIVER} fill="currentColor" stroke="none" />
      <circle cx="13.4" cy="22.3" r="1.72" fill="currentColor" stroke="none" />
    </>
  ),
  tram: (
    <>
      <rect width="16" height="16" x="4" y="3" rx="2" />
      <path d="M4 11h16" /><path d="M12 3v8" /><path d="m8 19-2 3" /><path d="m18 22-2-3" />
      <path d="M8 15h.01" /><path d="M16 15h.01" />
    </>
  ),
  settings: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  send: (
    <>
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </>
  ),
  'calendar-plus': (
    <>
      <path d="M8 2v4" /><path d="M16 2v4" />
      <path d="M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8" />
      <path d="M3 10h18" /><path d="M16 19h6" /><path d="M19 16v6" />
    </>
  ),
  'copy-x': (
    <>
      <path d="m12 12 6 6" /><path d="m12 18 6-6" />
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </>
  ),
  'skip-forward': (
    <>
      <path d="M5 4l10 8-10 8z" />
      <path d="M19 5v14" />
    </>
  ),
  check: <path d="M20 6 9 17l-5-5" />,
  'refresh-cw': (
    <>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </>
  ),
  'chevron-left': <path d="m15 18-6-6 6-6" />,
  'chevron-right': <path d="m9 18 6-6-6-6" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  'chevron-up': <path d="m18 15-6-6-6 6" />,
  x: (
    <>
      <path d="M18 6 6 18" /><path d="m6 6 12 12" />
    </>
  ),
  plus: (
    <>
      <path d="M5 12h14" /><path d="M12 5v14" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  trash: (
    <>
      <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </>
  ),
  alert: (
    <>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" /><path d="M12 17h.01" />
    </>
  ),
  'external-link': (
    <>
      <path d="M15 3h6v6" /><path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </>
  ),
  inbox: (
    <>
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </>
  ),
  copy: (
    <>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </>
  ),
  // A seed packet with the simplest of flowers on its front ("Grow your own"), to read when small. The flower takes the accent.
  'seed-packet': (
    <>
      <path d="M6.5 3h11A1.5 1.5 0 0 1 19 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3z" />
      <path d="M5 7.5h14" />
      <g class="icon-flower" fill="currentColor" stroke="none">
        <circle cx="12" cy="11.4" r="1.9" /><circle cx="14.71" cy="13.37" r="1.9" /><circle cx="13.68" cy="16.56" r="1.9" /><circle cx="10.32" cy="16.56" r="1.9" /><circle cx="9.29" cy="13.37" r="1.9" />
      </g>
    </>
  ),
  // The growing process, one per part of the setup guide (Guide.tsx).
  flower: (
    <g class="icon-flower" fill="currentColor" stroke="none">
      <circle cx="12" cy="6.6" r="4.2" /><circle cx="17.9" cy="10.9" r="4.2" /><circle cx="15.6" cy="17.8" r="4.2" /><circle cx="8.4" cy="17.8" r="4.2" /><circle cx="6.1" cy="10.9" r="4.2" />
    </g>
  ),
  // Calendula seeds as they really look: curled, with a spiny back.
  seeds: (
    <>
      <path d="M9.6 11.4L8.7 11.9L7.6 12.1L6.5 12.0L5.5 11.6L4.6 10.9L3.9 9.9L3.5 8.8L3.5 7.6L3.8 6.5L4.4 5.5L5.2 4.7L6.2 4.2L7.3 4.1L8.3 4.3L8.3 4.5L7.4 4.8L6.7 5.2L6.1 5.8L5.7 6.4L5.4 7.1L5.3 7.8L5.4 8.5L5.6 9.1L5.9 9.7L6.4 10.3L7.0 10.7L7.7 11.0L8.6 11.2L9.5 11.2ZM14.0 7.0L14.6 6.2L15.4 5.7L16.4 5.4L17.5 5.5L18.5 5.8L19.4 6.4L20.0 7.3L20.4 8.3L20.5 9.4L20.3 10.5L19.8 11.4L19.1 12.1L18.2 12.6L17.3 12.7L17.2 12.5L17.9 12.0L18.4 11.4L18.7 10.7L18.9 10.1L18.9 9.4L18.7 8.8L18.5 8.2L18.1 7.7L17.6 7.3L17.1 6.9L16.4 6.8L15.7 6.7L14.9 6.8L14.1 7.1ZM14.3 14.7L15.0 15.3L15.6 16.2L15.9 17.2L15.8 18.3L15.5 19.3L14.8 20.2L13.9 20.9L12.9 21.3L11.8 21.4L10.7 21.2L9.8 20.7L9.0 20.0L8.6 19.1L8.4 18.1L8.6 18.1L9.2 18.7L9.8 19.2L10.4 19.6L11.1 19.8L11.8 19.8L12.5 19.6L13.1 19.4L13.6 19.0L14.0 18.5L14.4 17.9L14.5 17.2L14.6 16.5L14.4 15.7L14.1 14.9Z" fill="currentColor" stroke-width=".5" />
      <path d="M6.8 12.0L6.5 13.0M4.2 10.3L3.3 10.8M3.7 7.2L2.6 7.0M5.5 4.7L4.9 3.8M16.2 5.6L16.1 4.6M19.0 6.2L19.6 5.5M20.4 8.8L21.4 8.6M19.6 11.5L20.4 12.0M15.7 17.0L16.7 16.9M15.0 19.8L15.8 20.5M12.5 21.3L12.6 22.3M9.7 20.5L9.1 21.3" stroke-width="1.2" />
    </>
  ),
  'watering-can': (
    <>
      <g transform="rotate(-24 13 11)">
        <path d="M10.5 7.5h8l.8 8.6a1.2 1.2 0 0 1-1.2 1.4h-7.2a1.2 1.2 0 0 1-1.2-1.4z" />
        <path d="M9.9 14.4 4.6 8.6" /><path d="m2.9 10.2 3.4-3.1" />
        <path d="M12 7.5c0-4.6 9.6-5 9.6 1.2 0 2.4-1 3.9-2.6 4.6" />
      </g>
      <path d="M2.6 17.2v1.2M5.4 18.8V20M2.6 21.4v.6" />
    </>
  ),
  // Two leaves just out of a mound of soil.
  'sprout-soil': (
    <>
      <path d="M2 20.5h20" /><path d="M5.5 20.5c1.2-2.9 3.5-4.3 6.5-4.3s5.3 1.4 6.5 4.3" />
      <path d="M12 16.2V9.5" />
      <path d="M12 11.5c-.4-3.3-2.7-5-6.5-4.9.1 3.5 2.6 5.5 6.5 4.9z" /><path d="M12 9.7c.4-3.5 2.8-5.3 6.8-5.2-.1 3.7-2.8 5.8-6.8 5.2z" />
    </>
  ),
  loader: <path d="M21 12a9 9 0 1 1-6.219-8.56" />,
  // Travel
  'map-pin': (
    <>
      <path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" />
      <circle cx="12" cy="10" r="3" />
    </>
  ),
  route: (
    <>
      <circle cx="6" cy="19" r="3" /><circle cx="18" cy="5" r="3" />
      <path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" />
    </>
  ),
  'pop-out': (
    <>
      <path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4" /><rect width="10" height="7" x="12" y="13" rx="2" />
    </>
  ),
  'before-after': (
    <>
      <path d="M8 19H5c-1 0-2-1-2-2V7c0-1 1-2 2-2h3" /><path d="M16 5h3c1 0 2 1 2 2v10c0 1-1 2-2 2h-3" /><path d="M12 4v16" />
    </>
  ),
  'panel-left': (
    <>
      <rect width="18" height="18" x="3" y="3" rx="2" /><path d="M9 3v18" />
    </>
  ),
  'circle-pause': (
    <>
      <circle cx="12" cy="12" r="10" /><line x1="10" x2="10" y1="15" y2="9" /><line x1="14" x2="14" y1="15" y2="9" />
    </>
  ),
  pencil: (
    <>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
      <path d="m15 5 4 4" />
    </>
  ),
  keyboard: (
    <>
      <path d="M10 8h.01" /><path d="M12 12h.01" /><path d="M14 8h.01" /><path d="M16 12h.01" /><path d="M18 8h.01" />
      <path d="M6 8h.01" /><path d="M7 16h10" /><path d="M8 12h.01" />
      <rect width="20" height="16" x="2" y="4" rx="2" />
    </>
  ),
  // Sources
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </>
  ),
  // Not Lucide's: a bigger, pointed blade, so it still reads as a shovel at 16px.
  shovel: (
    <>
      <path d="m17 2 5 5" />
      <path d="m11.6 12.4 7.9-7.9" />
      <path d="M7.2 8 16 16.8c-1.6 3.6-6.6 5.7-14 5.2C1.5 14.6 3.6 9.6 7.2 8z" />
    </>
  ),
  calendar: (
    <>
      <path d="M8 2v4" /><path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" />
    </>
  ),
  repeat: (
    <>
      <path d="m17 2 4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </>
  ),
  // Travel: trip categories and the help link
  // Lucide's circle-help without the circle; "sliders-horizontal" and "redo-2" follow.
  question: (
    <>
      <path d="M8 8.6a4.2 4.2 0 0 1 8.1 1.4c0 2.8-4.1 3.6-4.1 5.6" /><path d="M12 20h.01" />
    </>
  ),
  sliders: (
    <>
      <path d="M21 4h-7" /><path d="M10 4H3" /><path d="M21 12h-9" /><path d="M8 12H3" /><path d="M21 20h-5" /><path d="M12 20H3" />
      <path d="M14 2v4" /><path d="M8 10v4" /><path d="M16 18v4" />
    </>
  ),
  redo: (
    <>
      <path d="m15 14 5-5-5-5" /><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.500 20H13" />
    </>
  ),
  'circle-help': (
    <>
      <circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><path d="M12 17h.01" />
    </>
  ),
  'train-front': (
    <>
      <path d="M8 3.1V7a4 4 0 0 0 8 0V3.1" /><path d="m9 15-1-1" /><path d="m15 15 1-1" />
      <path d="M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z" /><path d="m8 19-2 3" /><path d="m16 19 2 3" />
    </>
  ),
  plane: (
    <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" />
  ),
  bus: (
    <>
      <path d="M8 6v6" /><path d="M15 6v6" /><path d="M2 12h19.6" />
      <path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3" />
      <circle cx="7" cy="18" r="2" /><path d="M9 18h5" /><circle cx="16" cy="18" r="2" />
    </>
  ),
  ship: (
    <>
      <path d="M12 10.189V14" /><path d="M12 2v3" /><path d="M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6" />
      <path d="M19.38 20A11.6 11.6 0 0 0 21 14l-8.188-3.639a2 2 0 0 0-1.624 0L3 14a11.6 11.6 0 0 0 2.81 7.76" />
      <path d="M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1" />
    </>
  ),
  'arrow-right': (
    <>
      <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
    </>
  ),
} satisfies Record<string, JSX.Element>;

export type IconName = keyof typeof ICONS;

export interface IconProps {
  name: IconName;
  size?: number;
  /** Selected: stroke 1.9 instead of 1.7. */
  strong?: boolean;
  strokeWidth?: number;
  class?: string;
  label?: string;
}

export function Icon({ name, size = 16, strong = false, strokeWidth, class: cls, label }: IconProps) {
  return (
    <svg
      class={cls ? `icon ${cls}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth ?? (strong ? 1.9 : 1.7)}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={label ? undefined : 'true'}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      {ICONS[name]}
    </svg>
  );
}
