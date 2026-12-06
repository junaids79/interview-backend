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
const InterviewSession = require('../models/InterviewSession');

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
    await InterviewSession.updateOne({ _id: id }, { $unset: {
      'questions.$[].rubric': '', 'questions.$[].rubricVersion': '', 'questions.$[].difficulty': '',
    } });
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

  await t.test('reviews only text for video feedback and rejects media fields', async (t) => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const token = first.token;
    const path = '/interviews/video-feedback';
    const transcript = 'I asked both teammates to explain their priorities and proposed a shared deadline.';
    const body = { question: 'Tell me about a conflict on your team.', transcript, mode: 'behavioral' };
    const actualFetch = globalThis.fetch;
    let providerCalls = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url !== 'https://api.groq.com/openai/v1/chat/completions') return actualFetch(url, options);
      const provider = JSON.parse(options.body);
      const input = JSON.parse(provider.messages[1].content);
      assert.deepEqual(Object.keys(input), ['question', 'rubric', 'candidateAnswer']);
      assert.equal(input.question, body.question);
      assert.equal(input.candidateAnswer, transcript);
      assert.match(input.rubric.find(criterion => criterion.key === 'substance').guide, /personally did/);
      if (++providerCalls === 1) return Response.json({}, { status: 429 });

      const criteria = Object.fromEntries(input.rubric.map(({ key }) => [key, {
        score: 3, evidence: 'I asked both teammates to explain their priorities', explanation: 'The answer identifies the action the candidate took.',
      }]));
      return Response.json({ choices: [{ finish_reason: 'stop', message: {
        content: JSON.stringify({ criteria, missingConcept: '', nextStep: 'Describe the outcome of the agreement.' }),
      } }] });
    });

    assert.equal((await request(path, { body })).status, 401);
    assert.equal((await request(path, { token, body: { ...body, frames: ['image data'] } })).status, 400);
    assert.equal((await request(path, { token, body: { ...body, transcript: '  ' } })).status, 400);
    assert.equal((await request(path, { token, body: { ...body, mode: 'unknown' } })).status, 400);
    assert.equal(providerCalls, 0);
    assert.equal((await request(path, { token, body })).status, 503);
    const result = await request(path, { token, body });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.data.feedback.rubricVersion, 'video-answer-v1');
    assert.equal(result.data.feedback.total, 9);
    assert.equal(providerCalls, 2);
  });

  await t.test('pages private completed interviews and reopens saved attempts from history', async () => {
    const token = first.token;
    const otherToken = second.token;
    const { active, latestCompleted } = (await request('/interviews', { token })).data;
    const detailPath = `/interviews/history/${latestCompleted.id}`;

    assert.equal((await request('/interviews/history')).status, 401);
    assert.equal((await request(detailPath)).status, 401);
    assert.equal((await request(detailPath, { token: otherToken })).status, 404);
    assert.equal((await request(`/interviews/history/${active.id}`, { token })).status, 404);
    assert.equal((await request('/interviews/history/invalid', { token })).status, 404);
    assert.equal((await request('/interviews/history?cursor=invalid', { token })).status, 400);
    assert.equal((await request('/interviews/history?limit=51', { token })).status, 400);
    assert.deepEqual((await request('/interviews/history', { token: otherToken })).data, { items: [], nextCursor: null });

    async function complete(session, ownerToken) {
      for (const { topic } of session.questions) {
        const answer = await request(`/interviews/${session.id}/answers`, {
          token: ownerToken,
          body: { questionIndex: session.currentQuestion, revision: session.revision, answer: `Another answer about ${topic}.` },
        });
        assert.equal(answer.status, 200);
        session = answer.data;
      }
      assert.equal(session.status, 'completed');
      return session;
    }

    const newer = await complete(active, token);
    const otherStart = await request('/interviews', { token: otherToken, body: {} });
    assert.equal(otherStart.status, 201);
    const other = await complete(otherStart.data, otherToken);

    // Equal completion times exercise the ID tie-breaker across pages.
    const completedAt = new Date(newer.completedAt);
    await InterviewSession.updateOne({ _id: latestCompleted.id }, { $set: { completedAt } });
    const page = await request('/interviews/history?limit=1', { token });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.deepEqual(page.data.items, [{
      id: newer.id, completedAt: newer.completedAt, topics: ['React', 'Express', 'MongoDB'], attemptCount: 3, scoredAttempts: 0,
    }]);
    assert.ok(page.data.nextCursor);

    const older = await request(`/interviews/history?${new URLSearchParams({ limit: '1', cursor: page.data.nextCursor })}`, { token });
    assert.equal(older.status, 200);
    assert.deepEqual(older.data, {
      items: [{ id: latestCompleted.id, completedAt: newer.completedAt, topics: ['React', 'Express', 'MongoDB'], attemptCount: 4, scoredAttempts: 3 }],
      nextCursor: null,
    });
    assert.deepEqual((await request('/interviews/history', { token: otherToken })).data.items.map(item => item.id), [other.id]);

    const reopened = await request(detailPath, { token });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.headers.get('cache-control'), 'no-store');
    assert.deepEqual(reopened.data.session.questions, latestCompleted.questions);
    assert.equal((await request('/interviews', { token })).data.latestCompleted.id, newer.id);
  });

  await t.test('configures sessions and retains the selected questions and rubric', async (t) => {
    const { token } = await register('configurable');
    const settings = { topic: 'React', difficulty: 'foundation', length: 2 };
    const start = body => request('/interviews', { token, body });
    assert.equal((await request('/interviews/options')).status, 401);
    assert.deepEqual((await request('/interviews/options', { token })).data.lengths, [1, 2, 3]);
    assert.equal((await start({ ...settings, length: '2' })).status, 400);
    assert.equal((await start({ ...settings, topic: 'unknown' })).status, 400);
    assert.equal((await start({ ...settings, difficulty: 'expert' })).status, 400);
    assert.equal((await start({ ...settings, questions: [] })).status, 400);

    const created = await start(settings);
    assert.equal(created.status, 201);
    const { id, questions } = created.data;
    assert.deepEqual(created.data.settings, settings);
    assert.equal(questions.length, 2);
    assert.equal(new Set(questions.map(question => question.key)).size, 2);
    assert.ok(questions.every(question => question.topic === 'React' && question.difficulty === 'foundation' && !question.rubric));
    const restarted = await start({ topic: 'MongoDB', difficulty: 'intermediate', length: 1 });
    assert.equal(restarted.status, 200);
    assert.deepEqual(restarted.data, created.data);

    const write = (session, answer, action = 'answers', questionIndex = session.currentQuestion) => request(`/interviews/${session.id}/${action}`, {
      token, method: action === 'draft' ? 'PATCH' : 'POST', body: { answer, questionIndex, revision: session.revision },
    });
    assert.equal((await write(created.data, 'Out of range', 'draft', 2)).status, 400);
    assert.equal((await write(created.data, 'Out of range', 'answers', 2)).status, 400);
    const draft = await write(created.data, 'Saved text', 'draft');
    assert.equal(draft.status, 200);
    assert.equal((await request('/interviews', { token })).data.active.draft, 'Saved text');
    const firstAnswer = await write(draft.data, 'First configurable answer');
    assert.equal(firstAnswer.data.status, 'in-progress');
    const completed = await write(firstAnswer.data, 'Second configurable answer');
    assert.equal(completed.data.status, 'completed');
    assert.equal((await write(firstAnswer.data, 'Second configurable answer')).status, 200);
    const reopened = (await request(`/interviews/history/${id}`, { token })).data.session;
    assert.deepEqual(reopened, completed.data);
    assert.deepEqual((await request('/interviews/history', { token })).data.items[0].topics, ['React']);

    const saved = await InterviewSession.findById(id).lean();
    assert.equal(saved.questions[0].rubric.length, 3);
    const actualFetch = globalThis.fetch;
    await t.test('grades against the saved rubric snapshot', async (t) => {
      let received;
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url !== 'https://api.groq.com/openai/v1/chat/completions') return actualFetch(url, options);
        received = JSON.parse(JSON.parse(options.body).messages[1].content);
        const criteria = Object.fromEntries(received.rubric.map(({ key }) => [key, {
          score: 2, evidence: received.candidateAnswer, explanation: 'This answer partially covers the criterion.',
        }]));
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          criteria, missingConcept: '', nextStep: 'Use a more specific example.',
        }) } }] });
      });
      const feedback = await request(`/interviews/${id}/questions/${questions[0].key}/feedback`, { token, body: { attempt: 'original' } });
      assert.equal(feedback.status, 200);
      assert.deepEqual(received.rubric, saved.questions[0].rubric);
      assert.equal(received.question, questions[0].prompt);
    });

    const single = await start({ topic: 'MongoDB', difficulty: 'intermediate', length: 1 });
    assert.equal(single.status, 201);
    assert.equal(single.data.questions[0].topic, 'MongoDB');
    assert.equal((await write(single.data, 'One answer')).data.status, 'completed');
    const mixed = await start({ topic: 'mixed', difficulty: 'foundation', length: 3 });
    assert.deepEqual(mixed.data.questions.map(question => question.topic).sort(), ['Express', 'MongoDB', 'React']);
  });

  await t.test('aggregates owner-scoped progress and comparable scored retries', async () => {
    const path = '/interviews/progress';
    const token = first.token;
    const { token: emptyToken } = await register('empty-progress');
    assert.equal((await request(path)).status, 401);
    assert.deepEqual((await request(path, { token: emptyToken })).data, {
      completedInterviews: 0, topics: [], retries: { compared: 0, improved: 0, recent: [] },
    });

    const { items } = (await request('/interviews/history', { token })).data;
    const olderId = items.at(-1).id;
    const newerId = items[0].id;
    const saved = await InterviewSession.findById(olderId).lean();
    const { key, feedback, retry } = saved.questions[0];
    await InterviewSession.updateOne({ _id: olderId }, { $unset: { 'questions.0.feedback.provider': '' } });
    await InterviewSession.updateOne({ _id: newerId }, { $set: {
      'questions.0.feedback': feedback, 'questions.0.retry': { ...retry, feedback: { ...retry.feedback, model: 'different-model' } },
      'questions.1.feedback': feedback, 'questions.1.retry': { ...retry, feedback: { ...retry.feedback, provider: 'groq' } },
      'questions.2.feedback': feedback, 'questions.2.retry': { ...retry, feedback: { ...retry.feedback, rubricVersion: 'different-rubric' } },
    } });
    assert.equal((await request('/interviews', { token, body: {} })).status, 201);

    const progress = await request(path, { token });
    assert.equal(progress.status, 200);
    assert.equal(progress.headers.get('cache-control'), 'no-store');
    assert.deepEqual(progress.data, {
      completedInterviews: 2,
      topics: ['Express', 'MongoDB', 'React'].map(topic => ({ topic, answered: 2 })),
      retries: { compared: 1, improved: 1, recent: [{
        sessionId: olderId, questionKey: key, topic: 'React', original: 6, retry: 12, maximum: 12,
        change: 6, scoredAt: retry.feedback.scoredAt.toISOString(),
      }] },
    });
    assert.equal((await request(path, { token: second.token })).data.completedInterviews, 1);
  });
});
