const express = require('express');
const { isObjectIdOrHexString } = require('mongoose');
const InterviewSession = require('../models/InterviewSession');
const Report = require('../models/Report');
const protect = require('../middleware/protect');
const { evaluateAnswer, evaluateVideoAnswer, feedbackProvider } = require('../services/interviewFeedback');
const { interviewOptions, maxInterviewLength, selectQuestions, validInterviewSettings } = require('../services/interviewCatalog');
const { getInterviewProgress } = require('../services/interviewProgress');
const { afterCursor, makePage, pageParams } = require('../services/pagination');
const { modes, randomQuestion, findQuestion } = require('../services/practiceQuestions');
const { withFeedbackLimit } = require('../services/requestLimits');

const router = express.Router();
const answerLength = InterviewSession.schema.path('draft').options.maxlength;
const newestFirst = { completedAt: -1, _id: -1 };
const submissionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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

function sendFeedbackError(req, res, error) {
  req.log?.warn({ type: error.code ?? error.name, providerStatus: error.status }, 'Feedback unavailable');
  if (error.status === 429) return res.status(503).json({ message: 'The AI provider reached its usage limit. Try again later.' });
  if (error.code === 'INVALID_FEEDBACK') {
    return res.status(502).json({ message: 'The AI could not verify its quotes against your answer. Your answer is still available. Try again.' });
  }
  return res.status(502).json({ message: 'The AI provider could not finish your feedback. Try again.' });
}

function validTranscript(transcript) {
  return typeof transcript === 'string' && transcript.trim() && transcript.length <= answerLength;
}

router.get('/practice-question', (req, res) => {
  const { mode, exclude } = req.query;
  if (!modes.has(mode) || (exclude !== undefined && (typeof exclude !== 'string' || exclude.length > 1000))) {
    return res.status(400).json({ message: 'Choose a valid practice mode.' });
  }
  res.json(randomQuestion(mode, exclude));
});

function requirePersonalAccount(req, res, next) {
  if (req.user.isDemo) {
    return res.status(403).json({ message: 'Live AI feedback requires a personal account. Open My Reports for examples.' });
  }
  next();
}

router.post('/video-feedback', requirePersonalAccount, async (req, res) => {
  const body = req.body ?? {};
  const { question, transcript, mode } = body;
  if (Object.keys(body).length !== 3 || typeof question !== 'string' || question.length > 1000 ||
      !validTranscript(transcript) || !modes.has(mode)) {
    return res.status(400).json({ message: 'Send the question, practice mode, and a transcript of up to 8,000 characters.' });
  }
  const provider = feedbackProvider();
  if (!provider) return res.status(503).json({ message: 'Answer feedback is unavailable on this server.' });

  return withFeedbackLimit(req, res, async () => {
    try {
      const feedback = await evaluateVideoAnswer({ question: question.trim(), transcript: transcript.trim(), mode }, provider);
      res.json({ feedback });
    } catch (error) {
      sendFeedbackError(req, res, error);
    }
  });
});

function sendVoiceReport(res, saved, questionKey, transcript, status = 200) {
  if (saved.questionKey !== questionKey || saved.transcript !== transcript || !saved.rubricFeedback) {
    return res.status(409).json({ message: 'This submission ID belongs to a different answer.' });
  }
  const { _id, sessionMode, question, scores, rubricFeedback, strengths, weaknesses } = saved;
  return res.status(status).json({ id: _id, report: { sessionMode, question, transcript, scores, rubricFeedback, strengths, weaknesses } });
}

router.post('/voice-feedback', requirePersonalAccount, async (req, res) => {
  const body = req.body ?? {};
  const { questionKey, transcript: rawTranscript, submissionId } = body;
  if (Object.keys(body).length !== 3 || typeof questionKey !== 'string' || questionKey.length > 80 ||
      !validTranscript(rawTranscript) || typeof submissionId !== 'string' || !submissionIdPattern.test(submissionId)) {
    return res.status(400).json({ message: 'Send a practice question ID, a submission ID, and a transcript of up to 8,000 characters.' });
  }
  const selected = findQuestion(questionKey);
  if (!selected) return res.status(404).json({ message: 'Practice question not found. Choose another question.' });
  const transcript = rawTranscript.trim();
  const filter = { userId: req.user._id, submissionId };
  const existing = await Report.findOne(filter).lean();
  if (existing) return sendVoiceReport(res, existing, questionKey, transcript);
  const provider = feedbackProvider();
  if (!provider) return res.status(503).json({ message: 'AI feedback is unavailable. Your transcript is still available.' });

  return withFeedbackLimit(req, res, async () => {
    const saved = await Report.findOne(filter).lean();
    if (saved) return sendVoiceReport(res, saved, questionKey, transcript);
    let rubricFeedback;
    try {
      rubricFeedback = await evaluateVideoAnswer({ question: selected.prompt, transcript, mode: selected.mode, catalogQuestion: selected }, provider);
    } catch (error) {
      return sendFeedbackError(req, res, error);
    }
    try {
      const report = await Report.create({
        ...filter, questionKey, sessionMode: selected.mode, question: selected.prompt, transcript, rubricFeedback,
        scores: { overall: Math.round(rubricFeedback.total / rubricFeedback.maximum * 100) / 10 },
        strengths: rubricFeedback.criteria.filter(criterion => criterion.score >= 3).map(criterion => criterion.explanation),
        weaknesses: rubricFeedback.criteria.filter(criterion => criterion.score < 3).map(criterion => criterion.explanation),
      });
      return sendVoiceReport(res, report, questionKey, transcript, 201);
    } catch (error) {
      if (error.code !== 11000) throw error;
      const existing = await Report.findOne(filter).lean();
      if (!existing) throw error;
      return sendVoiceReport(res, existing, questionKey, transcript);
    }
  });
});

