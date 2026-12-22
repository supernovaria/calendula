import { describe, expect, it } from 'vitest';
import type { UpcomingEvent } from '../../api/types';
import { blockParts, dayLabel, displayTitle, effective, groupByDay, timeRange } from './upcoming';

const now = new Date(2026, 11, 21, 14, 30).getTime();
const iso = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const ev = (extra: Partial<UpcomingEvent> = {}): UpcomingEvent => ({
  key: 'k1', start: iso(22, 19), end: iso(22, 21), title: 'Dinner', category: null, arrival: null, maybe: false,
  override: 'auto', decided_by: null, work: false, at_work_address: false,
  blocks: { outbound: { start: iso(22, 18, 32), end: iso(22, 18, 55) }, buffer: null, return: { start: iso(22, 21), end: iso(22, 21, 25) } },
  reasons: { outbound: null, return: null }, mode: 'transit', modes: { outbound: 'transit', return: 'transit' }, ...extra,
});

describe('coming up', () => {
  it('names days plainly', () => {
    expect(dayLabel(new Date(2026, 11, 21, 23).getTime(), now)).toBe('Today');
    expect(dayLabel(new Date(2026, 11, 22, 8).getTime(), now)).toBe('Tomorrow');
    expect(dayLabel(new Date(2026, 11, 23, 8).getTime(), now)).toBe('Wed, Dec 23');
  });

  it('groups by day in order', () => {
    const g = groupByDay([ev({ key: 'a' }), ev({ key: 'b', start: iso(22, 22) }), ev({ key: 'c', start: iso(24, 9) })], now);
    expect(g.map((x) => [x.label, x.events.length])).toEqual([['Tomorrow', 2], ['Thu, Dec 24', 1]]);
  });

  it('says what the blocks are, or why there are none', () => {
    const t = (e: UpcomingEvent) => blockParts(e).map((p) => p.text);
    expect(t(ev())).toEqual(['🚋 Leave 18:32', '🚋 Return home 21:00']);
    // Fastest can pick a different way for each leg.
    expect(t(ev({ modes: { outbound: 'walk', return: 'bicycle' } }))).toEqual(['🚶 Leave 18:32', '🚲 Return home 21:00']);
    expect(timeRange(ev())).toBe('19:00–21:00');
    const trip = ev({
      category: 'train', decided_by: 'detected',
      blocks: { outbound: { start: iso(22, 18, 17), end: iso(22, 18, 35) }, buffer: { start: iso(22, 18, 35), end: iso(22, 19) }, return: null },
      reasons: { outbound: null, return: 'trip' },
    });
    expect(t(trip)).toEqual(['🚋 Leave 18:17', '25 min buffer', 'No return after a trip']);
    const back = { ...trip, blocks: { ...trip.blocks, outbound: null }, reasons: { outbound: 'round_trip' as const, return: 'trip' as const } };
    expect(t(back)).toEqual(['No block there: already where it leaves from', '25 min buffer', 'No return after a trip']);
    const none = { outbound: null, buffer: null, return: null };
    expect(t(ev({ blocks: none, reasons: { outbound: 'skipped_by_you', return: 'skipped_by_you' } }))).toEqual(['No blocks: skipped by you']);
    expect(t(ev({ blocks: none, reasons: { outbound: 'no_travel_keyword', return: 'no_travel_keyword' } }))).toEqual(['No blocks: “no travel” in the notes']);
    expect(t(ev({ blocks: { ...ev().blocks, return: null }, reasons: { outbound: null, return: 'chained' } }))).toEqual(['🚋 Leave 18:32', 'Straight on to the next event']);
    // A short gap at one place: you stay; for a work event, at work.
    const stay = { blocks: { ...ev().blocks, return: null }, reasons: { outbound: null, return: 'stay' as const } };
    expect(t(ev(stay))).toEqual(['🚋 Leave 18:32', 'Staying there for the next event']);
    expect(t(ev({ ...stay, work: true }))).toEqual(['🚋 Leave 18:32', 'Staying at work for the next event']);
    expect(t(ev({ blocks: none, reasons: { outbound: 'too_short', return: null } }))).toEqual(['No block there: too short to travel for']);
  });

  it('knows which choice applies and where it comes from', () => {
    expect(effective(ev())).toEqual({ mode: 'auto', from: 'auto' });
    expect(effective(ev({ override: 'skip', decided_by: 'override' }))).toEqual({ mode: 'skip', from: 'app' });
    expect(effective(ev({ decided_by: 'keyword', reasons: { outbound: null, return: 'one_way' } }))).toEqual({ mode: 'one_way', from: 'notes' });
    expect(effective(ev({ decided_by: 'keyword', reasons: { outbound: 'no_travel_keyword', return: 'no_travel_keyword' } }))).toEqual({ mode: 'skip', from: 'notes' });
  });

  it('drops a trip’s leading emoji, which the icon shows', () => {
    expect(displayTitle({ title: '🚆 ICE Berlin → Hamburg', category: 'train' })).toBe('ICE Berlin → Hamburg');
    expect(displayTitle({ title: '✈️ BER → LIS', category: 'plane' })).toBe('BER → LIS');
    expect(displayTitle({ title: 'Berlin -> Leipzig', category: 'other' })).toBe('Berlin -> Leipzig');
    expect(displayTitle({ title: '🎉 Party', category: null })).toBe('🎉 Party');
  });
});
