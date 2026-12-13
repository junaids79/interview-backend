const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const pino = require('pino');
const { createApp } = require('../app');
const RequestLimit = require('../models/RequestLimit');

function capture() {
  const entries = [];
  const log = pino({ base: null }, { write: line => entries.push(JSON.parse(line)) });
  return { entries, log };
}

async function serve(t, database) {
  const { log, entries } = capture();
  const server = createApp({ log, database }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path, options) => fetch('http://127.0.0.1:' + server.address().port + path, options);
  return { entries, request };
}

test('assigns distinct server request IDs even for rejected origins and malformed JSON', async t => {
  const { entries, request } = await serve(t);
  const headers = { 'X-Request-ID': 'client-supplied' };
  const responses = await Promise.all([
    request('/', { headers }),
    request('/', { headers: { ...headers, Origin: 'https://invalid.test' } }),
    request('/api/auth/login', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{' }),
  ]);
  assert.deepEqual(responses.map(res => res.status), [200, 403, 400]);
  const ids = responses.map(res => res.headers.get('x-request-id'));
  assert.equal(new Set(ids).size, responses.length);
  for (const id of ids) {
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(entries.filter(row => row.requestId === id).length, 1);
  }
});

test('keeps queries, unrecognized paths, body data and credentials out of access logs', async t => {
  const { entries, request } = await serve(t);
  await request('/api/auth/logout?exclude=private-question', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer private-token', Cookie: 'session=private-cookie' },
    body: JSON.stringify({ transcript: 'private-answer' }),
  });
  await request('/api/reports/private-report?cursor=private-cursor');
  await request('/private-path');
  const row = entries.find(item => item.route === '/api/auth/logout');
  assert.equal(row.method, 'POST');
  assert.equal(row.status, 200);
  assert.equal(typeof row.responseTime, 'number');
  assert.doesNotMatch(JSON.stringify(entries), /private-|exclude=|cursor=/);
});

test('a failed login lookup returns a reference that matches a single sanitized error log', async t => {
  t.mock.method(RequestLimit, 'findOneAndUpdate', () => {
    throw Object.assign(new TypeError('private-driver-message'), { code: 'ECONNRESET' });
  });
  const { entries, request } = await serve(t);
  const res = await request('/api/auth/login?debug=private-value', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'private-password' }),
  });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.ok(body.requestId);
  assert.equal(body.requestId, res.headers.get('x-request-id'));
  assert.doesNotMatch(JSON.stringify(body), /private-|ECONNRESET|TypeError|stack/);
  const records = entries.filter(row => row.requestId === body.requestId);
  assert.equal(records.length, 1);
  const [row] = records;
  assert.equal(row.status, 500);
  assert.equal(row.level, 50);
  assert.equal(row.route, '/api/auth/login');
  assert.equal(row.errorType, 'TypeError');
  assert.equal(row.errorCode, 'ECONNRESET');
  assert.doesNotMatch(JSON.stringify(entries), /private-|stack/);
});

test('health returns an uncached 503 during disconnect and a failed ping, then recovers', async t => {
  const command = t.mock.fn(async () => { throw new Error('private-database-url'); });
  const database = { readyState: 0, db: { command } };
  const { entries, request } = await serve(t, database);
  for (const state of [0, 1]) {
    database.readyState = state;
    const res = await request('/api/health');
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { status: 'unavailable' });
    assert.equal(command.mock.callCount(), state);
  }
  assert.deepEqual(command.mock.calls[0].arguments, [{ ping: 1 }, { timeoutMS: 1500 }]);
  assert.doesNotMatch(JSON.stringify(entries), /private-database-url/);
  command.mock.mockImplementation(async () => ({ ok: 1 }));
  const healthy = await request('/api/health');
  assert.equal(healthy.status, 200);
  assert.deepEqual(await healthy.json(), { status: 'ready' });
});

test('warns once on startup when production may share an IP login limit', t => {
  for (const key of ['RENDER', 'NODE_ENV', 'TRUST_PROXY_HOPS']) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    delete process.env[key];
  }
  const { log, entries } = capture();
  createApp({ log });
  assert.equal(entries.length, 0);
  process.env.RENDER = 'true';
  const app = createApp({ log });
  assert.equal(app.get('trust proxy'), 0);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].level, 40);
  assert.match(entries[0].msg, /TRUST_PROXY_HOPS.*login limit/);
  process.env.TRUST_PROXY_HOPS = '1';
  createApp({ log });
  assert.equal(entries.length, 1);
});
