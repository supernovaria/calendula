import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GeoService } from '../src/travel/geo';

vi.mock('../src/travel/geo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/travel/geo')>();
  return { ...actual, geocodeAddress: vi.fn(), getTravelTime: vi.fn() };
});

import { geocodeAddress, getTravelTime } from '../src/travel/geo';
import { decideLeg, normalizeAddress, GeocodeFailedError } from '../src/travel/needs-travel';

const env = {} as GeoService;
const user = { same_place_radius_m: 300, min_travel_minutes: 5 };
const when = new Date('2026-09-20T10:00:00Z');

// ~111 m per 0.001° of latitude
const HOME = { lat: 52.5200, lng: 13.4050 };
const NEAR = { lat: 52.5220, lng: 13.4050 };   // ~222 m
const FAR = { lat: 52.5300, lng: 13.4050 };    // ~1.1 km

const geocode = vi.mocked(geocodeAddress);
const travelTime = vi.mocked(getTravelTime);

function geocodeMap(map: Record<string, { lat: number; lng: number } | null>) {
  geocode.mockImplementation(async (address: string) => map[address] ?? null);
}

beforeEach(() => {
  geocode.mockReset();
  travelTime.mockReset();
});

describe('normalizeAddress', () => {
  it('ignores case, punctuation, whitespace and a trailing country', () => {
    expect(normalizeAddress('Musterstraße 5, 10115 Berlin, Germany'))
      .toBe(normalizeAddress('musterstrasse 5 10115 berlin'));
    expect(normalizeAddress('Muster-Str. 5')).toBe(normalizeAddress('muster strasse 5'));
  });

  it('keeps genuinely different addresses apart', () => {
    expect(normalizeAddress('Musterstraße 5, Berlin')).not.toBe(normalizeAddress('Musterstraße 7, Berlin'));
  });
});

describe('decideLeg', () => {
  it('skips on a lexical match without calling the geocoder', async () => {
    const d = await decideLeg('Musterstraße 5, 10115 Berlin, Germany', 'musterstrasse 5, 10115 berlin', when, 'arrival', user, env);
    expect(d).toEqual({ skip: true, reason: 'same-address' });
    expect(geocode).not.toHaveBeenCalled();
  });

  it('skips when both addresses geocode within the radius', async () => {
    geocodeMap({ home: HOME, near: NEAR });
    const d = await decideLeg('home', 'near', when, 'arrival', user, env);
    expect(d).toEqual({ skip: true, reason: 'same-place' });
    expect(travelTime).not.toHaveBeenCalled();
  });

  it('radius 0 disables the distance check', async () => {
    geocodeMap({ home: HOME, near: NEAR });
    travelTime.mockResolvedValue({ durationSeconds: 1200, mode: 'transit', fallback: false });
    const d = await decideLeg('home', 'near', when, 'arrival', { ...user, same_place_radius_m: 0 }, env);
    expect(d.skip).toBe(false);
  });

  it('skips when the travel time is below the minimum', async () => {
    geocodeMap({ home: HOME, far: FAR });
    travelTime.mockResolvedValue({ durationSeconds: 200, mode: 'transit', fallback: false });
    expect(await decideLeg('home', 'far', when, 'arrival', user, env)).toEqual({ skip: true, reason: 'too-short' });
  });

  it('applies the fallback inflation before the minimum check', async () => {
    geocodeMap({ home: HOME, far: FAR });
    // 200 s driving × 1.33 = 266 s < 300 s → still too short
    travelTime.mockResolvedValue({ durationSeconds: 200, mode: 'drive', fallback: true });
    expect(await decideLeg('home', 'far', when, 'arrival', user, env)).toEqual({ skip: true, reason: 'too-short' });
    // 240 s driving × 1.33 = 319 s ≥ 300 s → block
    travelTime.mockResolvedValue({ durationSeconds: 240, mode: 'drive', fallback: true });
    const d = await decideLeg('home', 'far', when, 'arrival', user, env);
    expect(d.skip).toBe(false);
    if (!d.skip) expect(d.effectiveSeconds).toBe(319);
  });

  it('min_travel_minutes 0 disables the minimum', async () => {
    geocodeMap({ home: HOME, far: FAR });
    travelTime.mockResolvedValue({ durationSeconds: 60, mode: 'transit', fallback: false });
    const d = await decideLeg('home', 'far', when, 'arrival', { ...user, min_travel_minutes: 0 }, env);
    expect(d.skip).toBe(false);
  });

  it('returns the travel result for a real trip', async () => {
    geocodeMap({ home: HOME, far: FAR });
    travelTime.mockResolvedValue({ durationSeconds: 1500, mode: 'transit', fallback: false });
    const d = await decideLeg('home', 'far', when, 'departure', user, env);
    expect(d).toEqual({ skip: false, travel: { durationSeconds: 1500, mode: 'transit', fallback: false }, effectiveSeconds: 1500 });
    // The trailing argument is the optional freshness cap — unset for normal runs.
    expect(travelTime).toHaveBeenCalledWith(HOME, FAR, when, env, 'departure', undefined);
  });

  it('throws GeocodeFailedError naming the side that failed', async () => {
    geocodeMap({ home: HOME, nowhere: null });
    const err = await decideLeg('home', 'nowhere', when, 'arrival', user, env).catch((e) => e);
    expect(err).toMatchObject({ name: 'GeocodeFailedError', which: 'destination' });
    expect(err.message).not.toContain('nowhere'); // no address in messages (they reach logs)
    expect(JSON.stringify(err)).not.toContain('nowhere');
    await expect(decideLeg('nowhere', 'home', when, 'arrival', user, env)).rejects.toBeInstanceOf(GeocodeFailedError);
  });
});
