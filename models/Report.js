const mongoose = require('mongoose');
const feedbackSchema = require('./feedbackSchema');

const ReportSchema = new mongoose.Schema({
  demoExpiresAt: { type: Date, expires: 0, select: false },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    immutable: true,
  },
  submissionId: { type: String, immutable: true },
  questionKey: { type: String, maxlength: 80, immutable: true },
  sessionMode: {
    type: String,
    enum: ['technical', 'behavioral', 'system-design'],
    required: true,
  },
  question: {
    type: String,
    required: true,
    trim: true,
    maxlength: 1000,
  },
  transcript: {
    type: String,
    required: true,
    trim: true,
    maxlength: 8000,
  },
  scores: {
    confidence: { type: Number, min: 0, max: 10 },
    clarity:    { type: Number, min: 0, max: 10 },
    technical:  { type: Number, min: 0, max: 10 },
    overall:    { type: Number, min: 0, max: 10 },
  },
  rubricFeedback: feedbackSchema,
  feedback: { type: String, maxlength: 320 },
  strengths: { type: [{ type: String, maxlength: 320 }], default: undefined },
  weaknesses: { type: [{ type: String, maxlength: 320 }], default: undefined },
  detailedAnalysis: { type: String, maxlength: 2000 },
  createdAt:  { type: Date, default: Date.now },
});

ReportSchema.index({ userId: 1, createdAt: -1, _id: -1 });
ReportSchema.index(
  { userId: 1, submissionId: 1 },
  { unique: true, partialFilterExpression: { submissionId: { $type: 'string' } } },
);

module.exports = mongoose.model('Report', ReportSchema);
