/*
 * Calendula's service worker (scope /). Three jobs:
 *   1. push → a notification, worded like src/wording/index.ts pushWords() (a small copy below;
 *      src/pages/settings/sw.test.ts checks the two agree);
 *   2. a tap on a notification → focus the app (or open it) at the page for that kind;
 *   3. a minimal app shell for starting offline: the page itself (network first) and the
 *      hashed build files, icons and theme-boot.js. Never /api, /auth or the manifest.
 * A plain script with no imports, so it runs as a classic worker under `worker-src 'self'`.
 */
'use strict';

var SHELL_CACHE = 'calendula-shell-v1';
var ASSET_CACHE = 'calendula-assets-v1';
var PREFS_CACHE = 'calendula-prefs';
var KEEP = [SHELL_CACHE, ASSET_CACHE, PREFS_CACHE];
var MAX_ASSETS = 80;
var THEME_KEY = '/__calendula/theme';
var DEFAULT_THEME = 'geisha-girl';
var THEMES = ['nova', 'geisha-girl', 'pink-surprise', 'sunset-buff', 'citrus-cocktail', 'greenheart-orange', 'snow-princess-slate'];

// ---- Wording (keep in step with src/wording/index.ts pushWords and src/lib/time.ts) ----------

var WORDS = (function () {
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DAY = 24 * 3600000;
  function pad(n) { return String(n).padStart(2, '0'); }
  function hhmm(ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function dayDiff(ms, now) { return Math.round((startOfDay(ms) - startOfDay(now)) / DAY); }
  function monthDay(ms, now) {
    var d = new Date(ms);
    var base = MONTHS[d.getMonth()] + ' ' + d.getDate();
    return d.getFullYear() === new Date(now).getFullYear() ? base : base + ', ' + d.getFullYear();
  }
  function whenEvent(ms, now) {
    var diff = dayDiff(ms, now);
    if (diff === 0) return 'today ' + hhmm(ms);
    if (diff === 1) return 'tomorrow ' + hhmm(ms);
    if (diff > 1 && diff < 7) return WEEKDAYS[new Date(ms).getDay()] + ' ' + hhmm(ms);
    return monthDay(ms, now) + ' ' + hhmm(ms);
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function lowerFirst(s) { return s.charAt(0).toLowerCase() + s.slice(1); }
  var ROLE = { main: 'main account', sender: 'sender account' };
  // reasonText() for the codes a source_error can carry.
  var SOURCE_CODES = {
    source_unavailable: 'Can’t read this calendar any more',
    ical_fetch_failed: 'The link didn’t answer',
    ical_too_large: 'The link’s file is too large to read',
    ical_invalid: 'The link doesn’t return a calendar file',
    google_error: 'Google refused it',
  };
  var FALLBACK = { title: 'Calendula', body: 'Something changed. Open Calendula to see it.', url: '/overview' };
  var t = function (iso) { return Date.parse(iso); };

  function pushWords(p, now) {
    if (now === undefined) now = Date.now();
    if (!p || typeof p !== 'object') return FALLBACK;
    switch (p.kind) {
      case 'leave_time_changed':
        if (!p.new_leave || !p.old_leave || !p.event_start) return FALLBACK;
        return {
          title: 'Leave time changed',
          body: 'Leave at ' + hhmm(t(p.new_leave)) + ' now (was ' + hhmm(t(p.old_leave)) + ') for your ' + hhmm(t(p.event_start)) + ' event.',
          url: '/travel',
        };
      case 'going_changed':
        return {
          title: 'An event changed',
          body: p.change === 'moved' && p.event_start
            ? 'An event you’re going to moved to ' + whenEvent(t(p.event_start), now) + '.'
            : p.change === 'place_changed' ? 'An event you’re going to changed place.' : 'An event you’re going to was cancelled.',
          url: '/overview',
        };
      case 'health': {
        var problem;
        switch (p.problem) {
          case 'connection_broken': problem = 'the ' + (ROLE[p.role] || 'Google account') + ' needs reconnecting'; break;
          case 'source_stale': problem = 'a source hasn’t updated in 2 days'; break;
          case 'source_error':
            problem = 'a source can’t be read' + (p.code ? ' (' + lowerFirst(SOURCE_CODES[p.code] || ('Unknown reason (' + p.code + ')')).replace(/\.$/, '') + ')' : '');
            break;
          case 'job_failed': problem = 'a background task failed'; break;
          default: problem = 'something needs a look';
        }
        var url = p.problem === 'connection_broken' ? '/settings'
          : (p.problem === 'source_stale' || p.problem === 'source_error') && p.source_id ? '/sources/' + encodeURIComponent(p.source_id)
          : '/overview';
        return { title: 'Calendula needs you', body: cap(problem) + '.', url: url };
      }
      case 'test':
        return { title: 'Calendula', body: 'Test notification: alerts reach this device.', url: '/settings' };
      default:
        return FALLBACK;
    }
  }

  /** Collapses repeats of the same thing into one notification. */
  function tagFor(p) {
    if (!p || typeof p !== 'object') return 'calendula';
    if (p.kind === 'leave_time_changed' || p.kind === 'going_changed') return p.kind + ':' + (p.event_start || '');
    if (p.kind === 'health') return 'health:' + (p.needs_you_id || p.problem || '');
    return String(p.kind || 'calendula');
  }

  return { pushWords: pushWords, tagFor: tagFor };
})();
self.calendulaWords = WORDS;

// ---- Push ------------------------------------------------------------------------------------

function readTheme() {
  return caches.open(PREFS_CACHE)
    .then(function (c) { return c.match(THEME_KEY); })
    .then(function (r) { return r ? r.text() : DEFAULT_THEME; })
    .then(function (v) { return THEMES.indexOf(v) >= 0 ? v : DEFAULT_THEME; })
    .catch(function () { return DEFAULT_THEME; });
}

self.addEventListener('push', function (event) {
  var payload = null;
  try { payload = event.data ? event.data.json() : null; } catch (e) { payload = null; }
  var w = WORDS.pushWords(payload, Date.now());
  event.waitUntil(readTheme().then(function (theme) {
    return self.registration.showNotification(w.title, {
      body: w.body,
      tag: WORDS.tagFor(payload),
      renotify: true,
      icon: '/icons/' + theme + '-192.png',
      data: { url: w.url },
    });
  }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var raw = event.notification.data && event.notification.data.url;
  // Only a path on this site ('//x' and '/\x' would leave it).
  var path = '/overview';
  if (typeof raw === 'string' && raw.charAt(0) === '/') {
    try {
      var u = new URL(raw, self.location.origin);
      if (u.origin === self.location.origin) path = u.pathname;
    } catch (e) { /* keep /overview */ }
  }
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        return c.focus().then(function (focused) {
          (focused || c).postMessage({ type: 'calendula:navigate', url: path });
        });
      }
    }
    return self.clients.openWindow(path);
  }));
});

