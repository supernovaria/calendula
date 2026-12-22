import { render } from 'preact';
import { effect } from '@preact/signals';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/themes.generated.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import { App } from './app/App';
import { Landing } from './app/Landing';
import { PublicShell } from './app/PublicShell';
import { path } from './app/router';
import { MOCK_AVAILABLE, mockScenario, probeSession } from './api/client';
import { demo } from './lib/demo';
import { isPublicPath, readStartFacts, startView, view } from './lib/signin';
import { loadAppearance, startAppearance } from './theme/appearance';
import { startServiceWorker } from './app/service-worker';

view.value = startView(readStartFacts(demo, MOCK_AVAILABLE && !!mockScenario));
startAppearance();

// The signed-in app only: the stored appearance and the service worker (push, offline start).
let appStarted = false;
effect(() => {
  if (view.value.kind !== 'app' || appStarted) return;
  appStarted = true;
  void loadAppearance();
  if (!demo) startServiceWorker();
});

const v0 = view.peek();
// Not on a help page: it's read without signing in, and asks nothing of the API.
if (v0.kind === 'landing' && v0.probe && !isPublicPath(path.peek())) void probeSession();

// The landing page replaces the whole app, so no page asks the backend meanwhile.
function Root() {
  const v = view.value;
  if (v.kind === 'app') return <App />;
  return isPublicPath(path.value) ? <PublicShell /> : <Landing reason={v.reason} />;
}

render(<Root />, document.getElementById('app')!);
