/**
 * The shell: desktop left menu or phone tab bar, the snapping page stack, sub-pages,
 * the Ctrl+K search, the shortcuts overlay and the undo snackbar.
 */
import { signal } from '@preact/signals';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CALENDAR, MENU, PAGES, SUBPAGES } from '../pages';
import { activePage, hrefFor, isStackPath, matchSubPage, navigate, pageIdFor, path, type PageDef } from './router';
import { Icon } from '../components/icons';
import { Mark } from '../components/Mark';
import { IconButton, Keys } from '../components/ui';
import { UndoSnackbar } from '../components/Snackbar';
import { MOCK_AVAILABLE, mockScenario } from '../api/client';
import { cx } from '../lib/cx';
import { demo } from '../lib/demo';
import { Setup, SETUP_PATH } from '../pages/setup/Setup';
import { COMPARE_PATH, COMPARE_TITLE, YourCalendar } from '../pages/calendar/YourCalendar';
import { DemoBand } from './DemoBand';


const paletteOpen = signal(false);
const shortcutsOpen = signal(false);

/** The left menu shows only its icons. Kept in this browser: it's about this screen. */
const NARROW_KEY = 'calendula.menuNarrow';
const narrow = signal((() => { try { return localStorage.getItem(NARROW_KEY) === '1'; } catch { return false; } })());
function setNarrow(on: boolean): void {
  narrow.value = on;
  try { if (on) localStorage.setItem(NARROW_KEY, '1'); else localStorage.removeItem(NARROW_KEY); } catch { /* then only until the next load */ }
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether a key event happened while typing (shortcuts stay out of the way then). */
function isTyping(e: KeyboardEvent): boolean {
  const el = e.target;
  return el instanceof Element && !!el.closest('input, textarea, select, [contenteditable="true"]');
}

export function App() {
  const p = path.value;
  // /setup stands outside the pages of the stack: the demo's menu has it, and it's read signed out too.
  const setup = p === SETUP_PATH;
  // The demo opens on what Calendula puts into Google Calendar, with and without it.
  const compare = demo && p === COMPARE_PATH;
  // The calendar: outside the stack, it fills the window (pages/calendar-editor).
  const calendar = p === CALENDAR.path || p.startsWith(`${CALENDAR.path}/`);
  const sub = setup || compare || calendar || isStackPath(PAGES, p) ? null : matchSubPage(SUBPAGES, p);
  const selected = setup ? 'setup' : compare ? 'compare' : calendar ? 'calendar' : sub ? sub.def.parent : activePage.value;

  // Unknown paths fall back to the Overview.
  useEffect(() => {
    if (!setup && !compare && !calendar && !sub && !isStackPath(PAGES, p)) navigate(PAGES[0]!.path, { replace: true });
    if (p === '/') navigate(demo ? COMPARE_PATH : PAGES[0]!.path, { replace: true });
  }, [p, sub, setup, compare, calendar]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        paletteOpen.value = !paletteOpen.value;
        shortcutsOpen.value = false;
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e)) return;
      if (e.key === 'Escape') { paletteOpen.value = false; shortcutsOpen.value = false; return; }
      if (paletteOpen.value) return;
      if (e.key === '?') { e.preventDefault(); shortcutsOpen.value = !shortcutsOpen.value; return; }
      if (shortcutsOpen.value) return; // the overlay is modal: nothing moves behind it
      if (e.key.toLowerCase() === 'b' && !e.shiftKey) { e.preventDefault(); setNarrow(!narrow.value); return; }
      const page = MENU.find((x) => x.key === e.key);
      if (page) { e.preventDefault(); navigate(page.path); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const shell = (
    <div class={cx('shell', narrow.value && 'is-narrow')}>
      <DesktopNav selected={selected} />
      <main class="main">
        {calendar ? <CALENDAR.component /> : setup || compare ? (
          <div class="subpage" key={p}>
            <div class="content">{setup ? <Setup /> : <><YourCalendar /><GrowFooter /></>}</div>
          </div>
        ) : sub ? (
          <div class="subpage" key={p}>
            <div class="content"><sub.def.component params={sub.params} />{demo && <GrowFooter />}</div>
          </div>
        ) : (
          <Stack />
        )}
      </main>
      <TabBar selected={selected} />
      <UndoSnackbar />
      {paletteOpen.value && <SearchPalette onClose={() => { paletteOpen.value = false; }} />}
      {shortcutsOpen.value && <ShortcutsOverlay onClose={() => { shortcutsOpen.value = false; }} />}
      {MOCK_AVAILABLE && mockScenario && !demo && <span class="mock-badge">Mock data{mockScenario !== 'default' ? `: ${mockScenario}` : ''}</span>}
    </div>
  );
  // The demo's band sits above the whole shell, on every page.
  return demo ? <div class="demo-root"><DemoBand />{shell}</div> : shell;
}

// ---- The stack --------------------------------------------------------------------------

function Stack() {
  const scroller = useRef<HTMLDivElement>(null);
  const programmatic = useRef<string | null>(null);
  const first = useRef(true);

  // Path → scroll position.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const target = pageIdFor(PAGES, path.value);
    if (!first.current && target === activePage.value && !programmatic.current) return;
    const section = el.querySelector<HTMLElement>(`#page-${target}`);
    if (!section) return;
    const smooth = !first.current && !reducedMotion();
    first.current = false;
    activePage.value = target;
    programmatic.current = target;
    // Where the page snaps to: below the room around the line.
    const goal = () => section.offsetTop - (parseFloat(getComputedStyle(section).scrollMarginTop) || 0);
    const top = goal();
    el.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' });
    let t: ReturnType<typeof setTimeout> | undefined;
    let raf = 0;
    const done = () => {
      clearTimeout(t);
      el.removeEventListener('scrollend', done);
      if (programmatic.current !== target) return;
      programmatic.current = null;
      // Something above it finished loading on the way there: go the rest.
      if (goal() !== top && Math.abs(el.scrollTop - top) < 2) el.scrollTo({ top: goal(), behavior: 'instant' });
    };
    if (smooth) {
      t = setTimeout(done, 900);
      el.addEventListener('scrollend', done);
    } else raf = requestAnimationFrame(done);
    // A newer navigation takes over: this one's timer and listener must not end the newer scroll early.
    return () => { clearTimeout(t); cancelAnimationFrame(raf); el.removeEventListener('scrollend', done); };
  }, [path.value]);

  // Scroll position → menu and URL (replace, so scrolling doesn't fill the history).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (programmatic.current) return;
        const mid = el.scrollTop + el.clientHeight / 2;
        let id = PAGES[0]!.id;
        for (const s of el.querySelectorAll<HTMLElement>('.page')) if (s.offsetTop <= mid) id = s.dataset.page!;
        if (id !== activePage.value) {
          activePage.value = id;
          const def = PAGES.find((x) => x.id === id)!;
          navigate(def.path, { replace: true });
        }
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { el.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, []);

  return (
    <div class="stack" ref={scroller}>
      {PAGES.map((def) => (
        <section class="page" id={`page-${def.id}`} data-page={def.id} key={def.id} aria-label={def.title}>
          <div class="content"><def.component />{demo && <GrowFooter />}</div>
        </section>
      ))}
    </div>
  );
}

