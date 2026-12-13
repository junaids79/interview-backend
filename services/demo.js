const { Types } = require('mongoose');
const InterviewSession = require('../models/InterviewSession');
const Report = require('../models/Report');
const { findQuestion } = require('./practiceQuestions');

const minute = 60_000;
const day = 24 * 60 * minute;

// A demo identity belongs to just one session. It has no reusable login or password.
function demoUser(_id, demoExpiresAt) {
  return { _id, id: _id.toString(), name: 'Demo', isDemo: true, demoExpiresAt };
}

// These are worked examples. No provider is called or credited for the scores.
function example(key, scoredAt, answer, marks, nextStep) {
  const question = findQuestion(key);
  const criteria = question.rubric.map(({ key, label }, index) => {
    const [score, evidence, explanation] = marks[index];
    return { key, label, score, evidence, explanation };
  });
  return {
    ...question, answer,
    feedback: {
      provider: 'demo', model: 'worked-example', rubricVersion: question.rubricVersion,
      scoredAt, criteria, nextStep, maximum: criteria.length * 4,
      total: criteria.reduce((sum, item) => sum + item.score, 0),
    },
  };
}

function withRetry(original, retry) {
  const { answer, feedback } = retry;
  return { ...original, retry: { answer, feedback, submittedAt: feedback.scoredAt } };
}

async function createDemo() {
  const now = Date.now();
  const user = demoUser(new Types.ObjectId(), new Date(now + 30 * minute));
  const owner = { userId: user._id, demoExpiresAt: user.demoExpiresAt };
  const ago = offset => new Date(now - offset);

  const react = withRetry(
    example('react-state-effects', ago(5 * day),
      'I fetch the data in useEffect, show a spinner and put the result in state.', [
        [3, 'fetch the data in useEffect', 'The effect starts the request. Specify when it should run again.'],
        [2, 'show a spinner', 'Loading is covered, but an HTTP error still needs a visible state.'],
        [0, '', 'The previous request can finish after the user switches records.'],
      ], 'Explain what happens when the user opens a different profile.'),
    example('react-state-effects', ago(5 * day - 8 * minute),
      'My effect depends on userId. I set loading, fetch the profile with an AbortController signal, check response.ok and save the result in state. I show an error unless the request was aborted. Cleanup aborts the previous request.', [
        [4, 'My effect depends on userId', 'A change of profile triggers the right request.'],
        [3, 'check response.ok', 'This covers HTTP errors. Also describe when loading ends.'],
        [4, 'Cleanup aborts the previous request', 'Cancellation prevents stale requests from replacing the new profile.'],
      ], 'Show the loading state for a failed request.'),
  );
  const express = example('express-private-api', ago(5 * day),
    'I verify the session cookie, validate the report ID and query by both report ID and the signed-in user ID. If nothing matches I return 404.', [
      [3, 'verify the session cookie', 'The server verifies identity. Explain how it handles an expired session.'],
      [4, 'both report ID and the signed-in user ID', 'The query checks ownership before returning data.'],
      [3, 'If nothing matches I return 404', 'The response avoids disclosing whether somebody else owns the report.'],
    ], 'Add a test for an expired cookie and another for a different owner.');
  const mongo = withRetry(
    example('mongodb-user-history-index', ago(2 * day),
      'I would index the creation date and sort newest first. That reduces sorting, but each insert must update the index.', [
        [1, 'index the creation date', 'The index is missing the user ID.'],
        [2, 'sort newest first', 'The sort direction is correct. A date-only index still spans all users.'],
        [3, 'each insert must update the index', 'This identifies the write cost.'],
      ], 'Start the index with the field used for the equality filter.'),
    example('mongodb-user-history-index', ago(2 * day - 5 * minute),
      'I use { userId: 1, createdAt: -1 }. MongoDB finds one user by equality and reads their records newest first without an extra sort. I compare keys examined with explain before and after.', [
        [4, '{ userId: 1, createdAt: -1 }', 'The index matches the filter and descending order.'],
        [4, 'one user by equality', 'The equality match limits the scan to one user.'],
        [3, 'compare keys examined with explain', 'This gives a way to verify the improvement.'],
      ], 'Include the storage cost of maintaining a second index.'),
  );

  const voice = [
    example('mongo-revision-write', ago(3 * 60 * minute),
      'Each tab sends the revision it read. The server matches the expected revision and increments it in the same update. If nothing matches, I return 409 and let the user compare the drafts.', [
        [4, 'the revision it read', 'The client sends its view of the draft version.'],
        [4, 'increments it in the same update', 'The version check and write are atomic.'],
        [3, 'return 409', 'The conflict is visible. Explain how the user keeps unsaved text.'],
      ], 'Walk through a conflict between two tabs.'),
    example('react-list-keys', ago(3 * day),
      'Keys tell React which row is which. I use the database ID so the input stays with its row when the list changes.', [
        [3, 'which row is which', 'The answer explains identity across renders.'],
        [4, 'the database ID', 'An ID stays with the item when its position changes.'],
        [2, 'when the list changes', 'Give an example of an edit moving to the wrong row when using an index.'],
      ], 'Show what happens when a new row is inserted at the top.'),
  ];
  const sessions = [[mongo], [react, express]].map(questions => ({
    ...owner, status: 'completed', questions, currentQuestion: questions.length,
    completedAt: questions[0].feedback.scoredAt,
    settings: { topic: questions.length === 1 ? questions[0].topic : 'mixed', difficulty: 'intermediate', length: questions.length },
  }));
  const reports = voice.map(({ key, prompt, answer, feedback }) => ({
    ...owner, questionKey: key, question: prompt, sessionMode: 'technical', transcript: answer,
    rubricFeedback: feedback, createdAt: feedback.scoredAt,
    scores: { overall: Math.round(feedback.total / feedback.maximum * 100) / 10 },
  }));
  await Promise.all([InterviewSession.insertMany(sessions), Report.insertMany(reports)]);
  return user;
}

module.exports = { createDemo, demoUser };
