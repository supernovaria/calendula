/**
 * Google accounts (UI-SPEC 2.7, 8): main and sender, connect / reconnect, and what came
 * back from Google (`/settings?auth_error=…` or `?linked=<role>`).
 */
import { demo } from '../../lib/demo';
import { useEffect, useState } from 'preact/hooks';
import { api } from '../../api/client';
import type * as T from '../../api/types';
import { Button, Card, Chip, InlineError, PendingNote, Skeleton } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { LINKING_KEY, startLinking } from '../../lib/linking';
import { authErrorText, connectionText, pendingText, reasonText, replaceAccountNote } from '../../wording';
import { authErrorRole } from './logic';

const ROLE_TEXT: Record<T.ConnectionRole, { title: string; detail: string }> = {
  main: { title: 'Main account', detail: 'Your own calendar: invitations arrive here and travel blocks go here.' },
  sender: { title: 'Sender account', detail: 'Holds the event calendars and sends you the invitations.' },
};

interface Returned { kind: 'error'; reason: string; role: T.ConnectionRole | null }
interface Linked { kind: 'linked'; role: T.ConnectionRole }

/** Reads and clears `auth_error` / `linked` from the URL (and the role remembered for it), once. */
function readReturn(): { reason: string | null; linked: T.ConnectionRole | null; remembered: string | null } {
  // Linking errors come back on /settings; elsewhere an `auth_error` is the sign-in's (lib/signin.ts).
  if (typeof location === 'undefined' || !location.pathname.startsWith('/settings')) return { reason: null, linked: null, remembered: null };
  const q = new URLSearchParams(location.search);
  const reason = q.get('auth_error');
  const l = q.get('linked');
  let remembered: string | null = null;
  if (reason || l) {
    try { remembered = sessionStorage.getItem(LINKING_KEY); sessionStorage.removeItem(LINKING_KEY); } catch { /* ignore */ }
    q.delete('auth_error');
    q.delete('linked');
    const rest = q.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
  return { reason, linked: l === 'main' || l === 'sender' ? l : null, remembered };
}

const returned = readReturn();

export function AccountsCard() {
  const conns = useResource(() => api.connections());
  const [back, setBack] = useState<Returned | Linked | null>(null);

  useEffect(() => {
    if (!conns.data || back) return;
    if (returned.reason) setBack({ kind: 'error', reason: returned.reason, role: authErrorRole(returned.remembered, conns.data.connections) });
    else if (returned.linked) setBack({ kind: 'linked', role: returned.linked });
    returned.reason = null;
    returned.linked = null;
  }, [conns.data]);

  const list = conns.data?.connections ?? [];
  const unplaced = back?.kind === 'error' && !back.role ? back : null;

  return (
    <Card title="Google accounts" class="settings-card">
      {conns.loading ? (
        (['main', 'sender'] as const).map((r) => (
          <div class="set-row" key={r}>
            <div class="set-text"><span class="set-label">{ROLE_TEXT[r].title}</span><Skeleton w="lg" /></div>
            <Skeleton w="sm" h="row" />
          </div>
        ))
      ) : conns.error && !conns.data ? (
        <InlineError error={conns.error} onRetry={() => void conns.reload()} />
      ) : (
        <>
          {unplaced && (
            <div class="set-row set-row-note">
              <InlineError>{authErrorText(unplaced.reason, null)}</InlineError>
            </div>
          )}
          {(['main', 'sender'] as const).map((role) => {
            const c = list.find((x) => x.role === role) ?? { role, connected: false, email: null, status: 'not_connected', last_error_code: null, connected_at: null, pending: null } satisfies T.Connection;
            return (
              <AccountRow key={role} c={c}
                back={back && back.role === role ? back : null}
                onClear={() => setBack(null)}
                onChanged={() => void conns.reload()} />
            );
          })}
          {conns.data?.invitations_land && (
            <div class="set-row">
              <div class="set-text">
                <span class="set-label">Invitations land in</span>
                <span class="meta">{conns.data.invitations_land === 'primary' ? 'The main account’s own calendar' : conns.data.invitations_land}</span>
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function AccountRow({ c, back, onClear, onChanged }: { c: T.Connection; back: Returned | Linked | null; onClear: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState<'link' | 'replace' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const role = c.role;

  const link = async (replace: boolean) => {
    if (busy) return; // one trip to Google at a time
    setBusy(replace ? 'replace' : 'link');
    setError(null);
    try {
      await startLinking(role, replace);
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const tone = c.status === 'ok' ? 'accent' : c.status === 'needs_reconnect' ? 'warn' : 'neutral';
  const failed = back?.kind === 'error' ? back : null;

  return (
    <div class="set-row account-row">
      <div class="set-text">
        <span class="set-label">{ROLE_TEXT[role].title}</span>
        <span class="account-email">{c.email ?? <span class="meta">No account linked yet</span>}</span>
        <span class="meta">
          {c.status === 'needs_reconnect' && c.last_error_code ? `${reasonText(c.last_error_code)}. ` : ''}
          {ROLE_TEXT[role].detail}
        </span>
      </div>
      <div class="set-control account-control">
        {c.pending ? <PendingNote>{pendingText(c.pending)}</PendingNote>
          : back?.kind === 'linked' ? <Chip icon="check">Linked just now</Chip>
          : <Chip tone={tone} icon={c.status === 'ok' ? 'check' : c.status === 'needs_reconnect' ? 'alert' : undefined}>{connectionText(c)}</Chip>}
        {/* The demo can't reach Google: no button that would only say so. */}
        {!demo && (
          <Button size="sm" variant={c.connected && c.status === 'ok' ? 'outline' : 'tinted'} pending={busy === 'link'} onClick={() => void link(false)}
            aria-label={`${c.connected ? 'Reconnect' : 'Connect'} the ${ROLE_TEXT[role].title.toLowerCase()}`}>
            {c.connected ? 'Reconnect' : 'Connect'}
          </Button>
        )}
      </div>
      {failed && (
        <div class="account-return" role="alert">
          <p class="account-return-text">{authErrorText(failed.reason, role)}</p>
          {failed.reason === 'different_account' && <p class="meta">{replaceAccountNote(role)}</p>}
          <div class="account-return-actions">
            {failed.reason === 'different_account' && (
              <Button size="sm" variant="tinted" pending={busy === 'replace'} onClick={() => void link(true)}>Use this account instead</Button>
            )}
            <Button size="sm" variant="ghost" pending={busy === 'link'} onClick={() => void link(false)}
              aria-label={`Try the ${ROLE_TEXT[role].title.toLowerCase()} again`}>Try again</Button>
            <button type="button" class="card-link account-return-close" onClick={onClear} aria-label={`Close the ${ROLE_TEXT[role].title.toLowerCase()} message`}>Close</button>
          </div>
        </div>
      )}
      {error ? <div class="account-return"><InlineError error={error} /></div> : null}
    </div>
  );
}
