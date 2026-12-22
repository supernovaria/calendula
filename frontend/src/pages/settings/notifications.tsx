/**
 * Notifications (UI-SPEC 2.7, 5): push on this device, then what to send (for every
 * device): kinds, the leave-time threshold, quiet hours, and a test with the push
 * service's answer in place.
 */
import { demo } from '../../lib/demo';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError } from '../../api/client';
import type * as T from '../../api/types';
import { Icon } from '../../components/icons';
import { AppLink } from '../../components/Page';
import { Button, Card, InlineError, Skeleton, Slider, Switch } from '../../components/ui';
import { useResource } from '../../lib/resource';
import { useSaves } from '../../lib/saves';
import { errorText, NOTIFICATION_KIND, NOTIFICATION_KIND_UNSENT, pushTestText } from '../../wording';
import { DEFAULT_QUIET, deniedHelp, quietHoursError, quietHoursText, type PushSupport } from './logic';
import { PermissionRefused, pushDevice, type Sub } from './push';

const KIND_ORDER: T.NotificationKind[] = ['leave_time_changed', 'going_changed', 'health', 'needs_you'];
const MAX_DEVICES = 10;

export function NotificationsCard() {
  const settings = useResource(() => api.notifications());
  return (
    <Card title="Notifications" class="settings-card">
      {/* The demo can't reach a push service: it says so instead of offering switches that do nothing. */}
      {demo ? (
        <div class="set-row">
          <div class="set-text">
            <span class="set-label">Alerts on your devices</span>
            <span class="meta">In your own Calendula, alerts reach your phone and computer. The demo can’t send any.</span>
          </div>
        </div>
      ) : <ThisDevice />}
      {settings.loading ? (
        [0, 1, 2, 3].map((i) => <div class="set-row" key={i}><div class="set-text"><Skeleton w="md" /><Skeleton w="lg" /></div><Skeleton w="xs" h="row" /></div>)
      ) : settings.error && !settings.data ? (
        <InlineError error={settings.error} onRetry={() => void settings.reload()} />
      ) : settings.data ? (
        <WhatToSend data={settings.data} onSaved={(v) => settings.set(v)} />
      ) : null}
    </Card>
  );
}

// ---- This device ---------------------------------------------------------------------------

type TestState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'result'; ok: boolean; text: string };