// ---- Grow your own, at the end of every demo page (the phone's tab bar has no room for it) ----

function GrowFooter() {
  return (
    <div class="grow-footer">
      <a href={hrefFor(SETUP_PATH)} class="grow-footer-link" onClick={(e) => goPath(e, SETUP_PATH)}>
        <Icon name="seed-packet" size={32} />
        Grow your own Calendula
      </a>
    </div>
  );
}

// ---- Navigation -------------------------------------------------------------------------

function go(e: MouseEvent, def: PageDef) {
  goPath(e, def.path);
}

function goPath(e: MouseEvent, to: string) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // let the browser open new tabs
  e.preventDefault();
  navigate(to);
}

function DesktopNav({ selected }: { selected: string }) {
  const small = narrow.value;
  const fold = small ? 'Show the menu’s names (B)' : 'Show only the menu’s icons (B)';
  return (
    <nav class="menu" aria-label="Pages">
      <div class="brand">
        <Mark size={22} />
        <span class="brand-name">Calendula</span>
      </div>
      <button type="button" class="search-field" title={small ? 'Search (Ctrl K)' : undefined} aria-label="Search" onClick={() => { paletteOpen.value = true; }}>
        <Icon name="search" size={14} strokeWidth={2} />
        <span>Search</span>
        <Keys keys="Ctrl K" />
      </button>
      {demo && (
        <a href={hrefFor(COMPARE_PATH)} class={selected === 'compare' ? 'menu-item is-on' : 'menu-item'}
          aria-current={selected === 'compare' ? 'page' : undefined} title={small ? COMPARE_TITLE : undefined} onClick={(e) => goPath(e, COMPARE_PATH)}>
          <Icon name="before-after" size={17} strong={selected === 'compare'} />
          <span class="menu-label">{COMPARE_TITLE}</span>
        </a>
      )}
      {MENU.map((def) => {
        const on = def.id === selected;
        return (
          <a key={def.id} href={hrefFor(def.path)} class={cx('menu-item', on && 'is-on', def === CALENDAR && 'is-apart')} title={small ? `${def.title} (${def.key})` : undefined} aria-current={on ? 'page' : undefined} onClick={(e) => go(e, def)}>
            <Icon name={def.icon} size={17} strong={on} />
            <span class="menu-label">{def.title}</span>
            <span class="menu-key">{def.key}</span>
          </a>
        );
      })}
      <div class="menu-fill" />
      {demo && (
        <a href={hrefFor(SETUP_PATH)} class={selected === 'setup' ? 'menu-item menu-setup is-on' : 'menu-item menu-setup'}
          aria-current={selected === 'setup' ? 'page' : undefined} title={small ? 'Grow your own' : undefined} onClick={(e) => goPath(e, SETUP_PATH)}>
          <Icon name="seed-packet" size={28} strong={selected === 'setup'} />
          <span class="menu-label">Grow your own</span>
        </a>
      )}
      <div class="menu-foot">
        <button type="button" class="menu-fold" aria-expanded={!small} title={fold} aria-label={fold} onClick={() => setNarrow(!small)}><Icon name="panel-left" size={17} /></button>
        <span class="version">Calendula {__APP_VERSION__}</span>
      </div>
    </nav>
  );
}

