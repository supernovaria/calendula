import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dryRun } from '../src/app';
import { matchesExclude } from '../src/plan';
import { monthWindow } from '../src/time';
import { makeCtx, read, seed, TITLES } from './harness';

const ids = (plans: Awaited<ReturnType<typeof dryRun>>['plans'], key: string) => plans.find((p) => p.source.key === key)!.items.map((i) => i.oldId).sort();

test('December window is read in Europe/Berlin', () => {
  assert.deepEqual(monthWindow(2026, 12), { start: '2026-11-30T23:00:00.000Z', end: '2026-12-31T23:00:00.000Z' });
});

test('date filtering: Daily Agenda keeps only December, Travel only what is over', async () => {
  const { plans } = await dryRun(makeCtx(seed()));
  // d2 is November, d3 ends exactly at Dec 1 00:00 Berlin, d8 was deleted; d5 is 00:30 on Dec 1 in Berlin.
  assert.deepEqual(ids(plans, 'daily-agenda'), ['d1', 'd4', 'd5', 'd6', 'd7']);
  assert.deepEqual(ids(plans, 'travel'), ['t1']);
  const travel = plans.find((p) => p.source.key === 'travel')!;
  assert.deepEqual(travel.skipped.map((s) => [s.oldId, s.reason]), [['t2', 'notEnded']]);
  assert.deepEqual(ids(plans, 'events'), ['e1', 's1']);
});

test('ownership split: own events are created, other people\'s imported', async () => {
  const { plans } = await dryRun(makeCtx(seed()));
  const daily = plans.find((p) => p.source.key === 'daily-agenda')!;
  const mode = Object.fromEntries(daily.items.map((i) => [i.oldId, i.mode]));
  assert.equal(mode.d6, 'import');
  assert.equal(mode.d1, 'insert');
  assert.equal(mode.d7, 'insert');
  // A group calendar organizing its own events counts as ours.
  assert.ok(plans.find((p) => p.source.key === 'events')!.items.every((i) => i.mode === 'insert'));
});

test('ended series are skipped, excluded series too, and both are named in the report only', async () => {
  const ctx = makeCtx(seed());
  const { plans, reportPath } = await dryRun(ctx);
  const ev = plans.find((p) => p.source.key === 'events')!;
  const reasons = Object.fromEntries(ev.skipped.filter((s) => s.series).map((s) => [s.oldId, s.reason]));
  assert.deepEqual(reasons, { s2: 'seriesEnded', s3: 'excluded' });
  const s1 = ev.items.find((i) => i.oldId === 's1')!;
  assert.deepEqual(s1.exceptions.map((e) => e.action).sort(), ['cancel', 'patch']);
  const report = read(reportPath);
  assert.match(report, /repeating series that already ended: 1\n {2}- Old course \(series\)/);
  assert.match(report, /on the exclude list: 1\n {2}- Old Book Club Monday/);
  assert.match(report, /Friend party — organizer friend@example.org/);
  assert.match(report, /\*\*attendees\*\*: Planning — 1 other guest\(s\); removed from the copy/);
  for (const line of ctx.lines) for (const title of TITLES) assert.ok(!line.includes(title), `console line leaks a title: ${line}`);
});

test('dry run writes nothing anywhere', async () => {
  const g = seed();
  await dryRun(makeCtx(g));
  assert.deepEqual(g.writes, []);
});

test('exclude list matching', () => {
  const p = ['old book club', 'monthly choir', '/^pancake/'];
  assert.ok(matchesExclude('Old  Book Club @ Library', p));
  assert.ok(matchesExclude('Monthly Choir', p));
  assert.ok(matchesExclude('Pancake Day', p));
  assert.ok(!matchesExclude('Piano Lessons', p));
  assert.ok(!matchesExclude(undefined, p));
});
