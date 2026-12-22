/** The band above every page of the demo (lib/demo.ts): what it is, and the two ways out. */
import { startSignIn } from '../api/client';
import { Button } from '../components/ui';
import { SETUP_PATH } from '../pages/setup/Setup';
import { hrefFor, navigate } from './router';

export function DemoBand() {
  return (
    <div class="demo-band" role="note" aria-label="Demo">
      <p class="demo-band-text">
        <strong>Demo</strong> · sample data, changes aren’t saved
        {/* The menu has it on a computer; the phone's tab bar has room for the four pages only. */}
        <span class="phone-only"> · <a class="demo-band-link" href={hrefFor(SETUP_PATH)}
          onClick={(e) => { if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); navigate(SETUP_PATH); }}>Grow your own</a></span>
      </p>
      <div class="demo-band-actions">
        <a class="btn btn-ghost btn-sm" href="/">Leave demo</a>
        <Button size="sm" variant="outline" onClick={startSignIn}>Sign in</Button>
      </div>
    </div>
  );
}
