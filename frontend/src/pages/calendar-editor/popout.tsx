/**
 * The small calendar and today as a window of its own. Where the browser can (Chrome, Edge, Firefox 151 and later) it
 * stays on top of other windows; elsewhere it's an ordinary small one. The page draws it, so it closes with the page.
 */
import { render } from 'preact';
import { navigate, path } from '../../app/router';
import { Overview } from './Overview';
import * as store from './store';
import { S } from './store';

const SIZE = { width: 330, height: 620 };
interface Pip { requestWindow(o: typeof SIZE): Promise<Window> }
let open: Window | null = null;

export async function popOut(): Promise<void> {
  if (open && !open.closed) { open.focus(); return; }
  const pip = (window as unknown as { documentPictureInPicture?: Pip }).documentPictureInPicture;
  const w = (await pip?.requestWindow(SIZE).catch(() => null)) ?? window.open('', '', `popup,width=${SIZE.width},height=${SIZE.height}`);
  if (!w) { S.problem = 'Your browser blocked the small window. Allow pop-ups for this page.'; store.bump(); return; }
  open = w;
  const d = w.document;
  d.title = 'Calendula';
  for (const n of document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')) {
    const c = d.importNode(n, true);
    if (n instanceof HTMLLinkElement) (c as HTMLLinkElement).href = n.href; // the full address
    d.head.append(c);
  }
  // The theme sits on <html>, and may change while it's open.
  const theme = () => { for (const a of document.documentElement.attributes) d.documentElement.setAttribute(a.name, a.value); };
  theme();
  const watch = new MutationObserver(theme);
  watch.observe(document.documentElement, { attributes: true });
  d.body.className = 'cw-pop';
  // What shows in the big window brings it to the front.
  d.body.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('.cw-mini-row button, .cw-today button, .cw-buttons .btn')) return;
    if (!path.value.startsWith('/calendar')) navigate('/calendar');
    window.focus();
  });
  render(<Overview popped />, d.body);
  // The page itself stops reading while its tab is hidden.
  const again = setInterval(() => { if (w.closed) close(); else { store.refreshIfIdle(); store.bump(); } }, 60_000);
  const withPage = () => w.close();
  const close = () => {
    clearInterval(again); watch.disconnect(); removeEventListener('pagehide', withPage);
    render(null, d.body);
    if (open === w) open = null;
  };
  w.addEventListener('pagehide', close);
  addEventListener('pagehide', withPage);
}
