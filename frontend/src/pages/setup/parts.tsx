/** Small pieces of the setup guide (Guide.tsx). */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '../../components/icons';
import { Button } from '../../components/ui';
import { cx } from '../../lib/cx';

/** The public code. Null until it's published: the page then says the link is coming. */
export const REPO_URL: string | null = 'https://github.com/supernovaria/calendula';
export const doc = (name: string) => (REPO_URL ? `${REPO_URL}/blob/master/docs/${name}` : null);

export const Kw = ({ children }: { children: string }) => <code class="kw">{children}</code>;

/** A link to the code or one of its docs, or plain text while the code isn't public yet. */
export function RepoLink({ href, children }: { href: string | null; children: ComponentChildren }) {
  if (!href) return <span class="setup-soon" title="The link follows when the code is public">{children}</span>;
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}<Icon name="external-link" size={12} class="setup-ext" /></a>;
}

/** A helper's name with its icon in front, in the wording the page uses around it. */
export function Feat({ kind, children }: { kind: 'travel' | 'invites'; children: ComponentChildren }) {
  return (
    <span class="feat">
      <Icon name={kind === 'travel' ? 'tram' : 'river'} size={14} />
      {children}
    </span>
  );
}

/** A short aside that opens in place: a question or a term, and its answer under it. */
export function Aside({ label, inline, children }: { label: string; inline?: boolean; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="aside-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{label}</button>
      {open && (inline ? <span class="aside-inline"> ({children})</span> : <span class="aside-text">{children}</span>)}
    </>
  );
}

export const MAPS_PRICING = 'https://mapsplatform.google.com/pricing/';

/** What to paste to Claude; `extra` narrows it to one of the two automations. */
export const claudePrompt = (extra = '') =>
  `Please set up my own Calendula from ${REPO_URL ?? '<link to the code>'}. ${extra ? `${extra} ` : ''}` +
  'Read docs/SETUP-FOR-CLAUDE.md first, ask me everything you need from me in one go, then do the steps.';

/** Words or a command to copy, with the button beside them. */
export function CopyBox({ text, code }: { text: string; code?: boolean }) {
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  // Without clipboard access, the words are selected instead, ready for Ctrl+C.
  const selectText = () => { if (box.current) getSelection()?.selectAllChildren(box.current); };
  const copy = () => {
    if (!navigator.clipboard) { selectText(); return; }
    navigator.clipboard.writeText(text).then(() => setCopied(true), selectText);
  };
  return (
    <div class={cx('setup-prompt', code && 'is-code')}>
      <p class="setup-prompt-text" ref={box}>{text}</p>
      <Button size="sm" variant="outline" icon={copied ? 'check' : 'copy'} onClick={copy} aria-live="polite">
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
