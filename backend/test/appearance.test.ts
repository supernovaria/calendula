import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import { THEMES } from '../src/api/appearance';
import { FakeGoogle } from './fake-google';
import { makeCore, nodeSql } from './helpers';
import { get, jsonOf, send, signIn } from './flows';
import type { Sql } from '../src/brain/sql';

let g: FakeGoogle;
let core: BrainCore;
let sql: Sql;
let cookie: string;

beforeEach(async () => {
  g = new FakeGoogle();
  sql = nodeSql();
  ({ core } = await makeCore({ fetch: g.fetch, sql }));
  cookie = `__Host-ch_session=${await signIn(core, g)}`;
});

describe('appearance', () => {
  it('defaults to geisha-girl and auto', async () => {
    expect(await jsonOf(get(core, '/api/v1/appearance', cookie))).toEqual({ theme: 'geisha-girl', mode: 'auto' });
  });

  it('needs a session', async () => {
    expect((await get(core, '/api/v1/appearance')).status).toBe(401);
    expect((await send(core, 'PATCH', '/api/v1/appearance', undefined, { theme: 'nova' })).status).toBe(401);
  });

  it('saves theme and mode, each on its own, and keeps them for a new brain on the same storage', async () => {
    expect(await jsonOf(send(core, 'PATCH', '/api/v1/appearance', cookie, { theme: 'snow-princess-slate' })))
      .toEqual({ theme: 'snow-princess-slate', mode: 'auto' });
    expect(await jsonOf(send(core, 'PATCH', '/api/v1/appearance', cookie, { mode: 'dark' })))
      .toEqual({ theme: 'snow-princess-slate', mode: 'dark' });
    const again = await makeCore({ fetch: g.fetch, sql });
    const token2 = await signIn(again.core, g);
    expect(await jsonOf(get(again.core, '/api/v1/appearance', `__Host-ch_session=${token2}`)))
      .toEqual({ theme: 'snow-princess-slate', mode: 'dark' });
    expect(sql.all('SELECT id FROM appearance')).toHaveLength(1);
  });

  it('accepts every theme and mode', async () => {
    for (const theme of THEMES) {
      for (const mode of ['auto', 'light', 'dark']) {
        expect((await send(core, 'PATCH', '/api/v1/appearance', cookie, { theme, mode })).status).toBe(200);
      }
    }
  });

  it.each([
    [{ theme: 'Nova' }, 'theme'],
    [{ theme: 'purple' }, 'theme'],
    [{ theme: null }, 'theme'],
    [{ theme: 3 }, 'theme'],
    [{ mode: 'system' }, 'mode'],
    [{ mode: true }, 'mode'],
    [{ theme: 'nova', mode: 'dim' }, 'mode'],
    [[], 'body'],
    ['nova', 'body'],
  ])('refuses %j with field %s and changes nothing', async (body, field) => {
    const res = await send(core, 'PATCH', '/api/v1/appearance', cookie, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'invalid', field } });
    expect(await jsonOf(get(core, '/api/v1/appearance', cookie))).toEqual({ theme: 'geisha-girl', mode: 'auto' });
  });

  it('refuses a PATCH from another origin', async () => {
    const res = await send(core, 'PATCH', '/api/v1/appearance', cookie, { theme: 'nova' }, 'https://evil.example');
    expect(res.status).toBe(403);
  });
});

describe('web app manifest', () => {
  const manifest = () => core.fetch(new Request('https://calendar-helper.test/manifest.webmanifest'));

  it('is served without a session, with the agreed fields, type and cache', async () => {
    const res = await manifest();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/manifest+json');
    expect(res.headers.get('Cache-Control')).toBe('max-age=300');
    const m = await res.json() as Record<string, unknown>;
    expect(m).toMatchObject({ name: 'Calendula', short_name: 'Calendula', start_url: '/overview', display: 'standalone' });
    expect(m.icons).toEqual([
      { src: '/icons/geisha-girl-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/geisha-girl-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/geisha-girl-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
    expect(m.theme_color).toBe('#f6f6f7');
    expect(m.background_color).toBe('#f6f6f7');
  });

  it('follows the saved theme; auto uses the light colours', async () => {
    await send(core, 'PATCH', '/api/v1/appearance', cookie, { theme: 'citrus-cocktail', mode: 'light' });
    const light = await (await manifest()).json() as any;
    expect(light.icons.map((i: { src: string }) => i.src)).toEqual([
      '/icons/citrus-cocktail-192.png', '/icons/citrus-cocktail-512.png', '/icons/citrus-cocktail-maskable-512.png',
    ]);
    await send(core, 'PATCH', '/api/v1/appearance', cookie, { mode: 'auto' });
    const auto = await (await manifest()).json() as any;
    expect([auto.theme_color, auto.background_color]).toEqual([light.theme_color, light.background_color]);
    await send(core, 'PATCH', '/api/v1/appearance', cookie, { mode: 'dark' });
    const dark = await (await manifest()).json() as any;
    expect([dark.theme_color, dark.background_color]).toEqual(['#0d0d0f', '#0d0d0f']);
    expect(dark.icons[0].src).toBe('/icons/citrus-cocktail-192.png');
  });

  it('reveals nothing about the account', async () => {
    const text = await (await manifest()).text();
    expect(text).not.toContain('owner@example.com');
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(
      ['background_color', 'display', 'icons', 'name', 'scope', 'short_name', 'start_url', 'theme_color']);
  });

  it('only answers GET and HEAD', async () => {
    const res = await core.fetch(new Request('https://calendar-helper.test/manifest.webmanifest', {
      method: 'POST', headers: { Origin: 'https://calendar-helper.test' },
    }));
    expect(res.status).toBe(405);
  });
});
