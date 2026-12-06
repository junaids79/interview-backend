const mongoose = require('mongoose');

const answerLength = 8000;
const criterionSchema = new mongoose.Schema({
  key: { type: String, required: true },
  label: { type: String, required: true },
  score: { type: Number, required: true, min: 0, max: 4 },
  evidence: { type: String, maxlength: 180 },
  explanation: { type: String, required: true, maxlength: 320 },
}, { _id: false });

const feedbackSchema = new mongoose.Schema({
  rubricVersion: { type: String, required: true },
  provider: { type: String, enum: ['anthropic', 'groq'] },
  model: { type: String, required: true },
  scoredAt: { type: Date, required: true },
  criteria: { type: [criterionSchema], required: true },
  total: { type: Number, required: true },
  maximum: { type: Number, required: true },
  missingConcept: { type: String, maxlength: 320 },
  nextStep: { type: String, required: true, maxlength: 320 },
}, { _id: false });

const feedbackLeaseSchema = new mongoose.Schema({
  id: { type: String, required: true },
  expiresAt: { type: Date, required: true },
}, { _id: false });

const retrySchema = new mongoose.Schema({
  answer: { type: String, required: true, maxlength: answerLength },
  submittedAt: { type: Date, required: true },
  feedback: feedbackSchema,
  feedbackLease: feedbackLeaseSchema,
}, { _id: false });

const rubricCriterionSchema = new mongoose.Schema({
  key: { type: String, required: true },
  label: { type: String, required: true },
  guide: { type: String, required: true },
}, { _id: false });

const questionSchema = new mongoose.Schema({
  key: { type: String, required: true },
  topic: { type: String, required: true },
  prompt: { type: String, required: true },
  difficulty: String,
  rubricVersion: String,
  rubric: { type: [rubricCriterionSchema], default: undefined },
  answer: { type: String, maxlength: answerLength },
  feedback: feedbackSchema,
  feedbackLease: feedbackLeaseSchema,
  retry: retrySchema,
}, { _id: false });

const settingsSchema = new mongoose.Schema({
  topic: { type: String, required: true },
  difficulty: { type: String, required: true },
  length: { type: Number, required: true },
}, { _id: false });

const interviewSessionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    immutable: true,
  },
  questions: { type: [questionSchema], required: true },
  settings: settingsSchema,
  status: {
    type: String,
    enum: ['in-progress', 'completed'],
    default: 'in-progress',
  },
  currentQuestion: { type: Number, default: 0 },
  draft: { type: String, default: '', maxlength: answerLength },
  revision: { type: Number, default: 0 },
  completedAt: Date,
}, { timestamps: true });

interviewSessionSchema.index({ userId: 1 }, {
  unique: true,
  partialFilterExpression: { status: 'in-progress' },
});
interviewSessionSchema.index({ userId: 1, status: 1, completedAt: -1, _id: -1 });

module.exports = mongoose.model('InterviewSession', interviewSessionSchema);
