import { describe, it, expect, beforeEach } from 'vitest';
import { SECURITY_HEADERS } from '../src/api/http';
import { canonicalRedirect, handleRequest } from '../src/front-door';
import { testEnv } from './helpers';

describe('front door', () => {
  const assetCalls: string[] = [];
  const assets = {
    fetch: async (input: RequestInfo | URL) => {
      const url = new Request(input as RequestInfo).url;
      assetCalls.push(new URL(url).pathname);
      return new Response('<!doctype html>', {
        headers: { 'Content-Type': 'text/html', 'Cache-Control': 'public, max-age=0, must-revalidate', 'Content-Security-Policy': "default-src *" },
      });
    },
  } as unknown as Fetcher;
  const brainCalls: string[] = [];
  const deps = {
    brainFetch: async (req: Request) => {
      brainCalls.push(new URL(req.url).pathname);
      return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
    },
  };

  beforeEach(() => {
    assetCalls.length = 0;
    brainCalls.length = 0;
  });

  it('sends static files and app routes to ASSETS, with every security header', async () => {
    const env = await testEnv({ ASSETS: assets });
    for (const path of ['/', '/overview', '/sources/abc', '/sw.js', '/icons/nova-192.png']) {
      const res = await handleRequest(new Request(`https://calendar-helper.test${path}`), env, deps);
      expect(res.status).toBe(200);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(k)).toBe(v);
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate');
    }
    expect(assetCalls).toEqual(['/', '/overview', '/sources/abc', '/sw.js', '/icons/nova-192.png']);
    expect(brainCalls).toEqual([]);
  });

  it('keeps /api, /auth and the manifest for the brain, robots.txt for itself', async () => {
    const env = await testEnv({ ASSETS: assets });
    for (const path of ['/api/v1/me', '/auth/google/start', '/manifest.webmanifest']) {
      const res = await handleRequest(new Request(`https://calendar-helper.test${path}`), env, deps);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    }
    const robots = await handleRequest(new Request('https://calendar-helper.test/robots.txt'), env, deps);
    expect(await robots.text()).toContain('Disallow: /');
    expect(brainCalls).toEqual(['/api/v1/me', '/auth/google/start', '/manifest.webmanifest']);
    expect(assetCalls).toEqual([]);
  });

  it('answers 404 with the headers when there is no built frontend', async () => {
    const env = await testEnv();
    const res = await handleRequest(new Request('https://calendar-helper.test/overview'), env, deps);
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Security-Policy')).toBe(SECURITY_HEADERS['Content-Security-Policy']);
  });

  it('lets the UI load its fonts, manifest and service worker', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy']!;
    for (const d of ["font-src 'self'", "img-src 'self' data:", "manifest-src 'self'", "worker-src 'self'", "script-src 'self'"]) {
      expect(csp).toContain(d);
    }
  });

  it('sends every request on another host to PUBLIC_ORIGIN with a 308, keeping path and query', async () => {
    const env = await testEnv({ ASSETS: assets, PUBLIC_ORIGIN: 'https://calendula.example.cc' });
    const cases: [string, string][] = [
      ['GET', '/'],
      ['GET', '/overview?tab=1'],
      ['GET', '/auth/google/callback?code=abc&state=xyz'],
      ['POST', '/api/v1/check'],
      ['DELETE', '/api/v1/sources/s1?x=%20y'],
      ['GET', '/manifest.webmanifest'],
      ['GET', '/robots.txt'],
    ];
    for (const [method, path] of cases) {
      const res = await handleRequest(new Request(`https://calendar-helper.someone.workers.dev${path}`, { method }), env, deps);
      expect(res.status).toBe(308);
      expect(res.headers.get('Location')).toBe(`https://calendula.example.cc${path}`);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    }
    expect(brainCalls).toEqual([]);
    expect(assetCalls).toEqual([]);
  });

  it('serves requests on PUBLIC_ORIGIN\'s own host, and local ones, without redirecting', async () => {
    const env = await testEnv({ ASSETS: assets, PUBLIC_ORIGIN: 'https://calendula.example.cc' });
    const own = await handleRequest(new Request('https://calendula.example.cc/api/v1/me'), env, deps);
    expect(own.status).toBe(200);
    const local = await handleRequest(new Request('http://localhost:8787/overview'), env, deps);
    expect(local.status).toBe(200);
    expect(brainCalls).toEqual(['/api/v1/me']);
    expect(assetCalls).toEqual(['/overview']);
  });

  it('compares hosts including the port', () => {
    expect(canonicalRedirect(new URL('https://calendula.example.cc:8443/x'), 'https://calendula.example.cc')?.status).toBe(308);
    expect(canonicalRedirect(new URL('https://a.test/x'), '')).toBeNull();
    expect(canonicalRedirect(new URL('https://a.test/x'), 'not a url')).toBeNull();
  });
});
