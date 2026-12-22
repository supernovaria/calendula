import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunResult, TargetResolution } from './execute';
import type { SourcePlan, SkipReason } from './plan';
import type { VerifyResult } from './verify';

const REASON: Record<SkipReason, string> = {
  outsideWindow: 'outside the copied month',
  notEnded: 'not over yet (the app recreates these)',
  seriesEnded: 'repeating series that already ended',
  excluded: 'on the exclude list',
  unsupportedType: 'kind Google does not let us copy (birthday, working location, out of office, focus time)',
  noTime: 'no usable time',
  exceptionOfSkippedSeries: 'changed week of a skipped series',
};

const TARGET: Record<TargetResolution['action'], string> = {
  primary: 'main calendar',
  state: 'calendar made by an earlier run',
  reuseMarked: 'calendar this script made before',
  reuseSameName: 'existing calendar with the same name (not made by this script)',
  create: 'new calendar',
};

/** Markdown cells can't hold pipes or newlines. */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 120);

export function planStats(p: SourcePlan) {
  const exceptions = p.items.flatMap((i) => i.exceptions);
  return {
    insert: p.items.filter((i) => i.mode === 'insert').length,
    import: p.items.filter((i) => i.mode === 'import').length,
    series: p.items.filter((i) => i.kind === 'series').length,
    changedWeeks: exceptions.filter((e) => e.action === 'patch').length,
    cancelledWeeks: exceptions.filter((e) => e.action === 'cancel').length,
    skipped: p.skipped.length,
    notes: p.notes.length,
  };
}

export function planReport(plans: SourcePlan[], targets: TargetResolution[], now: number, title: string): string {
  const L: string[] = [`# ${title}`, '', `Run time used for "already over": ${new Date(now).toISOString()}`, ''];
  L.push('| Calendar | Goes to | Create (yours) | Private copies (others\') | of which series | changed weeks | cancelled weeks | Skipped | Notes |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const p of plans) {
    const s = planStats(p);
    const t = targets.find((x) => x.key === p.source.key);
    L.push(`| ${p.source.key} | ${t ? TARGET[t.action] : '?'} | ${s.insert} | ${s.import} | ${s.series} | ${s.changedWeeks} | ${s.cancelledWeeks} | ${s.skipped} | ${s.notes} |`);
  }
  for (const p of plans) {
    L.push('', `## ${p.source.key}`, '');
    if (p.source.window) L.push(`Only events overlapping ${p.source.window.start} – ${p.source.window.end}. Repeating series that overlap it are copied whole.`, '');
    const series = p.items.filter((i) => i.kind === 'series');
    if (series.length) {
      L.push('### Repeating series copied', '');
      for (const i of series) L.push(`- ${cell(i.event.summary ?? '(no title)')} — ${i.exceptions.length} changed/cancelled week(s)${i.mode === 'import' ? ' — private copy' : ''}`);
      L.push('');
    }
    const imported = p.items.filter((i) => i.mode === 'import');
    if (imported.length) {
      L.push('### Private copies of other people\'s events', '', 'These won\'t receive the organizer\'s later updates.', '');
      for (const i of imported) L.push(`- ${cell(i.event.summary ?? '(no title)')} — organizer ${i.event.organizer?.email ?? '?'} — ${i.event.start?.date ?? i.event.start?.dateTime ?? ''}`);
      L.push('');
    }
    const byReason = new Map<SkipReason, typeof p.skipped>();
    for (const s of p.skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s]);
    if (byReason.size) {
      L.push('### Skipped', '');
      for (const [reason, list] of byReason) {
        L.push(`- ${REASON[reason]}: ${list.length}`);
        // Series are few and worth naming; one-offs outside the copied range would flood the report.
        if (reason === 'seriesEnded' || reason === 'excluded' || reason === 'unsupportedType' || reason === 'noTime' || (reason === 'notEnded' && list.some((x) => x.series))) {
          const named = reason === 'notEnded' ? list.filter((x) => x.series) : list;
          for (const s of named) L.push(`  - ${cell(s.summary)}${s.series ? ' (series)' : ''}`);
        }
      }
      if (p.deletedSeen) L.push(`- deleted events in the old calendar, ignored: ${p.deletedSeen}`);
      L.push('');
    }
    if (p.notes.length) {
      L.push('### Worth a look', '');
      for (const n of p.notes) L.push(`- **${n.kind}**: ${cell(n.summary)}${n.detail ? ` — ${n.detail}` : ''}`);
      L.push('');
    }
  }
  return L.join('\n');
}

export function runReport(plans: SourcePlan[], targets: TargetResolution[], r: RunResult, now: number, calls: { read: number; write: number; retries: number }): string {
  const L: string[] = ['# Migration run', '', `Run time used for "already over": ${new Date(now).toISOString()}`, ''];
  L.push('| Calendar | Created | Private copies | Changed weeks | Cancelled weeks | Done earlier | Found already copied | Failed |', '|---|---|---|---|---|---|---|---|');
  for (const p of plans) {
    const w = r.written[p.source.key];
    const f = r.failures.filter((x) => x.sourceKey === p.source.key).length;
    if (w) L.push(`| ${p.source.key} | ${w.insert} | ${w.import} | ${w.patch} | ${w.cancel} | ${w.alreadyDone} | ${w.recovered} | ${f} |`);
  }
  L.push('', `Google calls: ${calls.read} reads, ${calls.write} writes, ${calls.retries} retries.`, '');
  if (r.failures.length) {
    L.push('## Failed (re-run to retry)', '');
    for (const f of r.failures) L.push(`- ${f.sourceKey}: ${cell(f.summary)} — ${f.what} — ${f.error}`);
    L.push('');
  }
  // The plan follows, one heading level down.
  L.push(...planReport(plans, targets, now, 'What was planned').split('\n').map((l) => (l.startsWith('#') ? `#${l}` : l)));
  return L.join('\n');
}

export function verifyReport(v: VerifyResult): string {
  const L: string[] = ['# Migration check', '', '| Calendar | Planned | Recorded as done | Found in new calendar | Missing | Extra |', '|---|---|---|---|---|---|'];
  for (const c of v.calendars) L.push(`| ${c.key} | ${c.planned} | ${c.inState} | ${c.inNewCalendar} | ${c.missing.length} | ${c.extra} |`);
  L.push('', `Sampled ${v.sampled} events field by field; ${v.mismatches.length} differ.`, '');
  for (const c of v.calendars) {
    if (!c.missing.length) continue;
    L.push(`## Missing in ${c.key}`, '');
    for (const m of c.missing) L.push(`- ${cell(m.summary)}`);
    L.push('');
  }
  if (v.mismatches.length) {
    L.push('## Differences', '');
    for (const m of v.mismatches) L.push(`- ${m.sourceKey}: ${cell(m.summary)} — ${m.fields.join(', ')}`);
  }
  return L.join('\n');
}

export function writeReport(dir: string, mode: string, body: string, at = new Date()): string {
  mkdirSync(dir, { recursive: true });
  const stamp = at.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const path = join(dir, `${stamp}-${mode}.md`);
  writeFileSync(path, body + '\n');
  return path;
}
