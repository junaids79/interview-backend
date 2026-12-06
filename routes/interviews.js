const express = require('express');
const { randomUUID } = require('node:crypto');
const { isObjectIdOrHexString } = require('mongoose');
const InterviewSession = require('../models/InterviewSession');
const protect = require('../middleware/protect');
const { evaluateAnswer, evaluateVideoAnswer, feedbackProvider } = require('../services/interviewFeedback');
const { interviewOptions, maxInterviewLength, selectQuestions, validInterviewSettings } = require('../services/interviewCatalog');
const { getInterviewProgress } = require('../services/interviewProgress');

const router = express.Router();
const answerLength = InterviewSession.schema.path('draft').options.maxlength;
const newestFirst = { completedAt: -1, _id: -1 };
const videoModes = new Set(['technical', 'behavioral', 'system-design']);
const videoFeedbackRequests = new Set();
function presentQuestion({ key, topic, prompt, difficulty, answer, feedback, retry }) {
  return {
    key,
    topic,
    prompt,
    difficulty,
    answer,
    feedback,
    retry: retry && { answer: retry.answer, submittedAt: retry.submittedAt, feedback: retry.feedback },
  };
}

function present(session) {
  if (!session) return null;
  const { _id, questions, settings, status, currentQuestion, draft, revision, completedAt } = session;
  return { id: _id, questions: questions.map(presentQuestion), settings, status, currentQuestion, draft, revision, completedAt };
}

async function completedQuestion(req) {
  if (!isObjectIdOrHexString(req.params.id)) return null;
  const owner = { _id: req.params.id, userId: req.user._id, status: 'completed' };
  const session = await InterviewSession.findOne(owner).lean();
  const index = session?.questions.findIndex(question => question.key === req.params.questionKey);
  if (index === undefined || index < 0) return null;
  return { owner, index, question: session.questions[index], path: `questions.${index}` };
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, protect);

router.get('/options', (_req, res) => res.json(interviewOptions));

router.get('/progress', async (req, res) => {
  res.json(await getInterviewProgress(req.user._id));
});

router.post('/video-feedback', async (req, res) => {
  const body = req.body ?? {};
  const { question, transcript, mode } = body;
  if (Object.keys(body).length !== 3 || typeof question !== 'string' || question.length > 1000 ||
      typeof transcript !== 'string' || !transcript.trim() || transcript.length > answerLength || !videoModes.has(mode)) {
    return res.status(400).json({ message: 'Send the question, practice mode, and a transcript of up to 8,000 characters.' });
  }

  const provider = feedbackProvider();
  if (!provider) return res.status(503).json({ message: 'Answer feedback is unavailable on this server.' });

  const userId = req.user._id.toString();
  if (videoFeedbackRequests.has(userId)) {
    return res.status(409).json({ message: 'Answer feedback is already being generated. Try again shortly.' });
  }

  videoFeedbackRequests.add(userId);
  try {
    const feedback = await evaluateVideoAnswer({ question: question.trim(), transcript: transcript.trim(), mode }, provider);
    res.json({ feedback });
  } catch (error) {
    console.warn('Video answer feedback unavailable:', error.status ?? error.name);
    if (error.status === 429) {
      return res.status(503).json({ message: 'The AI provider’s usage limit was reached. Try again later.' });
    }
    res.status(502).json({ message: 'Could not review this answer. Please try again.' });
  } finally {
    videoFeedbackRequests.delete(userId);
  }
});

router.get('/', async (req, res) => {
  const userId = req.user._id;
  const [active, latestCompleted] = await Promise.all([
    InterviewSession.findOne({ userId, status: 'in-progress' }).lean(),
    InterviewSession.findOne({ userId, status: 'completed' }).sort(newestFirst).lean(),
  ]);
  res.json({ active: present(active), latestCompleted: present(latestCompleted), feedbackProvider: feedbackProvider() });
});

