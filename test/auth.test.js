const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { setup } = require('./helpers/setup');
const AuthSession = require('../models/AuthSession');

test('stores only the token digest, rotates sessions on login and enforces expiry before TTL cleanup', async t => {
  const { request } = await setup(t);
  const account = { name: 'Session', email: 'session@example.test', password: 'test-password-123' };
  const created = await request('/auth/register', { body: account });
  assert.equal(created.status, 201);
  const cookie = created.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^interview_session=[A-Za-z0-9_-]{43}$/);
  const token = cookie.split('=')[1];
  const stored = await AuthSession.findOne({ userId: created.data.user.id }).lean();
  assert.equal(stored._id, createHash('sha256').update(token).digest('hex'));
  assert.equal(JSON.stringify(stored).includes(token), false);
  const changed = (token[0] === 'a' ? 'b' : 'a') + token.slice(1);
  for (const invalid of [stored._id, changed, 'old.signed.cookie']) {
    assert.equal((await request('/auth/me', { cookie: 'interview_session=' + invalid })).status, 401);
  }
  const login = await request('/auth/login', { body: account, cookie });
  assert.equal(login.status, 200);
  const replacement = login.headers.get('set-cookie').split(';')[0];
  assert.notEqual(replacement, cookie);
  assert.equal((await request('/auth/me', { cookie })).status, 401);
  assert.equal((await request('/auth/me', { cookie: replacement })).status, 200);
  await AuthSession.updateOne({ userId: stored.userId }, { expiresAt: new Date(0) });
  assert.equal((await request('/auth/me', { cookie: replacement })).status, 401);
});

test('validates auth input, protects browser origins, and revokes cookies', async t => {
  const { request } = await setup(t);
  const account = { name: 'Candidate', email: 'candidate@example.test', password: 'test-password-123' };
  assert.equal((await request('/auth/login', { body: { email: [], password: false } })).status, 400);
  assert.equal((await request('/auth/register', { body: { ...account, password: {} } })).status, 400);
  assert.equal((await request('/auth/register', { body: account, headers: { Origin: 'https://unrelated.example.test' } })).status, 403);
  assert.equal((await request('/auth/register', { raw: '{"name":' })).status, 400);
  assert.equal((await request('/auth/register', { body: { ...account, name: 'a'.repeat(70_000) } })).status, 413);

  const results = await Promise.all([
    request('/auth/register', { body: account }),
    request('/auth/register', { body: account }),
  ]);
  assert.deepEqual(results.map(item => item.status).sort(), [201, 409]);
  const registered = results.find(item => item.status === 201);
  const sessionHeader = registered.headers.get('set-cookie');
  assert.match(sessionHeader, /HttpOnly/i);
  assert.match(sessionHeader, /SameSite=Lax/i);
  assert.equal(registered.data.token, undefined);

  const signedIn = await request('/auth/login', { body: account, headers: { Origin: 'https://interview-frontend-wine.vercel.app' } });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers.get('access-control-allow-origin'), 'https://interview-frontend-wine.vercel.app');
  assert.equal(signedIn.headers.get('x-content-type-options'), 'nosniff');
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/auth/me', { cookie })).data.user.email, account.email);
  assert.equal((await request('/auth/logout', { cookie, method: 'POST' })).status, 200);
  assert.equal((await request('/auth/me', { cookie })).status, 401);
});

test('login attempts are capped per account', async t => {
  const { request } = await setup(t);
  const body = { email: 'unknown@example.test', password: 'wrong-password' };
  for (let count = 0; count < 10; count++) {
    assert.equal((await request('/auth/login', { body })).status, 401);
  }
  const blocked = await request('/auth/login', { body });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});
