/** The subset of a Google Calendar event resource this app reads and writes. */
export interface EventDateTime {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

export interface EventAttendee {
  email?: string;
  self?: boolean;
  organizer?: boolean;
  resource?: boolean;
  responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted';
}

export interface CalendarEvent {
  id: string;
  etag?: string;
  /** Injected by our code to remember which calendar an event came from; not from the API. */
  calendarId?: string;
  status?: 'confirmed' | 'tentative' | 'cancelled' | string;
  summary?: string;
  description?: string;
  location?: string;
  start: EventDateTime;
  end: EventDateTime;
  htmlLink?: string;
  /** Google Meet link, when the event has one. */
  hangoutLink?: string;
  conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
  iCalUID?: string;
  updated?: string;
  eventType?: string;
  transparency?: 'opaque' | 'transparent';
  colorId?: string;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: EventDateTime;
  attendees?: EventAttendee[];
  guestsCanModify?: boolean;
  organizer?: { email?: string; self?: boolean };
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> };
  reminders?: { useDefault?: boolean; overrides?: Array<{ method: string; minutes: number }> };
}

export interface EventListPage {
  items: CalendarEvent[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

export interface CalendarListEntry {
  id: string;
  summary?: string;
  primary?: boolean;
  accessRole: string;
  backgroundColor?: string;
  selected?: boolean;
  hidden?: boolean;
  defaultReminders?: Array<{ method: string; minutes: number }>;
  timeZone?: string;
}

/** The two Google accounts an installation links. */
export type ConnectionRole = 'main' | 'sender';
export const CONNECTION_ROLES: readonly ConnectionRole[] = ['main', 'sender'];
