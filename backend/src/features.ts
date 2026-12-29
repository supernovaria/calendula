import type { Feature } from './brain/features';
import { notificationsFeature } from './push/notify';
import { travelFeature } from './travel/feature';
import { calendarFeature } from './calendar/routes';
import { invitationsFeature } from './invitations';
import type { TravelInfoProvider } from './invitations/travel-info';
import { goingWindow, travelInfoCalendars, travelLineFor } from './travel/summary';
import type { Listed, TravelCtx } from './travel/run';

/** Travel time and clashes in invitations (PLAN 6.1): the travel feature answers for invitations. */
const travelInfo: TravelInfoProvider = {
  calendars: (ctx) => travelInfoCalendars(ctx),
  window: (ctx, from, to) => goingWindow(ctx, from, to),
  line: (ctx, event, around) => travelLineFor(ctx as TravelCtx, event, around as Listed[] | null | undefined),
};

/**
 * The features this installation runs. Build steps 4 (invitations) and 5 (travel)
 * add theirs here.
 */
export const FEATURES: Feature[] = [notificationsFeature, travelFeature, invitationsFeature({ travelInfo }), calendarFeature()];
