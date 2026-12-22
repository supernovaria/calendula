import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, verifyMode } from '../src/app';
import { MARK } from '../src/hash';
import { makeCtx, NEW, seed, TITLES } from './harness';

const newCal = (g: ReturnType<typeof seed>, name: string) => [...g.accounts.get('new')!.calendars.values()].find((c) => c.entry.summary === name)!;
const live = (g: ReturnType<typeof seed>, id: string) => g.events('new', id).filter((e) => e.status !== 'cancelled');

test('run copies fields, strips the old account from guests, and never writes to the old account', async () => {
  const g = seed();
  const ctx = makeCtx(g);
  const { result } = await run(ctx);
  assert.deepEqual(result.failures, []);
  assert.ok(g.writes.length > 0);
  assert.ok(g.writes.every((w) => w.token === 'new'), 'old account was written to');

  const primary = g.events('new', NEW);
  const dentist = primary.find((e) => e.summary === 'Dentist')!;
  assert.equal(dentist.colorId, '5');
  assert.equal(dentist.transparency, 'transparent');
  assert.equal(dentist.visibility, 'private');
  assert.equal(dentist.location, 'Praxis');
  assert.equal(dentist.start!.timeZone, 'Europe/Berlin');
  assert.deepEqual(dentist.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] });
  assert.ok(dentist.extendedProperties!.private![MARK]);
  assert.deepEqual(primary.find((e) => e.summary === 'New Year allday')!.start, { date: '2026-12-31' });
  // No copy carries guests, whoever organized it; only the count goes into the description.
  assert.ok(g.events('new', NEW).every((e) => e.attendees === undefined));
  const planning = primary.find((e) => e.summary === 'Planning')!;
  assert.equal(planning.description, 'Guests on the original: 1');
  const party = primary.find((e) => e.summary === 'Friend party')!;
  // Created, not imported: Google assigns its own id and organizer, nothing from the original is carried over.
  assert.notEqual(party.iCalUID, 'party@other');
  assert.notEqual(party.organizer?.email, 'friend@example.org');
  assert.equal(party.description, 'Guests on the original: 1\n\nOrganized by: friend@example.org');
  assert.equal(dentist.description, undefined);
  assert.ok(!JSON.stringify(primary).includes('colleague@example.org'));
  assert.deepEqual(result.imported.map((i) => i.summary), ['Friend party']);

  // The script made the three named calendars.
  for (const name of ['SPECIAL EVENTS', 'Events', 'Travel (🤖)']) assert.ok(newCal(g, name), name);
  assert.deepEqual(live(g, newCal(g, 'Travel (🤖)').entry.id).map((e) => e.summary), ['Past train']);
  for (const line of ctx.lines) for (const title of TITLES) assert.ok(!line.includes(title), line);
});

test('series: master copied with its rule, then the changed and cancelled weeks applied', async () => {
  const g = seed();
  await run(makeCtx(g));
  const cal = newCal(g, 'Events').entry.id;
  const evs = g.events('new', cal);
  const master = evs.find((e) => e.recurrence)!;
  assert.deepEqual(master.recurrence, ['RRULE:FREQ=WEEKLY']);
  assert.equal(evs.filter((e) => e.recurrence).length, 1, 'ended and excluded series were not copied');
  const moved = evs.find((e) => e.recurringEventId === master.id && e.status !== 'cancelled')!;
  assert.equal(moved.summary, 'Piano Lessons (moved)');
  assert.equal(moved.start!.dateTime, '2026-10-13T18:00:00+02:00');
  const cancelled = evs.find((e) => e.recurringEventId === master.id && e.status === 'cancelled')!;
  assert.equal(cancelled.originalStartTime!.dateTime, '2026-10-19T16:00:00.000Z');
});

test('re-running writes nothing new', async () => {
  const g = seed();
  const ctx = makeCtx(g);
  await run(ctx);
  const before = g.writes.length;
  const second = await run(makeCtx(g, ctx.dir));
  assert.equal(g.writes.length, before);
  const w = second.result.written;
  assert.equal(Object.values(w).reduce((n, c) => n + c.insert + c.import + c.patch + c.cancel, 0), 0);
});

