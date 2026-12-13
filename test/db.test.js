const { test } = require('node:test');
const assert = require('node:assert/strict');
const { connectionHint } = require('../db');

const uri = 'mongodb+srv://user:secret@example.mongodb.net/';

test('Atlas diagnostics identify the nested TLS failure without exposing the URI', () => {
  const error = {
    name: 'MongooseServerSelectionError',
    message: 'Connection to ' + uri + ' failed',
    reason: { servers: new Map([
      ['first', { error: null }],
      ['second', { error: { cause: { code: 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR' } } }],
    ]) },
  };
  const hint = connectionHint(error, uri);
  assert.match(hint, /TLS handshake failed/);
  assert.match(hint, /IP Access List/);
  assert.doesNotMatch(hint, /secret|example\.mongodb\.net/);
});

test('DNS and authentication failures give distinct next steps', () => {
  assert.match(connectionHint({ syscall: 'querySrv', code: 'ECONNREFUSED' }, uri), /DNS/);
  assert.match(connectionHint({ code: 18 }, uri), /authentication failed/);
  assert.match(connectionHint({ code: 8000, message: 'bad auth' }, uri), /authentication failed/);
  assert.match(connectionHint({ name: 'MongoParseError' }, uri), /parse MONGO_URI/);
});

test('local connection errors and unrelated startup failures do not blame Atlas', () => {
  const error = { name: 'MongooseServerSelectionError' };
  assert.match(connectionHint(error, 'mongodb://127.0.0.1:27018/dev'), /MongoDB is running/);
  assert.equal(connectionHint(new Error('unrelated'), uri), null);
});
