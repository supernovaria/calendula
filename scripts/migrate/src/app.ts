import type { Config } from './config';
import { resolveTargets, runMigration } from './execute';
import type { CalendarClient } from './google';
import { planSource, type SourcePlan } from './plan';
import { planReport, planStats, runReport, verifyReport, writeReport } from './report';
import type { StateFile } from './state';
import { verify } from './verify';

/** Everything a mode needs; the CLI builds it from real Google, tests from the fake. */
export interface AppContext {
  config: Config;
  old: CalendarClient;
  new: CalendarClient;
  oldEmail: string;
  newEmail: string;
  stateFile: StateFile;
  reportsDir: string;
  now: () => number;
  random: () => number;
  /** Restrict to these source keys. */
  only?: string[];
  /** Console output: counts only, never titles. */
  out: (line: string) => void;
}

async function plan(ctx: AppContext, now: number): Promise<SourcePlan[]> {
  const sources = ctx.config.sources.filter((s) => !ctx.only?.length || ctx.only.includes(s.key));
  const plans: SourcePlan[] = [];
  for (const s of sources) {
    ctx.out(`Reading ${s.key}…`);
    plans.push(
      await planSource(
        { old: ctx.old, oldEmail: ctx.oldEmail, newEmail: ctx.newEmail, now, excludeSeriesTitles: ctx.config.excludeSeriesTitles, hugeDescriptionChars: ctx.config.hugeDescriptionChars },
        s
      )
    );
  }
  return plans;
}

function printCounts(ctx: AppContext, plans: SourcePlan[]): void {
  for (const p of plans) {
    const s = planStats(p);
    ctx.out(`  ${p.source.key}: create ${s.insert}, private copies ${s.import} (series ${s.series}; changed weeks ${s.changedWeeks}, cancelled weeks ${s.cancelledWeeks}); skipped ${s.skipped}; notes ${s.notes}`);
  }
}

export async function dryRun(ctx: AppContext): Promise<{ plans: SourcePlan[]; reportPath: string }> {
  const state = ctx.stateFile.load();
  const now = state.runStartedAt ? Date.parse(state.runStartedAt) : ctx.now();
  const plans = await plan(ctx, now);
  const targets = await resolveTargets(ctx.new, plans.map((p) => p.source), state, false, () => {});
  const reportPath = writeReport(ctx.reportsDir, 'dry-run', planReport(plans, targets, now, 'Dry run: what would be copied'));
  printCounts(ctx, plans);
  ctx.out(`Nothing was written. Report: ${reportPath}`);
  return { plans, reportPath };
}

export async function run(ctx: AppContext) {
  const state = ctx.stateFile.load();
  if (!state.runStartedAt) {
    state.runStartedAt = new Date(ctx.now()).toISOString();
    ctx.stateFile.save(state);
  } else {
    ctx.out(`Resuming the run started ${state.runStartedAt}.`);
  }
  const now = Date.parse(state.runStartedAt);
  const plans = await plan(ctx, now);
  const save = () => ctx.stateFile.save(state);
  const targets = await resolveTargets(ctx.new, plans.map((p) => p.source), state, true, save);
  ctx.out('Writing to the new account…');
  const result = await runMigration({ newClient: ctx.new, plans, targets, state, stateFile: ctx.stateFile, selfEmails: [ctx.oldEmail, ctx.newEmail], log: ctx.out });
  const reportPath = writeReport(ctx.reportsDir, 'run', runReport(plans, targets, result, now, ctx.new.calls));
  for (const [k, w] of Object.entries(result.written)) {
    ctx.out(`  ${k}: created ${w.insert}, private copies ${w.import}, changed weeks ${w.patch}, cancelled weeks ${w.cancel}, done earlier ${w.alreadyDone + w.recovered}`);
  }
  ctx.out(`${result.failures.length} failed${result.failures.length ? ' (run again to retry them)' : ''}. Report: ${reportPath}`);
  return { plans, result, reportPath };
}

export async function verifyMode(ctx: AppContext) {
  const state = ctx.stateFile.load();
  if (!state.runStartedAt) throw new Error('Nothing to check: no run has started yet.');
  const plans = await plan(ctx, Date.parse(state.runStartedAt));
  const targets = await resolveTargets(ctx.new, plans.map((p) => p.source), state, false, () => {});
  const v = await verify(ctx.old, ctx.new, plans, targets, state, ctx.config.verifySampleSize, ctx.random);
  const reportPath = writeReport(ctx.reportsDir, 'verify', verifyReport(v));
  for (const c of v.calendars) ctx.out(`  ${c.key}: planned ${c.planned}, found ${c.inNewCalendar}, missing ${c.missing.length}, extra ${c.extra}`);
  ctx.out(`Sampled ${v.sampled}; ${v.mismatches.length} differ${v.mismatches.length ? ` (fields: ${[...new Set(v.mismatches.flatMap((m) => m.fields))].join(', ')})` : ''}. Report: ${reportPath}`);
  return { verify: v, reportPath };
}