function ThisDevice() {
  const dev = pushDevice();
  const [support, setSupport] = useState<PushSupport>(() => dev.support());
  const [sub, setSub] = useState<Sub | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<TestState>({ kind: 'idle' });
  // The endpoint on screen now: a test answer about an older one mustn't drop the new one.
  const endpoint = useRef<string | null>(null);
  endpoint.current = sub?.endpoint ?? null;

  // Allowing notifications in the system settings happens outside the app: look again on coming back.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') setSupport(dev.support()); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Read the subscription; if this device has one (made with the server's current key), make sure the
  // backend has it too (it drops the oldest past 10 devices, and expired ones): the switch shows what's true.
  useEffect(() => {
    if (support.state !== 'ready') { setSub(null); return; }
    let live = true;
    void (async () => {
      try {
        const s = await dev.valid();
        if (s) await api.subscribePush(s);
        if (live) setSub(s);
      } catch (e) {
        if (live) { setSub(null); setError(errorText(e)); }
      }
    })();
    return () => { live = false; };
  }, [support.state]);

  const toggle = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setTest({ kind: 'idle' });
    try {
      if (on) setSub(await dev.subscribe());
      else { await dev.unsubscribe(); setSub(null); }
    } catch (e) {
      // Show what this device has now, whatever step failed.
      setSub(await dev.current().catch(() => null));
      if (e instanceof PermissionRefused) {
        if (e.permission === 'denied') setSupport(dev.support());
        else setError('Allow notifications when the browser asks, then try again.');
      } else if (e instanceof ApiError) setError(errorText(e));
      else setError('This browser couldn’t set up alerts. Try again, or try another browser.');
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    if (!sub || busy || test.kind === 'busy') return;
    const sent = sub.endpoint;
    const drop = async () => {
      if (endpoint.current !== sent) return;
      await dev.forget().catch(() => undefined);
      if (endpoint.current === sent) setSub(null);
    };
    setTest({ kind: 'busy' });
    try {
      const r = await api.testPush(sent);
      if (r.status === 'gone') await drop();
      setTest({ kind: 'result', ...pushTestText(r) });
    } catch (e) {
      const missing = e instanceof ApiError && e.status === 404;
      if (missing) await drop();
      setTest({ kind: 'result', ok: false, text: missing ? 'The server doesn’t have this device any more. Turn alerts on again.' : errorText(e) });
    }
  };

  const ready = support.state === 'ready';
  const on = !!sub;
  const help = helpFor(support, dev.env().standalone);

  return (
    <>
      <div class="set-row">
        <div class="set-text">
          <span class="set-label">Alerts on this device</span>
          <span class="meta">Up to {MAX_DEVICES} devices get alerts; turning them on for another one drops the oldest.</span>
        </div>
        <div class="set-control">
          {ready && sub === undefined ? <Skeleton w="xs" h="row" /> : (
            <Switch label="Alerts on this device" hideLabel checked={on} pending={busy}
              unavailable={ready ? undefined : help?.short}
              onChange={(v) => void toggle(v)} />
          )}
        </div>
        {help && <p class="set-note"><Icon name="alert" size={14} />{help.long}</p>}
        {error && <div class="set-wide"><InlineError>{error}</InlineError></div>}
      </div>
      <div class="set-row test-row">
        <div class="set-text">
          <span class="set-label">Test</span>
          <span class={test.kind === 'result' ? (test.ok ? 'test-result is-ok' : 'test-result is-bad') : 'meta'} role="status">
            {test.kind === 'result' ? (
              <><Icon name={test.ok ? 'check' : 'alert'} size={13} strokeWidth={2.4} />{test.text}</>
            ) : 'Sends one alert to this device right away and shows what the push service answered.'}
          </span>
        </div>
        <div class="set-control">
          <Button size="sm" icon="send" pending={test.kind === 'busy'} onClick={() => void sendTest()}
            unavailable={on ? undefined : ready ? 'Turn on alerts on this device first' : help?.short}>
            Send test notification
          </Button>
        </div>
      </div>
    </>
  );
}

function helpFor(s: PushSupport, standalone: boolean): { short: string; long: string } | null {
  switch (s.state) {
    case 'ready': return null;
    case 'denied': return { short: 'Notifications are blocked for this site', long: deniedHelp(s.platform, standalone) };
    case 'ios-install': return {
      short: 'On iPhone, alerts need Calendula on the Home Screen',
      long: 'On iPhone and iPad, alerts only work once Calendula is on the Home Screen (iOS 16.4 or later): tap Share › Add to Home Screen, then open it from there.',
    };
    case 'ios-old': return { short: 'Needs iOS 16.4 or later', long: 'Alerts need iOS 16.4 or later. Update the iPhone, then open Calendula from the Home Screen again.' };
    case 'unsupported': return { short: 'This browser can’t receive alerts', long: 'This browser can’t receive web push alerts. Chrome, Edge, Firefox and Safari can.' };
  }
}

// ---- What to send (every device) -------------------------------------------------------------

type Patch = Parameters<typeof api.patchNotifications>[0];

