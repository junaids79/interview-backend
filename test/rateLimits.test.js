const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup } = require('./helpers/setup');

test('the feedback quota spans sequential requests across answer types', async t => {
  const { register, request } = await setup(t);
  const { cookie } = await register('first');
  const other = await register('second');
  process.env.GROQ_API_KEY = 'mock-only';
  const actualFetch = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== 'https://api.groq.com/openai/v1/chat/completions') return actualFetch(url, options);
    calls++;
    const { rubric, candidateAnswer } = JSON.parse(JSON.parse(options.body).messages[1].content);
    const criteria = Object.fromEntries(rubric.map(({ key }) => [key, { score: 3, evidence: candidateAnswer, explanation: 'Useful explanation.' }]));
    return Promise.resolve(Response.json({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ criteria, missingConcept: '', nextStep: 'Add an example.' }) } }],
    }));
  });
  const body = { question: 'What is a hook?', mode: 'technical', transcript: 'A hook can provide state.' };
  for (let count = 0; count < 15; count++) {
    assert.equal((await request('/interviews/video-feedback', { cookie, body })).status, 200);
  }
  const blocked = await request('/interviews/video-feedback', { cookie, body });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  const question = (await request('/interviews/practice-question?mode=technical', { cookie })).data;
  const blockedVoice = await request('/interviews/voice-feedback', {
    cookie,
    body: { questionKey: question.key, transcript: body.transcript, submissionId: '35b53f51-d2e1-4644-bbf6-712416e3ec6e' },
  });
  assert.equal(blockedVoice.status, 429);
  assert.equal(calls, 15);
  assert.equal((await request('/interviews/video-feedback', { cookie: other.cookie, body })).status, 200);
});