function TabBar({ selected }: { selected: string }) {
  return (
    <nav class="tabbar" aria-label="Pages">
      {demo && (
        <a href={hrefFor(COMPARE_PATH)} class={selected === 'compare' ? 'tab is-on' : 'tab'}
          aria-current={selected === 'compare' ? 'page' : undefined} onClick={(e) => goPath(e, COMPARE_PATH)}>
          <span class="tab-icon"><Icon name="before-after" size={20} strong={selected === 'compare'} /></span>
          Before/after
        </a>
      )}
      {MENU.map((def) => {
        const on = def.id === selected;
        return (
          <a key={def.id} href={hrefFor(def.path)} class={on ? 'tab is-on' : 'tab'} aria-current={on ? 'page' : undefined} onClick={(e) => go(e, def)}>
            <span class="tab-icon"><Icon name={def.icon} size={20} strong={on} /></span>
            {def.title}
          </a>
        );
      })}
    </nav>
  );
}

// ---- Search (Ctrl+K) --------------------------------------------------------------------

export interface SearchItem { label: string; hint: string; path: string }

/** Extra Ctrl+K entries pages add (Sources adds one per source). Replace only your own entries, never the whole list. */
export const extraSearchItems = signal<SearchItem[]>([]);

/**
 * A modal dialog's focus: moves in on open (to `[data-autofocus]` or the dialog itself), Tab and
 * Shift+Tab stay inside, and focus goes back to where it was on close.
 */
