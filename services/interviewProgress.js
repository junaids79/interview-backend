const InterviewSession = require('../models/InterviewSession');
const Report = require('../models/Report');

// Keep the full activity count even when an answer has no score. Null points
// sort last so unscored answers never displace the latest 20 scored answers.
function scoreGroups({ group, total, maximum, date }) {
  return [
    {
      $project: {
        topic: group,
        questionKey: '$questions.key',
        point: {
          $cond: [
            { $and: [
              { $eq: [{ $type: date }, 'date'] },
              { $isNumber: total }, { $isNumber: maximum },
              { $gt: [maximum, 0] }, { $gte: [total, 0] }, { $lte: [total, maximum] },
            ] },
            { id: '$_id', scoredAt: date, total, maximum },
            null,
          ],
        },
      },
    },
    {
      $group: {
        _id: '$topic',
        answered: { $sum: 1 },
        scores: { $topN: {
          n: 20, sortBy: { 'point.scoredAt': -1, _id: -1, questionKey: 1 }, output: '$point',
        } },
      },
    },
    { $sort: { answered: -1, _id: 1 } },
    { $project: {
      _id: 0, topic: '$_id', answered: 1,
      recentScores: { $filter: { input: '$scores', cond: { $ne: ['$$this', null] } } },
    } },
  ];
}

async function getMockProgress(userId) {
  const [result] = await InterviewSession.aggregate([
    { $match: { userId, status: 'completed' } },
    {
      $project: {
        'questions.key': 1,
        'questions.topic': 1,
        'questions.feedback.total': 1,
        'questions.feedback.maximum': 1,
        'questions.feedback.scoredAt': 1,
        'questions.feedback.rubricVersion': 1,
        'questions.feedback.provider': 1,
        'questions.feedback.model': 1,
        'questions.retry.feedback.total': 1,
        'questions.retry.feedback.maximum': 1,
        'questions.retry.feedback.rubricVersion': 1,
        'questions.retry.feedback.provider': 1,
        'questions.retry.feedback.model': 1,
        'questions.retry.feedback.scoredAt': 1,
      },
    },
    {
      $facet: {
        interviews: [{ $count: 'completed' }],
        topics: [
          { $unwind: '$questions' },
          ...scoreGroups({
            group: '$questions.topic', total: '$questions.feedback.total',
            maximum: '$questions.feedback.maximum', date: '$questions.feedback.scoredAt',
          }),
        ],
        retries: [
          { $unwind: '$questions' },
          {
            $match: {
              'questions.feedback.total': { $type: 'number' },
              'questions.retry.feedback.total': { $type: 'number' },
              $expr: {
                $and: [
                  { $eq: ['$questions.feedback.rubricVersion', '$questions.retry.feedback.rubricVersion'] },
                  { $eq: ['$questions.feedback.model', '$questions.retry.feedback.model'] },
                  { $eq: ['$questions.feedback.maximum', '$questions.retry.feedback.maximum'] },
                  {
                    $eq: [
                      { $ifNull: ['$questions.feedback.provider', 'anthropic'] },
                      { $ifNull: ['$questions.retry.feedback.provider', 'anthropic'] },
                    ],
                  },
                ],
              },
            },
          },
          {
            $project: {
              sessionId: '$_id',
              questionKey: '$questions.key',
              topic: '$questions.topic',
              original: '$questions.feedback.total',
              retry: '$questions.retry.feedback.total',
              maximum: '$questions.feedback.maximum',
              scoredAt: '$questions.retry.feedback.scoredAt',
              change: { $subtract: ['$questions.retry.feedback.total', '$questions.feedback.total'] },
            },
          },
          {
            $group: {
              _id: null,
              compared: { $sum: 1 },
              improved: { $sum: { $cond: [{ $gt: ['$change', 0] }, 1, 0] } },
              recent: {
                $topN: {
                  n: 8,
                  sortBy: { scoredAt: -1, sessionId: -1, questionKey: 1 },
                  output: {
                    sessionId: '$sessionId', questionKey: '$questionKey', topic: '$topic', original: '$original',
                    retry: '$retry', maximum: '$maximum', scoredAt: '$scoredAt', change: '$change',
                  },
                },
              },
            },
          },
          { $project: { _id: 0 } },
        ],
      },
    },
  ]);

  return {
    completedInterviews: result.interviews[0]?.completed ?? 0,
    topics: result.topics,
    retries: result.retries[0] ?? { compared: 0, improved: 0, recent: [] },
  };
}

async function getInterviewProgress(userId) {
  const [mock, voiceModes] = await Promise.all([
    getMockProgress(userId),
    Report.aggregate([
      { $match: { userId } },
      // Legacy reports count toward practice volume but lack a dated AI rubric.
      ...scoreGroups({
        group: '$sessionMode', total: '$scores.overall',
        maximum: { $literal: 10 }, date: '$rubricFeedback.scoredAt',
      }),
    ]),
  ]);
  return { ...mock, voiceModes };
}

module.exports = { getInterviewProgress };