router.get('/', async (req, res) => {
  const userId = req.user._id;
  const [active, latestCompleted] = await Promise.all([
    InterviewSession.findOne({ userId, status: 'in-progress' }).lean(),
    InterviewSession.findOne({ userId, status: 'completed' }).sort(newestFirst).lean(),
  ]);
  res.json({ active: present(active), latestCompleted: present(latestCompleted), feedbackProvider: req.user.isDemo ? null : feedbackProvider() });
});

router.get('/history', async (req, res) => {
  const paging = pageParams(req.query);
  if (!paging) return res.status(400).json({ message: 'Invalid interview history pagination parameters.' });
  const filter = { userId: req.user._id, status: 'completed', ...afterCursor(paging, 'completedAt') };
  const sessions = await InterviewSession.find(filter)
    .sort(newestFirst)
    .limit(paging.size + 1)
    .select('completedAt settings questions.topic questions.feedback.total questions.retry.submittedAt questions.retry.feedback.total')
    .lean();
  const page = makePage(sessions, paging.size, 'completedAt');
  res.json({
    items: page.items.map(({ _id, completedAt, questions, settings }) => ({
      id: _id, completedAt, settings,
      topics: [...new Set(questions.map(question => question.topic))],
      attemptCount: questions.length + questions.filter(question => question.retry?.submittedAt).length,
      scoredAttempts: questions.filter(question => question.feedback?.total != null).length +
        questions.filter(question => question.retry?.feedback?.total != null).length,
    })),
    nextCursor: page.nextCursor,
  });
});

router.get('/history/:id', async (req, res) => {
  const { id } = req.params;
  if (!isObjectIdOrHexString(id)) return res.status(404).json({ message: 'Completed interview not found.' });
  const session = await InterviewSession.findOne({ _id: id, userId: req.user._id, status: 'completed' }).lean();
  if (!session) return res.status(404).json({ message: 'Completed interview not found.' });
  res.json({ session: present(session), feedbackProvider: req.user.isDemo ? null : feedbackProvider() });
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

  try {
    const result = await InterviewSession.findOneAndUpdate(
      activeFilter,
      { $setOnInsert: {
        questions: selectQuestions(settings), ...(settings && { settings }),
        ...(req.user.isDemo && { demoExpiresAt: req.user.demoExpiresAt }),
      } },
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

router.post('/:id/questions/:questionKey/feedback', requirePersonalAccount, async (req, res) => {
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

  return withFeedbackLimit(req, res, async () => {
    const current = await completedQuestion(req);
    if (!current) return res.status(404).json({ message: 'Completed interview question not found.' });
    const currentAttempt = isRetry ? current.question.retry : current.question;
    if (currentAttempt.feedback) return res.json(presentQuestion(current.question));
    const otherFeedback = isRetry ? current.question.feedback : current.question.retry?.feedback;
    let feedback;
    try {
      feedback = await evaluateAnswer(current.question, currentAttempt.answer, provider, otherFeedback);
    } catch (error) {
      return sendFeedbackError(req, res, error);
    }

    const feedbackPath = current.path + (isRetry ? '.retry.feedback' : '.feedback');
    const updated = await InterviewSession.findOneAndUpdate(
      { ...current.owner, [feedbackPath]: { $exists: false } },
      { $set: { [feedbackPath]: feedback } },
      { returnDocument: 'after', runValidators: true },
    ).lean();
    if (updated) return res.json(presentQuestion(updated.questions[current.index]));
    const latest = await completedQuestion(req);
    if (latest) return res.json(presentQuestion(latest.question));
    return res.status(409).json({ message: 'Feedback generation was interrupted. Try again.' });
  });
});

module.exports = router;