function WhatToSend({ data, onSaved }: { data: T.NotificationSettings; onSaved: (v: T.NotificationSettings) => void }) {
  const saves = useSaves<T.NotificationSettings>(onSaved);
  const latest = useRef(data);
  latest.current = data;
  const [quietDraft, setQuietDraft] = useState(data.quiet_hours ?? DEFAULT_QUIET);
  useEffect(() => { if (data.quiet_hours) setQuietDraft(data.quiet_hours); }, [data.quiet_hours?.from, data.quiet_hours?.to]);

  const save = (key: string, patch: Patch) => saves.save(key, () => api.patchNotifications(patch));

  const kinds = KIND_ORDER.filter((k) => data.kinds_available.includes(k));
  const quietErr = quietHoursError(quietDraft);
  const setQuiet = async (q: { from: string; to: string }) => {
    setQuietDraft(q);
    if (quietHoursError(q) || !data.quiet_hours) return;
    // Not saved: back to the stored times, so the fields never show hours that aren't in effect.
    if (!(await save('quiet', { quiet_hours: q }))) setQuietDraft(latest.current.quiet_hours ?? DEFAULT_QUIET);
  };
  const kindError = (k: string) => saves.error(k) ?? (k === 'leave_time_changed' ? saves.error('threshold') : null);

  return (
    <>
      <div class="set-subhead">Sent to every device with alerts on</div>
      {/* A kind nothing sends yet stays out of the demo, which shows only what works. */}
      {kinds.filter((k) => !(demo && NOTIFICATION_KIND_UNSENT.includes(k))).map((k) => {
        const unsent = NOTIFICATION_KIND_UNSENT.includes(k);
        return (
          <div class="set-row" key={k}>
            <div class={unsent ? 'set-text is-dim' : 'set-text'}>
              <span class="set-label">{NOTIFICATION_KIND[k].label}</span>
              <span class="meta">{NOTIFICATION_KIND[k].detail}{unsent ? ' Nothing sends these yet.' : ''}</span>
            </div>
            <div class="set-control">
              <Switch label={NOTIFICATION_KIND[k].label} hideLabel checked={!unsent && data.kinds[k]} pending={saves.pending(k)}
                unavailable={unsent ? 'Nothing sends these yet' : undefined}
                onChange={(v) => void save(k, { kinds: { [k]: v } })} />
            </div>
            {k === 'leave_time_changed' && (
              <div class="set-wide set-nested">
                <ThresholdSlider data={data} pending={saves.pending('threshold')} onChange={(v) => void save('threshold', { leave_threshold_minutes: v })} />
              </div>
            )}
            {kindError(k) ? <div class="set-wide"><InlineError error={kindError(k)} /></div> : null}
          </div>
        );
      })}
      <div class="set-row">
        <div class="set-text">
          <span class="set-label">Quiet hours</span>
          <span class="meta">
            {quietHoursText(data.quiet_hours, data.timezone)}
            {data.quiet_hours && <> Then they arrive together. The time zone is set in <AppLink to="/travel">Travel › Advanced</AppLink>.</>}
          </span>
        </div>
        <div class="set-control">
          <Switch label="Quiet hours" hideLabel checked={!!data.quiet_hours} pending={saves.pending('quiet')}
            onChange={(v) => void save('quiet', { quiet_hours: v ? (quietErr ? DEFAULT_QUIET : quietDraft) : null })} />
        </div>
        <div class={data.quiet_hours ? 'set-wide set-nested quiet-times' : 'set-wide set-nested quiet-times is-off'}>
          <TimeField label="From" value={quietDraft.from} disabled={!data.quiet_hours} onChange={(from) => void setQuiet({ ...quietDraft, from })} />
          <TimeField label="Until" value={quietDraft.to} disabled={!data.quiet_hours} onChange={(to) => void setQuiet({ ...quietDraft, to })} />
          <span class="field-msg is-error quiet-msg" aria-live="polite">{data.quiet_hours && quietErr ? quietErr : ''}</span>
        </div>
        {saves.error('quiet') ? <div class="set-wide"><InlineError error={saves.error('quiet')} /></div> : null}
      </div>
    </>
  );
}

function ThresholdSlider({ data, pending, onChange }: { data: T.NotificationSettings; pending: boolean; onChange: (v: number) => void }) {
  const off = !data.kinds.leave_time_changed;
  return (
    <div class={off ? 'threshold is-off' : 'threshold'} title={off ? 'Turn on “Leave time changed” to use this' : undefined}>
      <Slider label="Only when it moves by more than" value={data.leave_threshold_minutes} min={1} max={120} unit="min" pending={pending} disabled={off} onChange={onChange} />
    </div>
  );
}

function TimeField({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <label class="time-field">
      <span class="field-label">{label}</span>
      <input class="text-input num" type="time" value={value} disabled={disabled} step={300}
        onChange={(e) => onChange((e.target as HTMLInputElement).value)} />
    </label>
  );
}
