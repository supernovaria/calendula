/** Tells the Sources list to reload after a change made elsewhere (one source, templates, an undo). */
import { signal } from '@preact/signals';

export const sourcesChanged = signal(0);
export const bumpSources = () => { sourcesChanged.value++; };
