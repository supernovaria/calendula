/**
 * Geocoding and travel times, as the ported leg rules see them. The rules call the two
 * functions below with a GeoService; the real one (maps.ts) talks to Google's Geocoding
 * API and the Routes API (computeRoutes, duration-only field mask) through the tick's
 * budget and per-installation caches. Tests mock these functions or pass a fake service.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** How you get somewhere, as the travel setting and the blocks name it. */
export const ROUTE_MODES = ['transit', 'drive', 'bicycle', 'walk'] as const;
export type RouteMode = (typeof ROUTE_MODES)[number];
/** The `travel_mode` setting: one way of getting around, or the fastest of the four for each journey. */
export const TRAVEL_MODES = [...ROUTE_MODES, 'fastest'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];
export const DEFAULT_TRAVEL_MODE: TravelMode = 'transit';
export const DEFAULT_WALK_SLACK_MINUTES = 10;
export const MAX_WALK_SLACK_MINUTES = 60;

/** The emoji a block's title starts with, per mode used. */
export const MODE_EMOJI: Record<RouteMode, string> = { transit: '🚋', drive: '🚕', bicycle: '🚲', walk: '🚶' };

/** How travel times are looked up (the travel settings `travel_mode` and `walk_slack_minutes`). */
export interface RoutingPrefs {
  mode: TravelMode;
  /** With 'fastest': walking still wins when it's at most this much slower than the fastest. */
  walkSlackMinutes: number;
}

export const DEFAULT_ROUTING: RoutingPrefs = { mode: DEFAULT_TRAVEL_MODE, walkSlackMinutes: DEFAULT_WALK_SLACK_MINUTES };

export interface TravelTimeResult {
  durationSeconds: number;
  /** The mode the time is for. A fallback is a driving estimate ('drive'). */
  mode: RouteMode;
  /** The chosen mode found no route: a driving estimate, inflated (FALLBACK_INFLATION). */
  fallback: boolean;
  /** With a fallback: the mode that found no route. */
  wanted?: RouteMode;
}

/** How stale a cached travel time may be for this caller (day-of re-checks demand fresh data). */
export interface TravelFreshness {
  maxTravelAgeSeconds?: number;
}

/** What the leg rules need from the outside world. */
export interface GeoService {
  /** Coordinates, or null when the address can't be found. */
  geocode(address: string): Promise<LatLng | null>;
  /** One-way travel time in the configured mode; throws NoRouteError when nothing finds a route. */
  travelTime(
    origin: LatLng,
    destination: LatLng,
    time: Date,
    timeType: 'arrival' | 'departure',
    maxAgeSeconds?: number
  ): Promise<TravelTimeResult>;
}

export class NoRouteError extends Error {
  constructor() {
    super('no_route');
    this.name = 'NoRouteError';
  }
}

/** Great-circle distance between two points in meters (haversine). */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function geocodeAddress(address: string, geo: GeoService): Promise<LatLng | null> {
  return geo.geocode(address);
}

export function getTravelTime(
  origin: LatLng,
  destination: LatLng,
  time: Date,
  geo: GeoService,
  timeType: 'arrival' | 'departure' = 'arrival',
  maxAgeSeconds?: number
): Promise<TravelTimeResult> {
  return geo.travelTime(origin, destination, time, timeType, maxAgeSeconds);
}