test('resume after a crash, including one between a write and saving progress', async () => {
  const g = seed();
  const ctx = makeCtx(g);
  g.crashAfterWrites = 3; // the 4th write lands in Google, then the process "dies" before recording it
  await assert.rejects(run(ctx), /simulated crash/);
  g.crashAfterWrites = -1;
  const resumed = await run(makeCtx(g, ctx.dir));
  assert.deepEqual(resumed.result.failures, []);
  const recovered = Object.values(resumed.result.written).reduce((n, c) => n + c.recovered, 0);
  assert.equal(recovered, 1, 'the unrecorded write was found by its marker instead of written twice');

  // Same end state as a clean run: no duplicates.
  const clean = seed();
  await run(makeCtx(clean));
  const count = (x: typeof g) => [...x.accounts.get('new')!.calendars.values()].map((c) => [c.entry.summary, [...c.events.values()].filter((e) => e.status !== 'cancelled').length]).sort();
  assert.deepEqual(count(g), count(clean));
});

test('rate limits are retried; a plain refusal is reported and the run goes on', async () => {
  const g = seed();
  const ctx = makeCtx(g);
  g.failNext({ status: 429 }, { status: 403, reason: 'rateLimitExceeded' }, { status: 503 });
  const ok = await run(ctx);
  assert.deepEqual(ok.result.failures, []);
  assert.ok(ctx.new.calls.retries + ctx.old.calls.retries >= 3);

  const g2 = seed();
  const ctx2 = makeCtx(g2);
  await run(ctx2); // calendars exist now; next run only has the one event left
  const state = ctx2.stateFile.load();
  const firstKey = Object.keys(state.done).find((k) => k.startsWith('travel/'))!;
  delete state.done[firstKey];
  ctx2.stateFile.save(state);
  g2.events('new', newCal(g2, 'Travel (🤖)').entry.id).forEach((e) => g2.accounts.get('new')!.calendars.get(newCal(g2, 'Travel (🤖)').entry.id)!.events.delete(e.id!));
  const ctx3 = makeCtx(g2, ctx2.dir);
  // Reads succeed; the one write is refused outright.
  const realFetch = g2.fetch;
  g2.fetch = async (input, init) => ((init?.method ?? 'GET') === 'POST' ? new Response(JSON.stringify({ error: { errors: [{ reason: 'forbidden' }] } }), { status: 403 }) : realFetch(input, init));
  ctx3.new = new (ctx2.new.constructor as typeof import('../src/google').CalendarClient)({ fetch: g2.fetch, tokens: { get: async () => 'new' }, clock: ctx3.clock, readOnly: false });
  const r = await run(ctx3);
  assert.equal(r.result.failures.length, 1);
  assert.match(r.result.failures[0]!.error, /403 \(forbidden\)/);
});

test('verify passes on a clean copy and catches differences and missing events', async () => {
  const g = seed();
  const ctx = makeCtx(g);
  await run(ctx);
  const okRun = await verifyMode(makeCtx(g, ctx.dir));
  assert.deepEqual(okRun.verify.mismatches, []);
  assert.ok(okRun.verify.calendars.every((c) => c.missing.length === 0 && c.extra === 0));

  const primary = g.accounts.get('new')!.calendars.get(NEW)!.events;
  const dentist = [...primary.values()].find((e) => e.summary === 'Dentist')!;
  primary.set(dentist.id!, { ...dentist, colorId: '9', start: { ...dentist.start!, dateTime: '2026-12-10T09:30:00+01:00' } });
  const late = [...primary.values()].find((e) => e.summary === 'Late night')!;
  primary.delete(late.id!);
  const bad = await verifyMode(makeCtx(g, ctx.dir));
  const daily = bad.verify.calendars.find((c) => c.key === 'daily-agenda')!;
  assert.deepEqual(daily.missing.map((m) => m.summary), ['Late night']);
  const m = bad.verify.mismatches.find((x) => x.summary === 'Dentist');
  assert.deepEqual(m?.fields, ['colorId', 'start']);
});