router.get('/history', async (req, res) => {
  const { cursor, limit = '12' } = req.query;
  if (typeof limit !== 'string' || !/^(?:[1-9]|[1-4]\d|50)$/.test(limit)) {
    return res.status(400).json({ message: 'Choose a page size from 1 to 50.' });
  }
  const pageSize = Number(limit);
  const filter = { userId: req.user._id, status: 'completed' };

  if (cursor !== undefined) {
    const [timestamp, id, extra] = typeof cursor === 'string' ? cursor.split('_') : [];
    const completedAt = new Date(timestamp);
    if (extra !== undefined || !isObjectIdOrHexString(id) ||
        !Number.isFinite(completedAt.getTime()) || completedAt.toISOString() !== timestamp) {
      return res.status(400).json({ message: 'Invalid interview history cursor.' });
    }
    filter.$or = [{ completedAt: { $lt: completedAt } }, { completedAt, _id: { $lt: id } }];
  }

  const sessions = await InterviewSession.find(filter)
    .sort(newestFirst)
    .limit(pageSize + 1)
    .select('completedAt settings questions.topic questions.feedback.total questions.retry.submittedAt questions.retry.feedback.total')
    .lean();
  const page = sessions.slice(0, pageSize);
  const last = page.at(-1);
  res.json({
    items: page.map(({ _id, completedAt, questions, settings }) => ({
      id: _id,
      completedAt,
      topics: [...new Set(questions.map(question => question.topic))],
      settings,
      attemptCount: questions.length + questions.filter(question => question.retry?.submittedAt).length,
      scoredAttempts: questions.filter(question => question.feedback?.total != null).length +
        questions.filter(question => question.retry?.feedback?.total != null).length,
    })),
    nextCursor: sessions.length > pageSize ? `${last.completedAt.toISOString()}_${last._id}` : null,
  });
});

router.get('/history/:id', async (req, res) => {
  const { id } = req.params;
  if (!isObjectIdOrHexString(id)) return res.status(404).json({ message: 'Completed interview not found.' });
  const session = await InterviewSession.findOne({ _id: id, userId: req.user._id, status: 'completed' }).lean();
  if (!session) return res.status(404).json({ message: 'Completed interview not found.' });
  res.json({ session: present(session), feedbackProvider: feedbackProvider() });
});

router.post('/', async (req, res) => {
  const body = req.body ?? {};
  const { topic, difficulty, length } = body;
  const hasSettings = Object.keys(body).length > 0;
  const settings = hasSettings ? { topic, difficulty, length } : undefined;
  if (typeof body !== 'object' || Array.isArray(body) ||
      (hasSettings && (Object.keys(body).length !== 3 || !validInterviewSettings(settings)))) {
    return res.status(400).json({ message: 'Choose a valid topic, difficulty and interview length.' });
  }

  const userId = req.user._id;
  const activeFilter = { userId, status: 'in-progress' };
  await InterviewSession.init();

  try {
    const result = await InterviewSession.findOneAndUpdate(
      activeFilter,
      { $setOnInsert: { questions: selectQuestions(settings), ...(settings && { settings }) } },
      { upsert: true, returnDocument: 'after', includeResultMetadata: true, runValidators: true },
    );
    res.status(result.lastErrorObject.updatedExisting ? 200 : 201).json(present(result.value));
  } catch (error) {
    if (error.code !== 11000) throw error;
    const existing = await InterviewSession.findOne(activeFilter).lean();
    if (!existing) return res.status(409).json({ message: 'The previous interview just finished. Try again.' });
    res.json(present(existing));
  }
});

