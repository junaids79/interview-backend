const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup } = require('./helpers/setup');
const InterviewSession = require('../models/InterviewSession');

test('resumable interviews, scoring and progress', async t => {
  const { register, request } = await setup(t);
  const first = await register('first');
  const second = await register('second');

  await t.test('resumes the saved draft and advances each question once', async () => {
    const cookie = first.cookie;
    assert.equal((await request('/interviews')).status, 401);
    const start = () => request('/interviews', { cookie, body: {} });
    const starts = await Promise.all([start(), start()]);
    assert.deepEqual(starts.map(result => result.status).sort(), [200, 201]);
    assert.equal(starts[0].data.id, starts[1].data.id);
    const { id, revision, questions } = starts[0].data;
    assert.equal(questions.length, 3);

    const write = (session, action, answer, ownerToken = cookie) => request(`/interviews/${id}/${action}`, {
      cookie: ownerToken,
      method: action === 'draft' ? 'PATCH' : 'POST',
      body: { revision: session.revision, questionIndex: session.currentQuestion, answer },
    });
    const firstQuestion = { revision, currentQuestion: 0 };
    assert.equal((await write(firstQuestion, 'draft', 'Unowned', second.cookie)).status, 404);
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

    const resumed = await request('/interviews', { cookie });
    assert.equal(resumed.data.active.currentQuestion, 1);
    assert.equal(resumed.data.active.draft, 'Scope the query by the authenticated user');
    assert.equal(resumed.data.active.questions[0].answer, 'Use an effect with a cancellation mechanism.');
    assert.deepEqual((await request('/interviews', { cookie: second.cookie })).data, {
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
    const history = await request('/interviews', { cookie });
    assert.equal(history.data.active, null);
    assert.deepEqual(history.data.latestCompleted.questions.map(question => question.answer), [
      'Use an effect with a cancellation mechanism.',
      'Scope the query by the authenticated user.',
      'Use a compound index on the user and date.',
    ]);
    assert.equal((await start()).status, 201);
  });

  await t.test('validates and saves private rubric feedback for the original and retry', async (t) => {
    const cookie = first.cookie;
    const { latestCompleted } = (await request('/interviews', { cookie })).data;
    const firstQuestion = latestCompleted.questions[0];
    const basePath = `/interviews/${latestCompleted.id}/questions/${firstQuestion.key}`;
    const originalAnswer = firstQuestion.answer;
    const retryAnswer = 'Use an effect with dependencies, handle HTTP errors and loading, and cancel the request on cleanup.';
    const retryOptions = { cookie, body: { answer: retryAnswer } };
    const evaluate = (attempt, ownerToken = cookie) => request(`${basePath}/feedback`, {
      cookie: ownerToken, body: { attempt },
    });

    assert.equal((await evaluate('original')).status, 503);
    assert.equal((await evaluate('retry')).status, 409);
    assert.equal((await evaluate('original', second.cookie)).status, 404);
    assert.equal((await request(`${basePath}/retry`, { ...retryOptions, cookie: second.cookie })).status, 404);
    assert.equal((await request(`${basePath}/retry`, retryOptions)).status, 201);
    assert.equal((await request(`${basePath}/retry`, retryOptions)).status, 200);
    assert.equal((await request(`${basePath}/retry`, { cookie, body: { answer: 'A different retry' } })).status, 409);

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
      assert.equal(options.headers['x-api-key'], 'test-only-key');
      assert.equal(options.headers['anthropic-version'], '2026-10-21');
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
    const saved = (await request('/interviews', { cookie })).data.latestCompleted.questions[0];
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
    const cookie = first.cookie;
    const { latestCompleted, feedbackProvider } = (await request('/interviews', { cookie })).data;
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

    const options = { cookie, body: { attempt: 'original' } };
    const rateLimited = await request(path, options);
    assert.equal(rateLimited.status, 503);
    assert.match(rateLimited.data.message, /reached its usage limit/);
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
    const cookie = first.cookie;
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
    assert.equal((await request(path, { cookie, body: { ...body, frames: ['image data'] } })).status, 400);
    assert.equal((await request(path, { cookie, body: { ...body, transcript: '  ' } })).status, 400);
    assert.equal((await request(path, { cookie, body: { ...body, mode: 'unknown' } })).status, 400);
    assert.equal(providerCalls, 0);
    assert.equal((await request(path, { cookie, body })).status, 503);
    const result = await request(path, { cookie, body });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.data.feedback.rubricVersion, 'video-answer-v1');
    assert.equal(result.data.feedback.total, 9);
    assert.equal(providerCalls, 2);
  });

  await t.test('pages private completed interviews and reopens saved attempts from history', async () => {
    const cookie = first.cookie;
    const otherToken = second.cookie;
    const { active, latestCompleted } = (await request('/interviews', { cookie })).data;
    const detailPath = `/interviews/history/${latestCompleted.id}`;

    assert.equal((await request('/interviews/history')).status, 401);
    assert.equal((await request(detailPath)).status, 401);
    assert.equal((await request(detailPath, { cookie: otherToken })).status, 404);
    assert.equal((await request(`/interviews/history/${active.id}`, { cookie })).status, 404);
    assert.equal((await request('/interviews/history/invalid', { cookie })).status, 404);
    assert.equal((await request('/interviews/history?cursor=invalid', { cookie })).status, 400);
    assert.equal((await request('/interviews/history?limit=51', { cookie })).status, 400);
    assert.deepEqual((await request('/interviews/history', { cookie: otherToken })).data, { items: [], nextCursor: null });

    async function complete(session, ownerToken) {
      for (const { topic } of session.questions) {
        const answer = await request(`/interviews/${session.id}/answers`, {
          cookie: ownerToken,
          body: { questionIndex: session.currentQuestion, revision: session.revision, answer: `Another answer about ${topic}.` },
        });
        assert.equal(answer.status, 200);
        session = answer.data;
      }
      assert.equal(session.status, 'completed');
      return session;
    }

    const newer = await complete(active, cookie);
    const otherStart = await request('/interviews', { cookie: otherToken, body: {} });
    assert.equal(otherStart.status, 201);
    const other = await complete(otherStart.data, otherToken);

    // Equal completion times exercise the ID tie-breaker across pages.
    const completedAt = new Date(newer.completedAt);
    await InterviewSession.updateOne({ _id: latestCompleted.id }, { $set: { completedAt } });
    const page = await request('/interviews/history?limit=1', { cookie });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.deepEqual(page.data.items, [{
      id: newer.id, completedAt: newer.completedAt, topics: ['React', 'Express', 'MongoDB'], attemptCount: 3, scoredAttempts: 0,
    }]);
    assert.ok(page.data.nextCursor);

    const older = await request(`/interviews/history?${new URLSearchParams({ limit: '1', cursor: page.data.nextCursor })}`, { cookie });
    assert.equal(older.status, 200);
    assert.deepEqual(older.data, {
      items: [{ id: latestCompleted.id, completedAt: newer.completedAt, topics: ['React', 'Express', 'MongoDB'], attemptCount: 4, scoredAttempts: 3 }],
      nextCursor: null,
    });
    assert.deepEqual((await request('/interviews/history', { cookie: otherToken })).data.items.map(item => item.id), [other.id]);

    const reopened = await request(detailPath, { cookie });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.headers.get('cache-control'), 'no-store');
    assert.deepEqual(reopened.data.session.questions, latestCompleted.questions);
    assert.equal((await request('/interviews', { cookie })).data.latestCompleted.id, newer.id);
  });

  await t.test('configures sessions and retains the selected questions and rubric', async (t) => {
    const { cookie } = await register('configurable');
    const settings = { topic: 'React', difficulty: 'foundation', length: 2 };
    const start = body => request('/interviews', { cookie, body });
    assert.equal((await request('/interviews/options')).status, 401);
    assert.deepEqual((await request('/interviews/options', { cookie })).data.lengths, [1, 2, 3]);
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
      cookie, method: action === 'draft' ? 'PATCH' : 'POST', body: { answer, questionIndex, revision: session.revision },
    });
    assert.equal((await write(created.data, 'Out of range', 'draft', 2)).status, 400);
    assert.equal((await write(created.data, 'Out of range', 'answers', 2)).status, 400);
    const draft = await write(created.data, 'Saved text', 'draft');
    assert.equal(draft.status, 200);
    assert.equal((await request('/interviews', { cookie })).data.active.draft, 'Saved text');
    const firstAnswer = await write(draft.data, 'First configurable answer');
    assert.equal(firstAnswer.data.status, 'in-progress');
    const completed = await write(firstAnswer.data, 'Second configurable answer');
    assert.equal(completed.data.status, 'completed');
    assert.equal((await write(firstAnswer.data, 'Second configurable answer')).status, 200);
    const reopened = (await request(`/interviews/history/${id}`, { cookie })).data.session;
    assert.deepEqual(reopened, completed.data);
    assert.deepEqual((await request('/interviews/history', { cookie })).data.items[0].topics, ['React']);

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
      const feedback = await request(`/interviews/${id}/questions/${questions[0].key}/feedback`, { cookie, body: { attempt: 'original' } });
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
    const cookie = first.cookie;
    const { cookie: emptyToken } = await register('empty-progress');
    assert.equal((await request(path)).status, 401);
    assert.deepEqual((await request(path, { cookie: emptyToken })).data, {
      completedInterviews: 0, topics: [], voiceModes: [], retries: { compared: 0, improved: 0, recent: [] },
    });

    const { items } = (await request('/interviews/history', { cookie })).data;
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
    assert.equal((await request('/interviews', { cookie, body: {} })).status, 201);

    const progress = await request(path, { cookie });
    assert.equal(progress.status, 200);
    assert.equal(progress.headers.get('cache-control'), 'no-store');
    const point = (id, score) => ({
      id, scoredAt: score.scoredAt.toISOString(), total: score.total, maximum: score.maximum,
    });
    const newerScore = point(newerId, feedback);
    assert.deepEqual(progress.data, {
      completedInterviews: 2,
      topics: [
        { topic: 'Express', answered: 2, recentScores: [point(olderId, saved.questions[1].feedback), newerScore] },
        { topic: 'MongoDB', answered: 2, recentScores: [newerScore] },
        { topic: 'React', answered: 2, recentScores: [newerScore, point(olderId, feedback)] },
      ],
      voiceModes: [],
      retries: { compared: 1, improved: 1, recent: [{
        sessionId: olderId, questionKey: key, topic: 'React', original: 6, retry: 12, maximum: 12,
        change: 6, scoredAt: retry.feedback.scoredAt.toISOString(),
      }] },
    });
    const other = (await request(path, { cookie: second.cookie })).data;
    assert.equal(other.completedInterviews, 1);
    assert.ok(other.topics.every(group => group.answered === 1 && group.recentScores.length === 0));
  });
});
