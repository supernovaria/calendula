import { describe, expect, it } from 'vitest';
import { createMockServer } from './server';

describe('mock API', () => {
  it('soft-deletes and restores a source (undo)', async () => {
    const api = createMockServer('default');
    const del = await api('DELETE', '/sources/src_luma', undefined);
    expect(del.status).toBe(200);
    expect((del.body as { restore_until: number }).restore_until).toBeGreaterThan(Date.now());
    expect(((await api('GET', '/sources', undefined)).body as { sources: Array<{ id: string }> }).sources.map((s) => s.id)).not.toContain('src_luma');
    expect((await api('POST', '/sources/src_luma/restore', undefined)).status).toBe(200);
    expect(((await api('GET', '/sources', undefined)).body as { sources: Array<{ id: string }> }).sources.map((s) => s.id)).toContain('src_luma');
  });
  it('refuses to delete a template in use, like the backend', async () => {
    const api = createMockServer('default');
    expect(await api('DELETE', '/templates/tpl_default', undefined)).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } });
  });
  it('dismisses needs-you items and validates fields', async () => {
    const api = createMockServer('default');
    expect((await api('POST', '/needs-you/ny_stale/dismiss', undefined)).status).toBe(200);
    expect(((await api('GET', '/status', undefined)).body as { needs_you: unknown[] }).needs_you).toHaveLength(1);
    expect(await api('PATCH', '/travel', { buffer_minutes: 999 })).toMatchObject({ status: 400, body: { error: { code: 'invalid', field: 'buffer_minutes' } } });
    expect((await api('GET', '/nope', undefined)).status).toBe(404);
  });
  // Travel: trip settings and overrides, validated like backend travel/feature.ts
  it('validates trip settings and merges trip buffers', async () => {
    const api = createMockServer('default');
    expect(await api('PATCH', '/travel', { trip_buffers: { boat: 10 } })).toMatchObject({ status: 400, body: { error: { field: 'trip_buffers' } } });
    expect(await api('PATCH', '/travel', { trip_buffers: { plane: 601 } })).toMatchObject({ status: 400, body: { error: { field: 'trip_buffers' } } });
    expect(await api('PATCH', '/travel', { trip_arrival_hours: 169 })).toMatchObject({ status: 400, body: { error: { field: 'trip_arrival_hours' } } });
    expect(await api('PATCH', '/travel', { trip_pair_days: 61 })).toMatchObject({ status: 400, body: { error: { field: 'trip_pair_days' } } });
    expect(await api('PATCH', '/travel', { travel_mode: 'boat' })).toMatchObject({ status: 400, body: { error: { field: 'travel_mode' } } });
    expect(await api('PATCH', '/travel', { walk_slack_minutes: 61 })).toMatchObject({ status: 400, body: { error: { field: 'walk_slack_minutes' } } });
    expect((await api('PATCH', '/travel', { travel_mode: 'bicycle', walk_slack_minutes: 5 })).body).toMatchObject({ travel_mode: 'bicycle', walk_slack_minutes: 5 });
    const r = await api('PATCH', '/travel', { trip_buffers: { plane: 120 }, trip_buffer_block: false });
    expect(r.body).toMatchObject({ trip_buffers: { train: 25, plane: 120 }, trip_buffer_block: false });
  });
  it('stores an override at once and answers like the backend', async () => {
    const api = createMockServer('default');
    const list = (await api('GET', '/travel/upcoming', undefined)).body as { events: Array<{ key: string; override: string; title: string }> };
    expect(list.events.length).toBeGreaterThan(5);
    expect(list.events[0]).not.toHaveProperty('auto');
    const key = list.events[0]!.key;
    expect(await api('PUT', `/travel/upcoming/${key}/override`, { mode: 'never' })).toMatchObject({ status: 400, body: { error: { field: 'mode' } } });
    expect((await api('PUT', '/travel/upcoming/nope/override', { mode: 'skip' })).status).toBe(404);
    const put = await api('PUT', `/travel/upcoming/${key}/override`, { mode: 'skip' });
    expect(put.body).toMatchObject({ key, override: 'skip', pending: { kind: 'replan' } });
    const after = (await api('GET', '/travel/upcoming', undefined)).body as { events: Array<{ key: string; override: string }>; pending: unknown };
    expect(after.events.find((e) => e.key === key)!.override).toBe('skip');
    expect(after.pending).not.toBeNull();
  });
  it('pages the activity feed with a cursor', async () => {
    const api = createMockServer('default');
    const first = (await api('GET', '/activity', undefined)).body as { entries: Array<{ id: number }>; next_cursor: number | null };
    expect(first.entries).toHaveLength(50);
    const second = (await api('GET', `/activity?cursor=${first.next_cursor}`, undefined)).body as { entries: Array<{ id: number }>; next_cursor: number | null };
    expect(second.entries[0]!.id).toBeLessThan(first.entries.at(-1)!.id);
    expect(second.next_cursor).toBeNull();
  });
});