async function writeAnswer(req, res, submit) {
  const { id } = req.params;
  if (!isObjectIdOrHexString(id)) return res.status(404).json({ message: 'Interview not found.' });

  const { questionIndex, revision, answer } = req.body ?? {};
  if (!Number.isSafeInteger(questionIndex) || questionIndex < 0 || questionIndex >= maxInterviewLength ||
      !Number.isSafeInteger(revision) || revision < 0 ||
      typeof answer !== 'string' || answer.length > answerLength || (submit && !answer.trim())) {
    return res.status(400).json({ message: 'Enter a valid answer for the current question.' });
  }

  const owner = { _id: id, userId: req.user._id };
  const filter = {
    ...owner, status: 'in-progress', currentQuestion: questionIndex, revision,
    [`questions.${questionIndex}.key`]: { $exists: true },
  };
  let completed = false;
  if (submit) {
    const session = await InterviewSession.findOne(owner).select('questions.key').lean();
    if (!session) return res.status(404).json({ message: 'Interview not found.' });
    if (questionIndex >= session.questions.length) return res.status(400).json({ message: 'This question is not in the interview.' });
    completed = questionIndex === session.questions.length - 1;
  }
  const text = submit ? answer.trim() : answer;
  const changes = submit
    ? {
      [`questions.${questionIndex}.answer`]: text,
      currentQuestion: questionIndex + 1,
      draft: '',
      ...(completed ? { status: 'completed', completedAt: new Date() } : {}),
    }
    : { draft: text };
  const saved = await InterviewSession.findOneAndUpdate(
    filter,
    { $set: changes, $inc: { revision: 1 } },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (saved) return res.json(present(saved));

  const current = await InterviewSession.findOne(owner).lean();
  if (!current) return res.status(404).json({ message: 'Interview not found.' });
  if (questionIndex >= current.questions.length) return res.status(400).json({ message: 'This question is not in the interview.' });

  const alreadySaved = submit
    ? current.questions[questionIndex]?.answer === text
    : current.currentQuestion === questionIndex && current.status === 'in-progress' && current.draft === text;
  if (alreadySaved) return res.json(present(current));

  res.status(409).json({
    message: 'The interview changed in another tab.',
    session: present(current),
  });
}

router.patch('/:id/draft', (req, res) => writeAnswer(req, res, false));
router.post('/:id/answers', (req, res) => writeAnswer(req, res, true));

router.post('/:id/questions/:questionKey/retry', async (req, res) => {
  const answer = typeof req.body?.answer === 'string' ? req.body.answer.trim() : '';
  if (!answer || answer.length > answerLength) {
    return res.status(400).json({ message: 'Enter a retry of up to 8,000 characters.' });
  }
  const item = await completedQuestion(req);
  if (!item) return res.status(404).json({ message: 'Completed interview question not found.' });

  const retryPath = `${item.path}.retry`;
  const updated = await InterviewSession.findOneAndUpdate(
    { ...item.owner, [retryPath]: { $exists: false } },
    { $set: { [retryPath]: { answer, submittedAt: new Date() } } },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (updated) return res.status(201).json(presentQuestion(updated.questions[item.index]));

  const saved = await completedQuestion(req);
  if (saved?.question.retry?.answer === answer) return res.json(presentQuestion(saved.question));
  res.status(409).json({
    message: 'A retry has already been saved for this question.',
    question: saved && presentQuestion(saved.question),
  });
});

router.post('/:id/questions/:questionKey/feedback', async (req, res) => {
  const attempt = req.body?.attempt;
  if (attempt !== 'original' && attempt !== 'retry') {
    return res.status(400).json({ message: 'Choose the original answer or the retry.' });
  }
  const item = await completedQuestion(req);
  if (!item) return res.status(404).json({ message: 'Completed interview question not found.' });

  const isRetry = attempt === 'retry';
  const answer = isRetry ? item.question.retry : item.question;
  if (!answer?.answer) return res.status(409).json({ message: 'Save your answer before requesting feedback.' });
  if (answer.feedback) return res.json(presentQuestion(item.question));
  const provider = feedbackProvider();
  if (!provider) {
    return res.status(503).json({ message: 'AI feedback is not configured. Your answer is saved.' });
  }

  const attemptPath = isRetry ? `${item.path}.retry` : item.path;
  const feedbackPath = `${attemptPath}.feedback`;
  const leasePath = `${attemptPath}.feedbackLease`;
  const leaseId = randomUUID();
  const now = new Date();
  const claim = await InterviewSession.updateOne(
    {
      ...item.owner,
      [feedbackPath]: { $exists: false },
      $or: [
        { [leasePath]: { $exists: false } },
        { [`${leasePath}.expiresAt`]: { $lte: now } },
      ],
    },
    { $set: { [leasePath]: { id: leaseId, expiresAt: new Date(now.getTime() + 60000) } } },
  );

  if (!claim.modifiedCount) {
    const current = await completedQuestion(req);
    const saved = isRetry ? current?.question.retry?.feedback : current?.question.feedback;
    if (saved) return res.json(presentQuestion(current.question));
    return res.status(409).json({ message: 'Feedback is already being generated. Try again shortly.' });
  }

  const claimFilter = { ...item.owner, [`${leasePath}.id`]: leaseId };
  const otherFeedback = isRetry ? item.question.feedback : item.question.retry?.feedback;
  let feedback;
  try {
    feedback = await evaluateAnswer(item.question, answer.answer, provider, otherFeedback);
  } catch (error) {
    await InterviewSession.updateOne(claimFilter, { $unset: { [leasePath]: '' } });
    console.warn('Interview feedback unavailable:', error.status ?? error.name);
    if (error.status === 429) {
      return res.status(503).json({ message: 'The AI provider’s usage limit was reached. Your answer is saved. Try again later.' });
    }
    return res.status(502).json({ message: 'AI feedback is unavailable. Your answer is saved. Please try again.' });
  }

  const updated = await InterviewSession.findOneAndUpdate(
    claimFilter,
    { $set: { [feedbackPath]: feedback }, $unset: { [leasePath]: '' } },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!updated) return res.status(409).json({ message: 'Feedback generation was interrupted. Please try again.' });
  res.json(presentQuestion(updated.questions[item.index]));
});

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error('Interview request failed:', error.name);
  res.status(500).json({ message: 'Could not update the interview. Please try again.' });
});

module.exports = router;
