const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const auth = require('../routes/auth');
const reports = require('../routes/reports');
const Report = require('../models/Report');

test('reports are private and repeated submissions save once', async (t) => {
  const mongoUri = process.env.REPORT_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017';
  const address = new URL(mongoUri);
  assert.ok(
    address.protocol === 'mongodb:' && ['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname),
    'The report integration test requires a loopback MongoDB address.',
  );

  process.env.JWT_SECRET = randomUUID();
  const databaseName = `interview_reports_test_${randomUUID().replaceAll('-', '')}`;
  await mongoose.connect(mongoUri, {
    dbName: databaseName,
    serverSelectionTimeoutMS: 3000,
  });
  t.after(async () => {
    try {
      if (mongoose.connection.name === databaseName) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  assert.equal(mongoose.connection.name, databaseName);

  const app = express();
  app.use(express.json());
  app.use('/api/auth', auth);
  app.use('/api/reports', reports);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function request(path, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body && JSON.stringify(body),
    });
    return { status: response.status, data: await response.json(), headers: response.headers };
  }

  async function register(name) {
    const response = await request('/auth/register', {
      body: { name, email: `${name}@example.test`, password: randomUUID() },
    });
    assert.equal(response.status, 201);
    return response.data;
  }

  const first = await register('first');
  const second = await register('second');
  const legacy = await Report.collection.insertOne({
    question: 'Legacy question',
    transcript: 'Legacy answer',
    sessionMode: 'technical',
    createdAt: new Date(),
  });
  const report = {
    userId: second.user.id,
    submissionId: randomUUID(),
    sessionMode: 'technical',
    question: 'How do React hooks work?',
    transcript: 'Hooks let function components use state and effects.',
    scores: { overall: 7 },
  };

  assert.equal((await request('/reports')).status, 401);
  assert.equal((await request('/reports', { body: report })).status, 401);

  const firstSubmission = { token: first.token, body: report };
  const writes = await Promise.all([
    request('/reports', firstSubmission),
    request('/reports', firstSubmission),
  ]);
  assert.deepEqual(writes.map(({ status }) => status).sort(), [200, 201]);
  assert.equal(writes[0].data.id, writes[1].data.id);
  const firstId = writes[0].data.id;

  const otherWrite = await request('/reports', {
    token: second.token,
    body: { ...report, question: 'What is a REST API?' },
  });
  assert.equal(otherWrite.status, 201);
  assert.notEqual(otherWrite.data.id, firstId);

  const firstList = await request('/reports', { token: first.token });
  assert.equal(firstList.status, 200);
  assert.equal(firstList.headers.get('cache-control'), 'no-store');
  assert.deepEqual(firstList.data.map(item => item._id), [firstId]);
  assert.equal(firstList.data[0].transcript, undefined);

  const secondList = await request('/reports', { token: second.token });
  assert.deepEqual(secondList.data.map(item => item._id), [otherWrite.data.id]);

  const detail = await request(`/reports/${firstId}`, { token: first.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.transcript, report.transcript);
  assert.equal(detail.data.scores.overall, 7);
  assert.equal((await request(`/reports/${firstId}`)).status, 401);
  assert.equal((await request(`/reports/${firstId}`, { token: second.token })).status, 404);
  assert.equal((await request(`/reports/${legacy.insertedId}`, { token: first.token })).status, 404);
});
