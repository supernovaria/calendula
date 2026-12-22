/** A page's title row: the mark sits left of the title on the phone (UI-DESIGN 2). */
import type { ComponentChildren } from 'preact';
import { Mark } from './Mark';
import { Icon } from './icons';
import { hrefFor, navigate } from '../app/router';
import { addDemo } from '../lib/demo';
import { signedOutView } from '../lib/signin';

export function PageHeader({ title, children, phone }: { title: string; children?: ComponentChildren; phone?: ComponentChildren }) {
  return (
    <header class="page-head">
      <Mark size={24} class="phone-only page-mark" />
      <h1>{title}</h1>
      <div class="page-head-fill" />
      {children && <div class="page-head-actions desktop-only">{children}</div>}
      {phone && <div class="page-head-actions phone-only">{phone}</div>}
    </header>
  );
}

/** "‹ Sources" above a sub-page's title. */
export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <a
      class="back-link"
      href={hrefFor(to)}
      onClick={(e) => { e.preventDefault(); navigate(to); }}
    >
      <Icon name="chevron-left" size={14} strokeWidth={2} />
      {label}
    </a>
  );
}

/**
 * A link to another page of the app: navigates in place, still opens a new tab with Ctrl/middle click.
 * On a page read without signing in (the help page), it opens that page in the demo instead.
 */
export function AppLink({ to, class: cls, children }: { to: string; class?: string; children: ComponentChildren }) {
  if (signedOutView()) return <a class={cls} href={addDemo(to)}>{children}</a>;
  return (
    <a class={cls} href={hrefFor(to)}
      onClick={(e) => { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); navigate(to); }}>
      {children}
    </a>
  );
}
