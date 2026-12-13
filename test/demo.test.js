const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/setup');
const AuthSession = require('../models/AuthSession');
const InterviewSession = require('../models/InterviewSession');
const Report = require('../models/Report');
const User = require('../models/User');

async function openDemo(request) {
  const response = await request('/auth/demo', { method: 'POST' });
  assert.equal(response.status, 201);
  const header = response.headers.get('set-cookie');
  assert.match(header, /HttpOnly/);
  const { user } = response.data;
  assert.equal(user.isDemo, true);
  assert.ok(new Date(user.demoExpiresAt).getTime() <= Date.now() + 30 * 60_000);
  const cookie = header.split(';')[0];
  const restored = await request('/auth/me', { cookie });
  assert.deepEqual(restored.data.user, user);
  return { cookie, user };
}

test('demo visitors have independent histories, examples, drafts and expiring sessions', async t => {
  const { request, register } = await setup(t);
  const [first, second] = await Promise.all([openDemo(request), openDemo(request)]);
  const { cookie, user } = first;
  assert.notEqual(user.id, second.user.id);
  assert.equal(await User.countDocuments(), 0);
  const personal = await register('personal');
  assert.equal((await request('/auth/demo', { cookie: personal.cookie, method: 'POST' })).status, 409);
  assert.equal((await request('/auth/me', { cookie: personal.cookie })).data.user.id, personal.user.id);
  assert.deepEqual((await request('/reports', { cookie: personal.cookie })).data.items, []);

  const progress = (await request('/interviews/progress', { cookie })).data;
  assert.equal(progress.completedInterviews, 2);
  assert.equal(progress.retries.compared, 2);
  assert.equal(progress.topics.length, 3);
  const reports = (await request('/reports', { cookie })).data.items;
  assert.equal(reports.length, 2);
  for (const { _id } of reports) {
    const report = (await request('/reports/' + _id, { cookie })).data;
    assert.equal(report.rubricFeedback.provider, 'demo');
    for (const criterion of report.rubricFeedback.criteria) {
      assert.ok(report.transcript.includes(criterion.evidence));
    }
    for (const other of [second, personal]) {
      assert.equal((await request('/reports/' + _id, { cookie: other.cookie })).status, 404);
    }
  }
  const id = progress.retries.recent[0].sessionId;
  assert.equal((await request('/interviews/history/' + id, { cookie: second.cookie })).status, 404);
  const created = await request('/interviews', { cookie, body: { topic: 'React', difficulty: 'foundation', length: 1 } });
  assert.equal(created.status, 201);
  const draft = { questionIndex: 0, revision: 0, answer: 'My private draft' };
  const path = '/interviews/' + created.data.id + '/draft';
  assert.equal((await request(path, { cookie, method: 'PATCH', body: draft })).status, 200);
  assert.equal((await request(path, { cookie: second.cookie, method: 'PATCH', body: draft })).status, 404);
  assert.equal((await request('/interviews', { cookie: second.cookie })).data.active, null);
  assert.equal((await request('/interviews', { cookie })).data.active.draft, draft.answer);

  for (const [model, count] of [[Report, 2], [InterviewSession, 3]]) {
    const indexes = await model.collection.indexes();
    assert.ok(indexes.some(index => index.key.demoExpiresAt === 1 && index.expireAfterSeconds === 0));
    assert.equal(await model.countDocuments({ userId: user.id, demoExpiresAt: new Date(user.demoExpiresAt) }), count);
  }
  await AuthSession.updateOne({ userId: user.id }, { expiresAt: new Date(0) });
  assert.equal((await request('/reports', { cookie })).status, 401);
  await request('/auth/logout', { cookie: second.cookie, method: 'POST' });
  assert.equal((await request('/auth/me', { cookie: second.cookie })).status, 401);
});

test('demo permissions are enforced server-side for every live feedback route', async t => {
  const { request } = await setup(t);
  const { cookie } = await openDemo(request);
  process.env.GROQ_API_KEY = 'test-only';
  const { latestCompleted, feedbackProvider } = (await request('/interviews', { cookie })).data;
  assert.equal(feedbackProvider, null);
  for (const path of [
    '/interviews/voice-feedback', '/interviews/video-feedback',
    '/interviews/' + latestCompleted.id + '/questions/' + latestCompleted.questions[0].key + '/feedback',
  ]) {
    const response = await request(path, { cookie, body: { isDemo: false } });
    assert.equal(response.status, 403);
    assert.match(response.data.message, /personal account/);
  }
});
