/**
 * Signed-in devices (UI-SPEC 2.7): GET /sessions, sign out one (DELETE /sessions/:id),
 * sign out every other device (POST /sessions/revoke-all, held for 3 s), sign out here.
 * A signed-out row stays in place, marked, until the page is opened again (nothing jumps).
 */
import { useState } from 'preact/hooks';
import { api, signOut } from '../../api/client';
import { Button, Card, Chip, InlineError, Skeleton } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { deviceName, lastActiveText, signedInText } from './logic';
import { HoldButton } from './HoldButton';

export function DevicesCard() {
  const sessions = useResource(() => api.sessions());
  const [gone, setGone] = useState<Set<string>>(new Set());
  // Rows being signed out now (several can be at once); 'here' is this device.
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const mark = (id: string, on: boolean) => setBusy((b) => { const n = new Set(b); if (on) n.add(id); else n.delete(id); return n; });
  const [errors, setErrors] = useState<Record<string, unknown>>({});
  const [allResult, setAllResult] = useState<{ ok: boolean; text: string } | null>(null);
  const now = Date.now();

  const data = sessions.data;
  const list = data ? [...data.sessions].sort((a, b) => (a.id === data.current_id ? -1 : b.id === data.current_id ? 1 : b.last_seen_at - a.last_seen_at)) : [];
  const others = list.filter((s) => s.id !== data?.current_id && !gone.has(s.id));

  const revoke = async (id: string) => {
    if (busy.has(id)) return;
    mark(id, true);
    setErrors((e) => ({ ...e, [id]: null }));
    try {
      await api.revokeSession(id);
      setGone((g) => new Set(g).add(id));
    } catch (e) {
      setErrors((x) => ({ ...x, [id]: e }));
    } finally {
      mark(id, false);
    }
  };

  // Signing out here leaves the app; if it didn't happen, say so on this row.
  const signOutHere = async (id: string) => {
    if (busy.has(id)) return;
    mark(id, true);
    setErrors((e) => ({ ...e, [id]: null }));
    try {
      await signOut();
    } catch (e) {
      setErrors((x) => ({ ...x, [id]: e }));
      mark(id, false);
    }
  };

  const revokeAll = async () => {
    setAllResult(null);
    setErrors((x) => ({ ...x, all: null }));
    try {
      const { revoked } = await api.revokeAllSessions();
      setGone((g) => { const n = new Set(g); for (const s of others) n.add(s.id); return n; });
      setAllResult({ ok: true, text: revoked === 1 ? 'Signed out 1 other device.' : `Signed out ${revoked} other devices.` });
    } catch (e) {
      setAllResult({ ok: false, text: '' });
      setErrors((x) => ({ ...x, all: e }));
    }
  };

  const footer = data && (
    <div class="devices-foot">
      <HoldButton label="Sign out all other devices" holding="Keep holding" icon="x"
        tooltip="Hold for 3 seconds. Signs out every device except this one; they stop getting alerts."
        unavailable={others.length === 0 ? 'No other devices are signed in' : undefined}
        onDone={revokeAll} />
      <span class="meta devices-foot-msg" role="status">
        {allResult?.ok ? allResult.text : 'Signing a device out also stops its alerts.'}
      </span>
      {errors.all ? <InlineError error={errors.all} /> : null}
    </div>
  );

  return (
    <Card title="Signed-in devices" count={data ? list.length - gone.size : undefined} class="settings-card" footer={footer}>
      {sessions.loading ? (
        [0, 1].map((i) => <div class="set-row" key={i}><div class="set-text"><Skeleton w="md" /><Skeleton w="lg" /></div><Skeleton w="sm" h="row" /></div>)
      ) : sessions.error && !data ? (
        <InlineError error={sessions.error} onRetry={() => void sessions.reload()} />
      ) : (
        list.map((s) => {
          const here = s.id === data!.current_id;
          const out = gone.has(s.id);
          return (
            <div class={out ? 'set-row device-row is-out' : 'set-row device-row'} key={s.id}>
              <div class="set-text">
                <span class="set-label">{deviceName(s.device)}{here && <Chip>This device</Chip>}</span>
                <span class="meta">{out ? 'Signed out' : `${here ? 'Active now' : lastActiveText(s.last_seen_at, now)} · ${signedInText(s.created_at, now)}`}</span>
              </div>
              <div class="set-control">
                {here ? (
                  <Button size="sm" variant="ghost" pending={busy.has(s.id)} onClick={() => void signOutHere(s.id)} aria-label="Sign out this device">Sign out</Button>
                ) : out ? null : (
                  <Button size="sm" variant="ghost" pending={busy.has(s.id)} onClick={() => void revoke(s.id)} aria-label={`Sign out ${deviceName(s.device)}`}>Sign out</Button>
                )}
              </div>
              {errors[s.id] ? <div class="set-wide"><InlineError error={errors[s.id]} /></div> : null}
            </div>
          );
        })
      )}
    </Card>
  );
}
