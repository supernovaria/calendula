/**
 * Travel (UI-SPEC 2.6, UI-DESIGN 6): on/off, home and calendars, work, coming up (per-event
 * Auto / One way / Skip), time away & pauses, rules (buffers, trips, Maybe answers, colour
 * with a light/dark preview), Advanced folded. Sub-page: /travel/help.
 * Data: GET/PATCH /travel, /travel/upcoming (+ overrides), /periods (+ restore),
 * GET /connections/main/calendars.
 */
import type { PageDef, SubPageDef } from '../../app/router';
import { Icon } from '../../components/icons';
import { AppLink, PageHeader } from '../../components/Page';
import { Card, InlineError, PendingNote, Skeleton, Switch } from '../../components/ui';
import { whenPast } from '../../lib/time';
import { pendingText, travelProblemText } from '../../wording';
import { AdvancedCard } from './Advanced';
import { Help } from './Help';
import { HelpLink } from './helpLink';
import { UpcomingCard } from './UpcomingCard';
import { PeriodsCard } from './PeriodsCard';
import { RulesCard } from './Rules';
import { useTravel, type TravelState } from './state';
import { useMainCalendars, WhereCard } from './Where';
import { WorkCard } from './Work';
import './travel.css';

function Travel() {
  const travel = useTravel();
  const cals = useMainCalendars();
  const t = travel.data;

  const onOff = (hideLabel: boolean) => t ? (
    <Switch label="Travel blocks" hideLabel={hideLabel} checked={t.enabled} pending={!!travel.saving.enabled}
      onChange={(on) => void travel.save('enabled', () => ({ enabled: on }))} />
  ) : travel.error ? null : <Skeleton w="sm" h="value" />;

  return (
    <>
      <PageHeader title="Travel" phone={onOff(true)}>
        <span class="meta travel-summary desktop-only"><Summary travel={travel} /></span>
        <HelpLink class="help-head-link">How travel blocks decide</HelpLink>
        {onOff(false)}
      </PageHeader>
      <p class="meta travel-summary phone-only"><Summary travel={travel} /> · <HelpLink class="help-head-link">How blocks decide</HelpLink></p>
      {travel.errors.enabled && <InlineError>{travel.errors.enabled}</InlineError>}

      {travel.error && !t ? (
        <InlineError error={travel.error} onRetry={() => void travel.reload()} />
      ) : (
        <>
          {t && t.problems.length > 0 && (
            <div class="travel-notes" role="status">
              {t.problems.map((p) => (
                <div class="travel-note" key={p}>
                  <Icon name="alert" size={14} />
                  <span>{travelProblemText(p)}</span>
                  {p === 'main_not_connected' && <AppLink to="/settings">Open Settings</AppLink>}
                </div>
              ))}
            </div>
          )}
          <WhereCard travel={travel} cals={cals} />
          <WorkCard travel={travel} cals={cals} />
          <UpcomingCard travelBusy={!!t?.pending} />
          <PeriodsCard />
          {t ? <RulesCard travel={travel} /> : <Card title="Rules" class="rules-skeleton" flush={false}><Skeleton w="md" /><Skeleton w="lg" /></Card>}
          <AdvancedCard travel={travel} />
        </>
      )}
    </>
  );
}

function Summary({ travel }: { travel: TravelState }) {
  const t = travel.data;
  if (!t) return travel.error ? null : <Skeleton w="md" />;
  if (t.pending) return <PendingNote>{pendingText(t.pending)}</PendingNote>;
  if (!t.enabled) return <>Off: no travel blocks are made</>;
  const n = t.upcoming_blocks;
  const blocks = `${n} upcoming ${n === 1 ? 'block' : 'blocks'}`;
  return <>{t.last_run_at ? `${blocks} · planned ${whenPast(t.last_run_at).replace(/^Yesterday$/, 'yesterday')}` : blocks}</>;
}

export const page: PageDef = { id: 'travel', path: '/travel', title: 'Travel', icon: 'tram', key: '3', component: Travel, keywords: ['travel blocks', 'trips', 'coming up', 'upcoming', 'one way', 'skip', 'time away', 'pauses', 'home address', 'work', 'work address', 'work calendars', 'keywords', 'lunch break', 'maybe', 'colour', 'calendars', 'buffer', 'time zone', 'advanced'] };

export const subpages: SubPageDef[] = [
  { pattern: '/travel/help', parent: 'travel', title: 'How travel blocks decide', component: Help,
    keywords: ['help', 'work', 'lunch break', 'trips', 'round trip', 'emoji', 'one-way', 'keywords', 'notes', 'buffer', 'skip', 'maybe', 'arrow'] },
];
