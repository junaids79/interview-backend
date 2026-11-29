const express = require('express');
const { isObjectIdOrHexString } = require('mongoose');
const InterviewSession = require('../models/InterviewSession');
const protect = require('../middleware/protect');

const router = express.Router();
const answerLength = InterviewSession.schema.path('draft').options.maxlength;
const questions = [
  {
    key: 'react-state-effects',
    topic: 'React',
    prompt: 'How would you load data from an API in a React component and handle loading, failure, and cleanup?',
  },
  {
    key: 'express-private-api',
    topic: 'Express',
    prompt: 'How would you design an Express endpoint that lets a signed-in user read their own interview report?',
  },
  {
    key: 'mongodb-user-history-index',
    topic: 'MongoDB',
    prompt: 'Which MongoDB index would you use to list one user’s interview history from newest to oldest, and why?',
  },
];

function present(session) {
  if (!session) return null;
  const { _id, questions, status, currentQuestion, draft, revision, completedAt } = session;
  return { id: _id, questions, status, currentQuestion, draft, revision, completedAt };
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, protect);

router.get('/', async (req, res) => {
  const userId = req.user._id;
  const [active, latestCompleted] = await Promise.all([
    InterviewSession.findOne({ userId, status: 'in-progress' }).lean(),
    InterviewSession.findOne({ userId, status: 'completed' }).sort({ completedAt: -1 }).lean(),
  ]);
  res.json({ active: present(active), latestCompleted: present(latestCompleted) });
});

router.post('/', async (req, res) => {
  const userId = req.user._id;
  const activeFilter = { userId, status: 'in-progress' };
  await InterviewSession.init();

  try {
    const result = await InterviewSession.findOneAndUpdate(
      activeFilter,
      { $setOnInsert: { questions } },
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
  if (!Number.isSafeInteger(questionIndex) || questionIndex < 0 || questionIndex >= questions.length ||
      !Number.isSafeInteger(revision) || revision < 0 ||
      typeof answer !== 'string' || answer.length > answerLength || (submit && !answer.trim())) {
    return res.status(400).json({ message: 'Enter a valid answer for the current question.' });
  }

  const owner = { _id: id, userId: req.user._id };
  const filter = { ...owner, status: 'in-progress', currentQuestion: questionIndex, revision };
  const completed = questionIndex === questions.length - 1;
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

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error('Interview request failed:', error.name);
  res.status(500).json({ message: 'Could not update the interview. Please try again.' });
});

module.exports = router;
