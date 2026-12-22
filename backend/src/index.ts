import type { Env } from './env';
import { handleRequest } from './front-door';

export { Brain } from './brain/brain';

/**
 * The worker: a thin front door (see front-door.ts). It adds security headers, answers
 * robots.txt, hands /api, /auth and the web app manifest to the single brain, and
 * serves the UI's static files. It never talks to Google itself.
 */
function brain(env: Env) {
  return env.BRAIN.get(env.BRAIN.idFromName('owner')) as DurableObjectStub & { nudge(): Promise<void> };
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env, { brainFetch: (req) => brain(env).fetch(req) });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(brain(env).nudge());
  },
} satisfies ExportedHandler<Env>;
