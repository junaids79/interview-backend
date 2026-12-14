const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Types } = require('mongoose');
const Report = require('../models/Report');
const { setup } = require('./helpers/setup');

test('voice reports contain only validated AI scores and remain private', async t => {
  const { register, request } = await setup(t);
  const first = await register('first');
  const second = await register('second');
  const cookie = first.cookie;
  assert.equal((await request('/reports')).status, 401);

  const question = (await request('/interviews/practice-question?mode=technical', { cookie })).data;
  assert.ok(question.key);
  assert.ok(question.prompt);
  assert.equal((await request('/interviews/practice-question?mode=other', { cookie })).status, 400);
  const body = { questionKey: question.key, transcript: 'React’s state uses  immutable updates.', submissionId: randomUUID() };
  const path = '/interviews/voice-feedback';
  assert.equal((await request(path, { cookie, body: { ...body, scores: { overall: 10 } } })).status, 400);
  assert.equal((await request(path, { cookie, body })).status, 503);
  assert.equal(await Report.countDocuments(), 0);

  process.env.GROQ_API_KEY = 'mock-only';
  const actualFetch = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== 'https://api.groq.com/openai/v1/chat/completions') return actualFetch(url, options);
    calls++;
    const { question: prompt, rubric } = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.equal(prompt, question.prompt);
    const evidence = calls === 1 ? 'Fabricated excerpt' : "React's state uses immutable updates.";
    const criteria = Object.fromEntries(rubric.map(({ key }) => [key, { score: 3, evidence, explanation: 'Describes the approach clearly.' }]));
    return Promise.resolve(Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ criteria, missingConcept: '', nextStep: 'Give an example.' }) } }],
    }));
  });

  const response = await request(path, { cookie, body });
  assert.equal(response.status, 201);
  assert.equal(response.data.report.scores.overall, 7.5);
  assert.equal(response.data.report.rubricFeedback.provider, 'groq');
  assert.equal(calls, 2);
  assert.equal((await request(path, { cookie, body })).data.id, response.data.id);
  assert.equal(calls, 2);
  assert.equal((await request(path, { cookie, body: { ...body, transcript: 'A different answer.' } })).status, 409);
  assert.equal((await request('/reports/' + response.data.id, { cookie: second.cookie })).status, 404);
  assert.equal((await request('/reports', { cookie })).data.items.length, 1);
  assert.equal((await request('/reports', { cookie: second.cookie })).data.items.length, 0);
  assert.equal((await request('/reports', { cookie, body: { scores: { overall: 10 } } })).status, 404);
  const progress = await request('/interviews/progress', { cookie });
  assert.deepEqual(progress.data.voiceModes, [{
    topic: 'technical', answered: 1,
    recentScores: [{ id: response.data.id, total: 7.5, maximum: 10, scoredAt: response.data.report.rubricFeedback.scoredAt }],
  }]);
  assert.deepEqual((await request('/interviews/progress', { cookie: second.cookie })).data.voiceModes, []);
});

test('progress caps each mode independently and counts legacy reports without plotting them', async t => {
  const { register, request } = await setup(t);
  const { user, cookie } = await register('chart-history');
  const base = { userId: new Types.ObjectId(user.id), sessionMode: 'technical', scores: { overall: 9 } };
  const rows = Array.from({ length: 22 }, (_, i) => ({
    ...base, rubricFeedback: { scoredAt: new Date(Date.UTC(2026, 0, i + 1)) },
  }));
  const inserted = await Report.collection.insertMany([
    ...rows, base, { ...rows[0], sessionMode: 'behavioral', scores: { overall: 0 } },
  ]);
  const { data } = await request('/interviews/progress', { cookie });
  const [technical, behavioral] = data.voiceModes;
  assert.equal(technical.answered, 23);
  assert.deepEqual(technical.recentScores.map(point => point.id),
    rows.slice(2).map((_, i) => inserted.insertedIds[i + 2].toString()).reverse());
  assert.equal(behavioral.topic, 'behavioral');
  assert.equal(behavioral.recentScores[0].total, 0);
});

test('report pagination keeps legacy reports readable and excludes other users', async t => {
  const { register, request } = await setup(t);
  const first = await register('first');
  const second = await register('second');
  const sameDate = new Date('2025-01-01');
  const base = { question: 'Legacy question', transcript: 'Earlier answer', sessionMode: 'technical', createdAt: sameDate, scores: { overall: 7 } };
  const legacy = await Report.collection.insertOne({ ...base, userId: new Types.ObjectId(first.user.id), strengths: 'Clear example · Specific result' });
  await Report.create({ ...base, userId: first.user.id, question: 'Second answer' });
  await Report.create({ ...base, userId: second.user.id, question: 'Private answer' });
  const { cookie } = first;
  assert.equal((await request('/reports?cursor=invalid', { cookie })).status, 400);
  const firstPage = await request('/reports?limit=1', { cookie });
  assert.equal(firstPage.headers.get('cache-control'), 'no-store');
  assert.equal(firstPage.data.items.length, 1);
  assert.equal(firstPage.data.items[0].transcript, undefined);
  const nextPage = await request('/reports?limit=1&cursor=' + encodeURIComponent(firstPage.data.nextCursor), { cookie });
  assert.equal(nextPage.data.items.length, 1);
  assert.equal(nextPage.data.items[0]._id, legacy.insertedId.toString());
  assert.equal(nextPage.data.nextCursor, null);
  const detail = await request('/reports/' + legacy.insertedId, { cookie });
  assert.deepEqual(detail.data.strengths, ['Clear example', 'Specific result']);
  assert.equal(detail.data.userId, undefined);
});
