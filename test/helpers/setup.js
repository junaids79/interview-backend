const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const mongoose = require('mongoose');
const pino = require('pino');
const { createApp } = require('../../app');
const { initModels } = require('../../db');

async function setup(t) {
  const envKeys = ['GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'JWT_SECRET', 'FRONTEND_ORIGINS'];
  const previous = envKeys.map(key => [key, process.env[key]]);
  for (const key of envKeys) delete process.env[key];
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const mongoUri = process.env.REPORT_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017';
  const mongo = new URL(mongoUri);
  assert.ok(mongo.protocol === 'mongodb:' && ['127.0.0.1', 'localhost', '[::1]'].includes(mongo.hostname),
    'Integration tests require a loopback MongoDB address.');
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  const databaseName = 'interview_test_' + randomUUID().replaceAll('-', '');
  await mongoose.connect(mongoUri, { dbName: databaseName, serverSelectionTimeoutMS: 3000 });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      if (mongoose.connection.name === databaseName) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  await initModels();
  server = createApp({ log: pino({ level: 'silent' }) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';

  async function request(path, { cookie, body, raw, headers = {}, method = body === undefined && raw === undefined ? 'GET' : 'POST' } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...((body !== undefined || raw !== undefined) && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    return { status: response.status, data: await response.json(), headers: response.headers };
  }

  async function register(name) {
    const response = await request('/auth/register', {
      body: { name, email: name + '@example.test', password: randomUUID() },
    });
    assert.equal(response.status, 201);
    return { ...response.data, cookie: response.headers.get('set-cookie').split(';')[0] };
  }

  return { register, request };
}

module.exports = { setup };
