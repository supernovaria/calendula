/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { keysCommand } from './keys';
import { doneAfter, forStep, hostOf, nextOpen, parseSaved, stepsFor, type StepId } from './steps';

const ids = (want: 'both' | 'travel' | 'invites', how: 'claude' | 'hand') => stepsFor({ want, how }).map((s) => s.id);

describe('the setup guide', () => {
  it('leaves out what one automation doesn’t need', () => {
    expect(ids('travel', 'hand')).not.toContain('sender');
    expect(ids('travel', 'hand')).toContain('maps');
    expect(ids('invites', 'hand')).not.toContain('maps');
    expect(ids('invites', 'hand')).not.toContain('home');
    expect(ids('both', 'hand')).toEqual(expect.arrayContaining(['maps', 'sender', 'home']));
  });
  it('is short when Claude does the work', () => {
    expect(ids('both', 'claude')).toEqual(['overview', 'accounts', 'project', 'claude', 'signin', 'done']);
  });
  it('deploys before the keys go in: they need a worker to go to', () => {
    const l = ids('both', 'hand');
    expect(l.indexOf('deploy')).toBeLessThan(l.indexOf('secrets'));
  });
  it('makes keys the backend can read, with empty places for the rest', async () => {
    const code = keysCommand(true).replace(/^node -e "/, '').replace(/"$/, '');
    expect(code).not.toMatch(/["$`!]/); // it has to survive bash and PowerShell
    let file = '';
    const real = await import('node:crypto');
    const { Buffer } = await import('node:buffer');
    new Function('require', 'Buffer', code)((m: string) => (m === 'crypto' ? real : { writeFileSync: (_: string, t: string) => { file = t; } }), Buffer);
    const s = JSON.parse(file) as Record<string, string>;
    expect(Object.values(s).every((v) => typeof v === 'string')).toBe(true);
    expect(Buffer.from((JSON.parse(s.MASTER_KEYS!) as Record<string, string>)['1']!, 'base64')).toHaveLength(32);
    expect(Buffer.from(s.LOOKUP_KEY!, 'base64')).toHaveLength(32);
    expect(Buffer.from(s.VAPID_PUBLIC_KEY!, 'base64url')).toHaveLength(65);
    expect(s.GOOGLE_MAPS_API_KEY).toBe('');
    expect(keysCommand(false)).not.toContain('MAPS');
  });
  it('reads an address however it’s typed', () => {
    expect(hostOf(' https://Calendula.Example.com/auth ')).toBe('calendula.example.com');
    expect(hostOf('calendar-helper.me.workers.dev')).toBe('calendar-helper.me.workers.dev');
    expect(hostOf('calendula')).toBe('');
    expect(hostOf('a b.com')).toBe('');
  });
  it('goes on where you stopped', () => {
    const steps = stepsFor({ want: 'both', how: 'claude' });
    expect(nextOpen(steps, []).id).toBe('accounts');
    expect(nextOpen(steps, ['accounts', 'project']).id).toBe('claude');
    expect(nextOpen(steps, steps.map((s) => s.id)).id).toBe('done');
  });
  it('asks again for what a second automation adds', () => {
    const s = { ...parseSaved(null), want: 'invites' as const, done: ['accounts', 'address', 'secrets'] as StepId[] };
    expect(doneAfter(s, 'both')).toEqual(['address']);
    expect(doneAfter({ ...s, want: 'both' }, 'travel')).toEqual(s.done);
  });
  it('opens a linked step whatever was chosen before', () => {
    expect(forStep(parseSaved(null), 'client').how).toBe('hand');
    expect(forStep(parseSaved('{"want":"travel"}'), 'sender')).toMatchObject({ want: 'both', how: 'hand' });
    expect(forStep(parseSaved('{"how":"hand"}'), 'claude').how).toBe('claude');
    expect(forStep(parseSaved(null), 'nonsense')).toEqual(parseSaved(null));
  });
  it('survives a broken memory', () => {
    expect(parseSaved('nope')).toEqual({ want: 'both', how: 'claude', host: '', done: [] });
    expect(parseSaved('null').how).toBe('claude');
    expect(parseSaved('{"want":"travel","how":"hand","done":["accounts",3]}')).toEqual({ want: 'travel', how: 'hand', host: '', done: ['accounts'] });
  });
});
