import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { authUrl, pkcePair, SCOPES } from '../src/auth';
import { parseKey, TokenStore } from '../src/tokens';

test('tokens are encrypted at rest and need the right key', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'tok-')), 'tokens.json');
  const key = randomBytes(32);
  new TokenStore(path, key).put('old', { email: 'a@example.com', refreshToken: 'secret-refresh', scope: 's', savedAt: 'now' });
  assert.ok(!readFileSync(path, 'utf8').includes('secret-refresh'));
  assert.equal(new TokenStore(path, key).get('old')!.refreshToken, 'secret-refresh');
  assert.throws(() => new TokenStore(path, randomBytes(32)).get('old'), /decrypted/);
  assert.equal(new TokenStore(path, key).get('new'), undefined);
});

test('key must be 32 bytes', () => {
  assert.throws(() => parseKey('abc'), /32 random bytes/);
  assert.equal(parseKey(randomBytes(32).toString('base64')).length, 32);
});

test('sign-in link uses PKCE, loopback redirect and read-only scope for the old account', () => {
  const { challenge } = pkcePair();
  const u = new URL(authUrl({ clientId: 'cid', clientSecret: 's' }, 'old', 'http://127.0.0.1:5555', challenge, 'st', 'a@example.com'));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:5555');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.readonly');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.ok(SCOPES.new.every((s) => !s.endsWith('/calendar')));
});
