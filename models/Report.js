const mongoose = require('mongoose');

const ReportSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    immutable: true,
  },
  submissionId: { type: String, immutable: true },
  sessionMode: {
    type: String,
    enum: ['technical', 'behavioral', 'system-design'],
    required: true,
  },
  question: {
    type: String,
    required: true,
    trim: true,
  },
  transcript: {
    type: String,
    required: true,
    trim: true,
  },
  scores: {
    confidence: { type: Number, min: 0, max: 10 },
    clarity:    { type: Number, min: 0, max: 10 },
    technical:  { type: Number, min: 0, max: 10 },
    overall:    { type: Number, min: 0, max: 10 },
  },
  feedback:   { type: String },
  strengths:  { type: String },
  weaknesses: { type: String },
  detailedAnalysis: { type: String },
  createdAt:  { type: Date, default: Date.now },
});

ReportSchema.index({ userId: 1, createdAt: -1 });
ReportSchema.index(
  { userId: 1, submissionId: 1 },
  { unique: true, partialFilterExpression: { submissionId: { $type: 'string' } } },
);

module.exports = mongoose.model('Report', ReportSchema);
