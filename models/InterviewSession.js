const mongoose = require('mongoose');

const answerLength = 8000;
const feedbackSchema = require('./feedbackSchema');

const retrySchema = new mongoose.Schema({
  answer: { type: String, required: true, maxlength: answerLength },
  submittedAt: { type: Date, required: true },
  feedback: feedbackSchema,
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
  retry: retrySchema,
}, { _id: false });

const settingsSchema = new mongoose.Schema({
  topic: { type: String, required: true },
  difficulty: { type: String, required: true },
  length: { type: Number, required: true },
}, { _id: false });

const interviewSessionSchema = new mongoose.Schema({
  demoExpiresAt: { type: Date, expires: 0, select: false },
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