// The app tells the worker its theme, for the notification icon.
self.addEventListener('message', function (event) {
  var m = event.data;
  if (m && m.type === 'calendula:theme' && THEMES.indexOf(m.theme) >= 0) {
    event.waitUntil(caches.open(PREFS_CACHE).then(function (c) { return c.put(THEME_KEY, new Response(m.theme)); }));
  }
});

// ---- App shell -------------------------------------------------------------------------------

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(function (c) { return c.add(new Request('/', { cache: 'reload' })); })
      .catch(function () { /* offline at install: the next visit fills it */ })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('calendula-') === 0 && KEEP.indexOf(k) < 0; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

/** Paths the worker never touches: the API, sign-in, the manifest (it follows the theme), itself. */
function bypass(pathname) {
  return /^\/(api|auth)(\/|$)/.test(pathname) || pathname === '/manifest.webmanifest' || pathname === '/sw.js' || pathname === '/robots.txt';
}
self.calendulaBypass = bypass;

function trim(cache) {
  return cache.keys().then(function (keys) {
    var extra = keys.length - MAX_ASSETS;
    return Promise.all(keys.slice(0, Math.max(0, extra)).map(function (k) { return cache.delete(k); }));
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin || bypass(url.pathname)) return;

  // Pages: the network first (always the newest build), the cached shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then(function (res) {
      var type = res.headers.get('Content-Type') || '';
      if (res.ok && type.indexOf('text/html') === 0) {
        var copy = res.clone();
        event.waitUntil(caches.open(SHELL_CACHE).then(function (c) { return c.put('/', copy); }));
      }
      return res;
    }).catch(function () {
      return caches.match('/', { cacheName: SHELL_CACHE }).then(function (hit) { return hit || Response.error(); });
    }));
    return;
  }

  // Hashed build files never change: the cache first.
  if (url.pathname.indexOf('/assets/') === 0) {
    event.respondWith(caches.open(ASSET_CACHE).then(function (c) {
      return c.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res.ok) event.waitUntil(c.put(req, res.clone()).then(function () { return trim(c); }));
          return res;
        });
      });
    }));
    return;
  }

  // Icons and theme-boot.js: the cache answers at once, the network refreshes it.
  if (url.pathname.indexOf('/icons/') === 0 || url.pathname === '/theme-boot.js') {
    event.respondWith(caches.open(ASSET_CACHE).then(function (c) {
      return c.match(req).then(function (hit) {
        var fresh = fetch(req).then(function (res) {
          if (res.ok) return c.put(req, res.clone()).then(function () { return trim(c); }).then(function () { return res; });
          return res;
        });
        if (hit) { event.waitUntil(fresh.catch(function () {})); return hit; }
        return fresh;
      });
    }));
  }
});
