import type { Feature, FeatureContext, WatchedCalendar } from '../brain/features';
import { cancelSource, confirmMaybe, readBack, relaySource, resetAnswer } from './relay';
import { invitationRoutes } from './routes';
import { createRegular, daily, scan } from './scan';
import { INVITATION_MIGRATIONS } from './schema';
import { getConfig, liveSources, setConfig, sourceRef } from './store';
import { JOBS, store, syncSource, type InvitationOptions } from './sync';
import { GOING_DEBOUNCE_MS, refreshTravelInfo, TRAVEL_INFO_GOING_KEY, TRAVEL_INFO_JOB } from './travel-info';

/**
 * The invitation sender (PLAN 2.3, build step 4). For every event in a source (a sender
 * calendar, an iCal link, the main account's Maybe calendar) that passes the source's
 * rules, the sender account keeps a copy that invites the main account, without emails.
 *
 * Flow: a watched calendar changes (or a timer fires) → sync_source reads the source and
 * decides per event → relay writes the copies (paced) → readback reads the answers from
 * the main account. Maybe events are converted by maybe_confirm once their invitation is
 * confirmed in the main calendar.
 */
const sourceIdOf = (p: unknown) => String((p as { source_id?: unknown }).source_id ?? '');

export function invitationsFeature(opts: InvitationOptions = {}): Feature {
  return {
    name: 'invitations',
    migrations: INVITATION_MIGRATIONS,
    softDeleteTables: ['inv_sources', 'inv_templates'],

    async watches(ctx: FeatureContext): Promise<WatchedCalendar[]> {
      // Keeps the feature's own timers going (called on every reconcile).
      if (!ctx.jobs.hasQueued('inv:scan') && (ctx.connections.isUsable('sender') || ctx.connections.isUsable('main'))) {
        ctx.jobs.enqueue(JOBS.scan, {}, { key: 'inv:scan' });
      }
      if (!ctx.jobs.hasQueued('inv:daily')) ctx.jobs.enqueue(JOBS.daily, {}, { key: 'inv:daily', dueAt: ctx.now() + 3600_000 });

      const s = store(ctx);
      const cfg = await getConfig(s);
      const out: WatchedCalendar[] = [{ role: 'main', calendarId: cfg.landing_calendar }];
      for (const src of liveSources(s)) {
        if (!src.enabled || src.kind === 'ical') continue;
        out.push({ role: src.kind === 'maybe' ? 'main' : 'sender', calendarId: await sourceRef(s, src) });
      }
      // Your going events, for the clashes in the travel line (the same checks travel uses).
      for (const calendarId of (await opts.travelInfo?.calendars(ctx)) ?? []) out.push({ role: 'main', calendarId });
      return out;
    },

    async onCalendarChanged(ctx, cal) {
      const s = store(ctx);
      const cfg = await getConfig(s);
      if (cal.role === 'main' && cal.calendarId === cfg.landing_calendar) {
        ctx.jobs.enqueue(JOBS.readback, {}, { key: 'inv:readback' });
      }
      if (cal.role === 'main' && opts.travelInfo && (await opts.travelInfo.calendars(ctx)).includes(cal.calendarId)) {
        // Going events may have changed: lines computed before now are checked again (one read for many).
        const now = ctx.now();
        ctx.jobs.enqueue(TRAVEL_INFO_JOB, { since: now }, { key: TRAVEL_INFO_GOING_KEY, dueAt: now + GOING_DEBOUNCE_MS });
      }
      for (const src of liveSources(s)) {
        if (src.kind === 'ical') continue;
        const role = src.kind === 'maybe' ? 'main' : 'sender';
        if (role === cal.role && (await sourceRef(s, src)) === cal.calendarId) {
          ctx.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
        }
      }
    },

    onCheckNow(ctx) {
      // Every source is read again (iCal links otherwise only on their timer); each sync queues the relay.
      for (const src of liveSources(store(ctx))) {
        if (src.enabled) ctx.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
      }
      if (ctx.connections.isUsable('main')) ctx.jobs.enqueue(JOBS.readback, {}, { key: 'inv:readback' });
    },

    jobs: {
      [JOBS.scan]: (ctx) => scan(ctx),
      [JOBS.daily]: (ctx) => daily(ctx),
      [JOBS.sync]: (ctx, p) => syncSource(ctx, sourceIdOf(p), opts),
      [JOBS.relay]: (ctx, p) => relaySource(ctx, sourceIdOf(p), opts),
      [TRAVEL_INFO_JOB]: (ctx, p) => {
        const since = (p as { since?: unknown }).since;
        return refreshTravelInfo(ctx, opts.travelInfo, typeof since === 'number' ? since : null);
      },
      [JOBS.readback]: (ctx) => readBack(ctx),
      [JOBS.maybeConfirm]: (ctx, p) => confirmMaybe(ctx, sourceIdOf(p)),
      [JOBS.cancelSource]: (ctx, p) => cancelSource(ctx, sourceIdOf(p)),
      [JOBS.answer]: (ctx, p) => resetAnswer(ctx, String((p as { event_id?: unknown }).event_id ?? '')),
      [JOBS.regular]: (ctx, p) => createRegular(ctx, String((p as { id?: unknown }).id ?? '')),
    },

    async onAccountSwitched(ctx, role) {
      const s = store(ctx);
      if (role === 'sender') {
        // A new sender account: its calendars are new to us. Read the list as a first
        // read again (owned calendars aren't auto-added), and find its Optional calendar.
        await setConfig(s, { scanned_once: false, optional_calendar: null });
        ctx.sql.run('DELETE FROM inv_sender_calendars');
      } else {
        await setConfig(s, { maybe_calendar: null }); // found or made again in the new account
      }
      ctx.jobs.enqueue(JOBS.scan, {}, { key: 'inv:scan' });
    },

    routes: invitationRoutes,
  };
}
