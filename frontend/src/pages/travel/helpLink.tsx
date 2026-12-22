/**
 * Links into the help page "How travel blocks decide" (/travel/help#<section>). The router
 * knows paths only, so the section travels in location.hash and the page scrolls to it.
 */
import type { ComponentChildren } from 'preact';
import { hrefFor, navigate, path } from '../../app/router';
import { Icon } from '../../components/icons';
import { Tooltip } from '../../components/ui';

export const HELP_PATH = '/travel/help';

export type HelpSection = 'when' | 'modes' | 'events' | 'going-home' | 'work' | 'trips' | 'round-trips' | 'buffers' | 'your-choice' | 'keywords' | 'maybe' | 'away';

/** Scrolls the help page to a section (the one in the URL when none is given). */
export function scrollToSection(id = location.hash.slice(1), smooth = false): void {
  if (!id) return;
  document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'instant' });
}

export function openHelp(section?: HelpSection): void {
  const already = path.value === HELP_PATH;
  navigate(HELP_PATH);
  history.replaceState(null, '', `${hrefFor(HELP_PATH)}${location.search}${section ? `#${section}` : ''}`);
  if (already) scrollToSection(section);
}

export function HelpLink({ section, class: cls, children }: { section?: HelpSection; class?: string; children: ComponentChildren }) {
  return (
    <a class={cls} href={`${hrefFor(HELP_PATH)}${section ? `#${section}` : ''}`}
      onClick={(e) => { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); openHelp(section); }}>
      {children}
    </a>
  );
}

/** The small "?" next to a setting: how it works, on the help page. */
export function HelpQ({ section, text = 'How this works', wide }: { section: HelpSection; text?: string; wide?: boolean }) {
  return (
    <Tooltip text={text} side={wide ? 'bottom' : 'top'} class={wide ? 'help-q-tip is-wide' : 'help-q-tip'}>
      <HelpLink section={section} class="help-q"><Icon name="circle-help" size={14} label={text} /></HelpLink>
    </Tooltip>
  );
}
