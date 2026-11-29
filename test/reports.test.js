const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const auth = require('../routes/auth');
const reports = require('../routes/reports');
const interviews = require('../routes/interviews');
const Report = require('../models/Report');

test('private reports and resumable interviews', async (t) => {
  const providerEnv = ['GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL'];
  const previous = providerEnv.map(key => [key, process.env[key]]);
  for (const key of providerEnv) delete process.env[key];
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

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
  app.use('/api/interviews', interviews);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function request(path, { token, body, method = body ? 'POST' : 'GET' } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, {
      method,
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

  await t.test('resumes the saved draft and advances each question once', async () => {
    const token = first.token;
    assert.equal((await request('/interviews')).status, 401);
    const start = () => request('/interviews', { token, body: {} });
    const starts = await Promise.all([start(), start()]);
    assert.deepEqual(starts.map(result => result.status).sort(), [200, 201]);
    assert.equal(starts[0].data.id, starts[1].data.id);
    const { id, revision, questions } = starts[0].data;
    assert.equal(questions.length, 3);

    const write = (session, action, answer, ownerToken = token) => request(`/interviews/${id}/${action}`, {
      token: ownerToken,
      method: action === 'draft' ? 'PATCH' : 'POST',
      body: { revision: session.revision, questionIndex: session.currentQuestion, answer },
    });
    const firstQuestion = { revision, currentQuestion: 0 };
    assert.equal((await write(firstQuestion, 'draft', 'Unowned', second.token)).status, 404);
    assert.equal((await write(firstQuestion, 'answers', '   ')).status, 400);
    const firstAnswer = await write(firstQuestion, 'answers', 'Use an effect with a cancellation mechanism.');
    assert.equal(firstAnswer.status, 200);
    assert.equal(firstAnswer.data.currentQuestion, 1);
    const duplicate = await write(firstQuestion, 'answers', 'Use an effect with a cancellation mechanism.');
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.data.revision, firstAnswer.data.revision);

    const draft = await write(firstAnswer.data, 'draft', 'Scope the query by the authenticated user');
    assert.equal(draft.status, 200);
    const stale = await write(firstAnswer.data, 'draft', 'A stale draft');
    assert.equal(stale.status, 409);
    assert.equal(stale.data.session.draft, draft.data.draft);

    const resumed = await request('/interviews', { token });
    assert.equal(resumed.data.active.currentQuestion, 1);
    assert.equal(resumed.data.active.draft, 'Scope the query by the authenticated user');
    assert.equal(resumed.data.active.questions[0].answer, 'Use an effect with a cancellation mechanism.');
    assert.deepEqual((await request('/interviews', { token: second.token })).data, {
      active: null,
      latestCompleted: null,
      feedbackProvider: null,
    });

    const secondAnswer = await write(resumed.data.active, 'answers', 'Scope the query by the authenticated user.');
    assert.equal(secondAnswer.status, 200);
    const completion = await write(secondAnswer.data, 'answers', 'Use a compound index on the user and date.');
    assert.equal(completion.status, 200);
    assert.equal(completion.data.status, 'completed');
    const history = await request('/interviews', { token });
    assert.equal(history.data.active, null);
    assert.deepEqual(history.data.latestCompleted.questions.map(question => question.answer), [
      'Use an effect with a cancellation mechanism.',
      'Scope the query by the authenticated user.',
      'Use a compound index on the user and date.',
    ]);
    assert.equal((await start()).status, 201);
  });

  await t.test('validates and saves private rubric feedback for the original and retry', async (t) => {
    const token = first.token;
    const { latestCompleted } = (await request('/interviews', { token })).data;
    const firstQuestion = latestCompleted.questions[0];
    const basePath = `/interviews/${latestCompleted.id}/questions/${firstQuestion.key}`;
    const originalAnswer = firstQuestion.answer;
    const retryAnswer = 'Use an effect with dependencies, handle HTTP errors and loading, and cancel the request on cleanup.';
    const retryOptions = { token, body: { answer: retryAnswer } };
    const evaluate = (attempt, ownerToken = token) => request(`${basePath}/feedback`, {
      token: ownerToken, body: { attempt },
    });

    assert.equal((await evaluate('original')).status, 503);
    assert.equal((await evaluate('retry')).status, 409);
    assert.equal((await evaluate('original', second.token)).status, 404);
    assert.equal((await request(`${basePath}/retry`, { ...retryOptions, token: second.token })).status, 404);
    assert.equal((await request(`${basePath}/retry`, retryOptions)).status, 201);
    assert.equal((await request(`${basePath}/retry`, retryOptions)).status, 200);
    assert.equal((await request(`${basePath}/retry`, { token, body: { answer: 'A different retry' } })).status, 409);

    process.env.ANTHROPIC_API_KEY = 'test-only-key';
    process.env.ANTHROPIC_MODEL = 'claude-haiku-4-5';
    const actualFetch = globalThis.fetch;
    let providerCalls = 0;
    let allowResponse;
    let markProviderEntered;
    const providerEntered = new Promise(resolve => { markProviderEntered = resolve; });
    const releaseProvider = new Promise(resolve => { allowResponse = resolve; });
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url !== 'https://api.anthropic.com/v1/messages') return actualFetch(url, options);
      const call = ++providerCalls;
      assert.equal(options.headers.Authorization, 'Bearer test-only-key');
      const input = JSON.parse(options.body);
      assert.equal(input.output_config.format.type, 'json_schema');
      const { rubric, candidateAnswer } = JSON.parse(input.messages[0].content);
      if (call === 2) {
        markProviderEntered();
        await releaseProvider;
      }
      const criteria = Object.fromEntries(rubric.map(({ key }) => [key, {
        score: candidateAnswer === retryAnswer ? 4 : 2,
        evidence: call === 1 ? 'This never appeared in the answer' : candidateAnswer,
        explanation: 'Assess the explanation against this criterion.',
      }]));
      const result = { criteria, missingConcept: 'Explain how you detect an HTTP error.', nextStep: 'Show a check of the response status.' };
      return Response.json({
        stop_reason: 'end_turn',
        model: 'claude-haiku-4-5-20251001',
        content: [{ type: 'text', text: JSON.stringify(result) }],
      });
    });

    assert.equal((await evaluate('original')).status, 502);
    assert.equal((await request('/interviews', { token })).data.latestCompleted.questions[0].feedback, undefined);
    const inProgress = evaluate('original');
    await Promise.race([providerEntered, inProgress.then(() => assert.fail('The provider was not called.'))]);
    try {
      assert.equal((await evaluate('original')).status, 409);
    } finally {
      allowResponse();
    }
    const evaluated = await inProgress;
    assert.equal(evaluated.status, 200);
    assert.equal(evaluated.data.feedback.total, 6);
    assert.equal(evaluated.data.feedback.provider, 'anthropic');
    assert.equal(evaluated.data.feedback.criteria[0].evidence, originalAnswer);
    assert.equal((await evaluate('original')).status, 200);
    assert.equal(providerCalls, 2);

    const compared = await evaluate('retry');
    assert.equal(compared.status, 200);
    assert.equal(compared.data.retry.feedback.total, 12);
    assert.equal(compared.data.retry.feedback.criteria[0].evidence, retryAnswer);
    assert.equal(compared.data.retry.feedback.model, compared.data.feedback.model);
    const saved = (await request('/interviews', { token })).data.latestCompleted.questions[0];
    assert.equal(saved.answer, originalAnswer);
    assert.equal(saved.retry.answer, retryAnswer);
    assert.equal(saved.feedback.total, 6);
    assert.equal(saved.retry.feedback.total, 12);
    assert.equal(saved.feedbackLease, undefined);
    assert.equal(saved.retry.feedbackLease, undefined);
    assert.equal(providerCalls, 3);
  });

  await t.test('prefers Groq and preserves the answer when the free plan is rate limited', async (t) => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const token = first.token;
    const { latestCompleted, feedbackProvider } = (await request('/interviews', { token })).data;
    assert.equal(feedbackProvider, 'groq');
    const question = latestCompleted.questions[1];
    const path = `/interviews/${latestCompleted.id}/questions/${question.key}/feedback`;
    const actualFetch = globalThis.fetch;
    let providerCalls = 0;

    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.notEqual(url, 'https://api.anthropic.com/v1/messages');
      if (url !== 'https://api.groq.com/openai/v1/chat/completions') return actualFetch(url, options);
      const input = JSON.parse(options.body);
      assert.equal(options.headers.Authorization, 'Bearer test-groq-key');
      assert.equal(input.model, 'openai/gpt-oss-20b');
      assert.equal(input.response_format.json_schema.strict, true);
      const { rubric, candidateAnswer } = JSON.parse(input.messages[1].content);
      assert.equal(candidateAnswer, question.answer);
      if (++providerCalls === 1) return Response.json({}, { status: 429 });

      const criteria = Object.fromEntries(rubric.map(({ key }) => [key, {
        score: 2, evidence: candidateAnswer, explanation: 'The answer addresses part of this criterion.',
      }]));
      return Response.json({
        model: 'openai/gpt-oss-20b',
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({ criteria, missingConcept: '', nextStep: 'Explain which status codes to return.' }),
          },
        }],
      });
    });

    const options = { token, body: { attempt: 'original' } };
    const rateLimited = await request(path, options);
    assert.equal(rateLimited.status, 503);
    assert.match(rateLimited.data.message, /usage limit was reached/);
    const evaluated = await request(path, options);
    assert.equal(evaluated.status, 200);
    assert.equal(evaluated.data.feedback.provider, 'groq');
    assert.equal(evaluated.data.feedback.total, 6);
    assert.equal(evaluated.data.feedback.missingConcept, '');
    assert.equal(evaluated.data.answer, question.answer);
    assert.equal((await request(path, options)).status, 200);
    assert.equal(providerCalls, 2);
  });
});
