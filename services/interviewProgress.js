const InterviewSession = require('../models/InterviewSession');

async function getInterviewProgress(userId) {
  const [result] = await InterviewSession.aggregate([
    { $match: { userId, status: 'completed' } },
    {
      $project: {
        'questions.key': 1,
        'questions.topic': 1,
        'questions.feedback.total': 1,
        'questions.feedback.maximum': 1,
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
          { $group: { _id: '$questions.topic', answered: { $sum: 1 } } },
          { $sort: { answered: -1, _id: 1 } },
          { $project: { _id: 0, topic: '$_id', answered: 1 } },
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

module.exports = { getInterviewProgress };
