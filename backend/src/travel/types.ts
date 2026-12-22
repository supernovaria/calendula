/**
 * Types the ported travel logic works on. Field names match the old worker so the
 * planner and its tests moved over unchanged; step 5 wires them to the brain's
 * settings and the Google client.
 */
export type { CalendarEvent } from '../google/types';

export interface TravelPeriod {
  id: number;
  user_id?: string;
  start_date: string;   // YYYY-MM-DD
  end_date: string;     // YYYY-MM-DD (inclusive)
  address: string;
  label: string | null;
  custom_start: string | null; // HH:MM, time on start_date when travel mode begins
  custom_end: string | null;   // HH:MM, time on end_date when travel mode ends
}

export interface PausePeriod {
  id: number;
  user_id?: string;
  start_date: string;
  end_date: string;     // inclusive
  label: string | null;
  custom_start: string | null;
  custom_end: string | null;
}

/** The travel settings the planner and leg rules read. */
export interface TravelUser {
  home_address: string;
  buffer_time: number;            // seconds
  return_home_window: number;     // seconds; 0 = never chain, never return home
  same_place_radius_m: number;    // 0 = off
  min_travel_minutes: number;     // 0 = off
  min_home_dwell_minutes: number;
  home_worth_ratio: number;       // 0 = ignore the detour
  trip_arrival_hours?: number;    // after a trip, its arrival place is the next origin within this many hours; 0 = never
  stay_gap_minutes?: number;      // same place, same day, gap at most this: you stay there; 0 = the usual rules only
}
