import { afterEach, describe, expect, it } from 'vitest';
import { addDemo, appPath, isDemoPath, setDemoForTests, stripDemo, urlPath } from './demo';

describe('demo paths', () => {
  afterEach(() => setDemoForTests(false));
  it('recognises /demo and everything under it, nothing else', () => {
    expect(isDemoPath('/demo')).toBe(true);
    expect(isDemoPath('/demo/sources/src_luma')).toBe(true);
    expect(isDemoPath('/demonstration')).toBe(false);
    expect(isDemoPath('/sources')).toBe(false);
  });
  it('maps URL paths to app paths and back', () => {
    expect(stripDemo('/demo')).toBe('/');
    expect(stripDemo('/demo/')).toBe('/');
    expect(stripDemo('/demo/travel/help')).toBe('/travel/help');
    expect(addDemo('/')).toBe('/demo');
    expect(addDemo('/sources/templates')).toBe('/demo/sources/templates');
  });
  it('adds the prefix only on a demo page load', () => {
    expect(urlPath('/sources')).toBe('/sources');
    expect(appPath('/demo/sources')).toBe('/demo/sources');
    setDemoForTests(true);
    expect(urlPath('/sources')).toBe('/demo/sources');
    expect(appPath('/demo/sources')).toBe('/sources');
  });
});
