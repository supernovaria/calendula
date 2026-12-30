/**
 * Pages read without signing in (help, set up your own) (lib/signin.ts PUBLIC_PATHS): the page in a small shell,
 * whose head (‹ mark Calendula) leads back to the landing page. No request reaches the API.
 */
import { Icon } from '../components/icons';
import { Mark } from '../components/Mark';
import { Guide, SETUP_PATH } from '../pages/setup/Guide';
import { Help } from '../pages/travel/Help';
import { navigate, path } from './router';

export function PublicShell() {
  return (
    <div class="public">
      <header class="public-head">
        <a class="public-home" href="/"
          onClick={(e) => { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); navigate('/'); }}>
          <Icon name="chevron-left" size={14} strokeWidth={2} />
          <Mark size={22} />
          <span class="brand-name">Calendula</span>
        </a>
      </header>
      <main class="public-main" key={path.value}>
        <div class="content">{path.value === SETUP_PATH ? <Guide /> : <Help standalone />}</div>
      </main>
    </div>
  );
}
