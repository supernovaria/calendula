    const T = {
      'Nova': { l: { a: '#F59113', ink: '#A85200', on: '#1f1300' }, d: { a: '#FF8A3D', on: '#140b05' } },
      'Geisha Girl': { l: { a: '#BE2A2E', ink: '#BE2A2E', on: '#ffffff' }, d: { a: '#F0542F', on: '#140806' } },
      'Pink Surprise': { l: { a: '#D9685C', ink: '#A8463D', on: '#1f0c0a' }, d: { a: '#E5948C', on: '#1a0f0e' } },
      'Sunset Buff': { l: { a: '#C0503A', ink: '#B04732', on: '#ffffff' }, d: { a: '#EFA064', on: '#1a1008' } },
      'Citrus Cocktail': { l: { a: '#E6B400', ink: '#7F6300', on: '#1a1500' }, d: { a: '#F7D231', on: '#141100' } },
      'Greenheart Orange': { l: { a: '#4E7F1E', ink: '#447019', on: '#ffffff' }, d: { a: '#B8D65A', on: '#111a05' } },
      'Snow Princess & Slate': { l: { a: '#4A5363', ink: '#4A5363', on: '#ffffff' }, d: { a: '#E8E4D8', on: '#141414' } }
    };
    const dk = this.props.dark === true || this.props.dark === 'true';
    const th = (T[this.props.theme] || T['Nova'])[dk ? 'd' : 'l'];
    const a = th.a;
    const c = dk
      ? { bg: '#0d0d0f', sf: '#161618', sf2: '#1c1c1f', ln: '#27272b', tx: '#ececef', dim: '#8e8e96', fnt: '#66666e', a: a, ink: a, on: th.on, tint: a + '26', shadow: 'none' }
      : { bg: '#f6f6f7', sf: '#ffffff', sf2: '#f4f4f6', ln: '#e6e6e9', tx: '#18181b', dim: '#6b6b73', fnt: '#9a9aa2', a: a, ink: th.ink, on: th.on, tint: a + '1f', shadow: '0 1px 2px rgba(0,0,0,.04)' };
    const icon = {
      home: 'M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
      list: 'M4 6h16M4 12h16M4 18h10',
      pin: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM14.5 10a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0',
      sliders: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
      compass: 'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0zM16.24 7.76l-1.8 5.41a2 2 0 0 1-1.27 1.27L7.76 16.24l1.8-5.41a2 2 0 0 1 1.27-1.27z',
      river: 'M7.56 12.67L7.88 12.93L8.26 13.19L8.67 13.45L9.11 13.73L9.54 14.02L9.96 14.32L10.35 14.63L10.70 14.93L10.98 15.24L11.18 15.52L11.30 15.76L11.37 15.93L11.40 16.05L11.40 16.17L11.34 16.36L11.15 16.69L10.92 17.03L10.65 17.40L10.40 17.76L10.15 18.10L9.91 18.44L9.69 18.78L9.48 19.11L9.28 19.45L9.10 19.80L8.94 20.17L8.82 20.56L8.73 20.97L8.69 21.41L8.72 21.85L8.81 22.30L8.93 22.65L11.47 21.75L11.41 21.58L11.40 21.51L11.39 21.45L11.40 21.37L11.42 21.26L11.47 21.12L11.54 20.95L11.65 20.75L11.78 20.52L11.95 20.26L12.14 19.97L12.36 19.66L12.60 19.32L12.86 18.96L13.13 18.57L13.45 18.11L13.82 17.42L14.06 16.63L14.09 15.83L13.93 15.08L13.63 14.42L13.20 13.88L12.72 13.43L12.20 13.04L11.66 12.71L11.12 12.41L10.57 12.16L10.04 11.93L9.53 11.73L9.05 11.57L8.62 11.43L8.24 11.33ZM11.53 22.2a1.33 1.33 0 1 1-2.66 0a1.33 1.33 0 1 1 2.66 0z',
      streams: 'M3 3c3 .4 4.6 2 4.2 4.3S5.6 10.6 7.9 12M20 5c-1 3-3 4.5-5.5 5.5S9.6 11.6 7.9 12',
      tram: 'M6 3h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM4 11h16M12 3v8M8 19l-2 3M18 22l-2-3M8 15h.01M16 15h.01',
      send: 'M22 2L11 13M22 2l-7 20-4-9-9-4z',
      calplus: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 14v4M10 16h4',
      copyx: 'M9 9h11v11H9zM5 15H4V4h11v1M12.5 12.5l4 4M16.5 12.5l-4 4',
      skip: 'M5 4l10 8-10 8zM19 5v14',
      check: 'M20 6L9 17l-5-5',
      refresh: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5'
    };
    const nav = [['Overview', 'compass', '1'], ['Sources', 'river', '2'], ['Travel', 'tram', '3'], ['Settings', 'sliders', '4']]
      .map(([n, i, k], idx) => ({ n, d: i === 'river' ? '' : icon[i], d2: i === 'river' ? icon.streams : '', d3: i === 'river' ? icon.river : '', k, on: idx === 0, off: idx !== 0 }));
    const stats = [
      { k: 'Status', v: 'All working', ok: true },
      { k: 'Main account', v: 'Connected', ok: true },
      { k: 'Sender account', v: 'Connected', ok: true },
      { k: 'Queue', v: '2 jobs · next 14:09', ok: false }
    ].map(s => ({ ...s, plain: !s.ok }));
    const needs = [
      { t: 'Kiez Kino link hasn’t updated in 3 days', m: 'Source · since Dec 18', a: 'Open source' },
      { t: 'A Maybe event has other guests, so it was left alone', m: 'Maybe calendar · Sat 14:00', a: 'Convert anyway' }
    ];
    const acts = [
      { w: '10:12', t: 'Sent 3 invitations from Luma', d: icon.send },
      { w: '09:40', t: 'Moved a travel block: Friday’s event changed time', d: icon.tram },
      { w: 'Yesterday', t: 'Turned 1 Maybe event into an invitation', d: icon.calplus },
      { w: 'Yesterday', t: 'Withdrew a duplicate: Luma sent its own invitation', d: icon.copyx },
      { w: 'Dec 19', t: 'Skipped travel for 1 event with an online location', d: icon.skip }
    ];
    const petals = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
