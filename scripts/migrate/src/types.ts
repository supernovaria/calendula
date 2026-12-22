/** The subset of Google Calendar's resources this script reads and writes. */

export interface EventDateTime {
  date?: string; // all-day: YYYY-MM-DD (end is exclusive)
  dateTime?: string; // RFC 3339 with offset
  timeZone?: string;
}

export interface Attendee {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  optional?: boolean;
  responseStatus?: string;
  resource?: boolean;
}

export interface Reminders {
  useDefault?: boolean;
  overrides?: { method: string; minutes: number }[];
}

export interface CalendarEvent {
  id?: string;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string;
  description?: string;
  location?: string;
  start?: EventDateTime;
  end?: EventDateTime;
  endTimeUnspecified?: boolean;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: EventDateTime;
  iCalUID?: string;
  sequence?: number;
  organizer?: { email?: string; displayName?: string; self?: boolean };
  creator?: { email?: string; displayName?: string; self?: boolean };
  attendees?: Attendee[];
  reminders?: Reminders;
  colorId?: string;
  transparency?: 'opaque' | 'transparent';
  visibility?: 'default' | 'public' | 'private' | 'confidential';
  eventType?: string;
  guestsCanInviteOthers?: boolean;
  guestsCanModify?: boolean;
  guestsCanSeeOtherGuests?: boolean;
  attachments?: unknown[];
  conferenceData?: unknown;
  hangoutLink?: string;
  source?: { url: string; title?: string };
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> };
  updated?: string;
}

export interface CalendarListEntry {
  id: string;
  summary?: string;
  description?: string;
  primary?: boolean;
  accessRole?: string;
  timeZone?: string;
}

export interface EventPage {
  items?: CalendarEvent[];
  nextPageToken?: string;
}

/** Which rule set a source calendar follows. */
export type CopyRule = 'window' | 'all' | 'endedOnly';

export interface SourceCalendar {
  /** Stable name used in the state file and reports. */
  key: string;
  /** Calendar id in the old account ('primary' allowed). */
  oldId: string;
  /** 'primary' or the name of a calendar to create (or reuse) in the new account. */
  target: { primary: true } | { name: string };
  rule: CopyRule;
  /** For rule 'window': [start, end) as ISO instants. */
  window?: { start: string; end: string };
}
