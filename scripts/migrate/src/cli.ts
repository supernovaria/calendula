import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dryRun, run, verifyMode, type AppContext } from './app';
import { RefreshingTokens, signIn, type OAuthClient } from './auth';
import { loadConfig, loadEnvFile } from './config';
import { CalendarClient } from './google';
import { realClock } from './pacing';
import { StateFile } from './state';
import { parseKey, TokenStore, type Account } from './tokens';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = join(ROOT, '.state');

const USAGE = `Usage: npm run migrate -- <mode> [--only=key,key]

  keygen    print a fresh MIGRATE_TOKEN_KEY for .env
  auth      sign in to both accounts (or --account=old|new)
  dry-run   read everything, write nothing, report what would be copied
  run       copy (resumable: run again after any interruption)
  verify    compare counts and sample events field by field`;

async function main(): Promise<void> {
  const [mode, ...rest] = process.argv.slice(2);
  const flags = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=') as [string, string]));
  if (mode === 'keygen') {
    console.log(randomBytes(32).toString('base64'));
    return;
  }
  if (!mode || !['auth', 'dry-run', 'run', 'verify'].includes(mode)) {
    console.log(USAGE);
    process.exitCode = mode ? 1 : 0;
    return;
  }

  const env = loadEnvFile(join(ROOT, '.env'));
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`${k} is missing in scripts/migrate/.env (see .env.example)`);
    return v;
  };
  const client: OAuthClient = { clientId: need('GOOGLE_CLIENT_ID'), clientSecret: need('GOOGLE_CLIENT_SECRET') };
  const emails: Record<Account, string> = { old: need('OLD_ACCOUNT_EMAIL'), new: need('NEW_ACCOUNT_EMAIL') };
  if (emails.old.toLowerCase() === emails.new.toLowerCase()) throw new Error('OLD_ACCOUNT_EMAIL and NEW_ACCOUNT_EMAIL are the same');
  const store = new TokenStore(join(STATE_DIR, 'tokens.json'), parseKey(env.MIGRATE_TOKEN_KEY));

  if (mode === 'auth') {
    const which: Account[] = flags.account === 'old' || flags.account === 'new' ? [flags.account] : ['old', 'new'];
    for (const a of which) {
      await signIn(client, a, emails[a], store);
      console.log(`Signed in: ${a} account.`);
    }
    return;
  }

  const config = loadConfig(join(ROOT, 'migrate.config.json'));
  const makeClient = (a: Account) => {
    const stored = store.get(a);
    if (!stored) throw new Error(`Not signed in to the ${a} account yet: run auth first.`);
    if (stored.email.toLowerCase() !== emails[a].toLowerCase()) throw new Error(`Stored ${a} sign-in is for another account; run auth again.`);
    return new CalendarClient({
      fetch,
      tokens: new RefreshingTokens(client, stored),
      clock: realClock,
      readOnly: a === 'old',
      writeIntervalMs: Math.round(1000 / config.writesPerSecond),
      onRetry: (ms, err) => console.log(`  Google asked to slow down (${err instanceof Error ? err.message : 'error'}); waiting ${Math.round(ms / 1000)} s`),
    });
  };
  const old = makeClient('old');
  const neu = makeClient('new');
  // Guard against swapped sign-ins: each account's primary calendar id is its email.
  for (const [a, c] of [['old', old], ['new', neu]] as const) {
    const id = (await c.calendarListEntry('primary')).id;
    if (id.toLowerCase() !== emails[a].toLowerCase()) throw new Error(`The ${a} sign-in reaches a different account; run auth again.`);
  }

  const ctx: AppContext = {
    config,
    old,
    new: neu,
    oldEmail: emails.old,
    newEmail: emails.new,
    stateFile: new StateFile(join(STATE_DIR, 'state.json')),
    reportsDir: join(ROOT, 'reports'),
    now: () => Date.now(),
    random: Math.random,
    ...(flags.only ? { only: flags.only.split(',') } : {}),
    out: (l) => console.log(l),
  };
  if (mode === 'dry-run') await dryRun(ctx);
  else if (mode === 'run') await run(ctx);
  else await verifyMode(ctx);
}

main().catch((err: unknown) => {
  console.error(`\nStopped: ${err instanceof Error ? err.message : String(err)}`);
  console.error('Progress is saved; fix the cause and run the same command again.');
  process.exitCode = 1;
});