function useDialogFocus(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const box = ref.current;
    if (box && !box.contains(document.activeElement)) (box.querySelector<HTMLElement>('[data-autofocus]') ?? box).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !box) return;
      const els = [...box.querySelectorAll<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.hasAttribute('disabled'));
      if (els.length === 0) { e.preventDefault(); return; }
      const first = els[0]!, last = els[els.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); before?.focus?.({ preventScroll: true }); };
  }, []);
}

function SearchPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  useDialogFocus(box);
  // Read here, so sources that load while the palette is open show up in it.
  const extras = extraSearchItems.value;
  const items = useMemo(() => {
    const all: Array<SearchItem & { words: string }> = [
      ...MENU.map((d) => ({ label: d.title, hint: `Page · ${d.key}`, path: d.path, words: [d.title, ...(d.keywords ?? [])].join(' ') })),
      ...SUBPAGES.filter((s) => s.title).map((s) => ({ label: s.title!, hint: PAGES.find((x) => x.id === s.parent)?.title ?? '', path: s.pattern, words: [s.title!, ...(s.keywords ?? [])].join(' ') })),
      ...extras.map((i) => ({ ...i, words: i.label })),
    ];
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((i) => i.words.toLowerCase().includes(needle) || i.hint.toLowerCase().includes(needle)) : all;
  }, [q, extras]);
  useEffect(() => setSel(0), [q]);
  const pick = (i: SearchItem | undefined) => { if (i) { onClose(); navigate(i.path); } };
  const optionId = (k: number) => `${listId}-${k}`;
  return (
    <div class="overlay" onClick={onClose}>
      <div class="palette" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Search" onClick={(e) => e.stopPropagation()}>
        <div class="palette-input">
          <Icon name="search" size={15} strokeWidth={2} />
          <input
            data-autofocus
            role="combobox"
            aria-label="Search pages and settings"
            aria-expanded={items.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={items[sel] ? optionId(sel) : undefined}
            placeholder="Search pages and settings"
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              if (e.key === 'Enter') pick(items[sel]);
              if (e.key === 'Escape') onClose();
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul class="palette-list" role="listbox" id={listId} aria-label="Results">
          {items.map((i, k) => (
            <li key={i.path} id={optionId(k)} role="option" aria-selected={k === sel} class={k === sel ? 'is-sel' : ''} onMouseMove={() => setSel(k)} onClick={() => pick(i)}>
              <span>{i.label}</span>
              <span class="meta">{i.hint}</span>
            </li>
          ))}
        </ul>
        {items.length === 0 && <p class="palette-empty meta" role="status">Nothing matches “{q}”.</p>}
      </div>
    </div>
  );
}

function ShortcutsOverlay({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  const rows: Array<[string, string]> = [
    ...MENU.map((d): [string, string] => [d.key, d.title]),
    ['Ctrl K', 'Search'],
    ['B', 'Menu: only icons, or names too'],
    ['Ctrl Z', 'Undo the last change (while offered)'],
    ['?', 'Show these shortcuts'],
    ['Esc', 'Close'],
  ];
  return (
    <div class="overlay" onClick={onClose}>
      <div class="shortcuts" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" onClick={(e) => e.stopPropagation()}>
        <div class="shortcuts-head">
          <h2 id="shortcuts-title">Keyboard shortcuts</h2>
          <IconButton icon="x" label="Close" shortcut="Esc" onClick={onClose} />
        </div>
        <dl>
          {rows.map(([k, label]) => (
            <div class="shortcut-row" key={k}>
              <dt>{label}</dt>
              <dd><Keys keys={k} /></dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
