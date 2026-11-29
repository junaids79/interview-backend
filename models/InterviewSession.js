const mongoose = require('mongoose');

const answerLength = 8000;
const questionSchema = new mongoose.Schema({
  key: { type: String, required: true },
  topic: { type: String, required: true },
  prompt: { type: String, required: true },
  answer: { type: String, maxlength: answerLength },
}, { _id: false });

const interviewSessionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    immutable: true,
  },
  questions: { type: [questionSchema], required: true },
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
interviewSessionSchema.index({ userId: 1, status: 1, completedAt: -1 });

module.exports = mongoose.model('InterviewSession', interviewSessionSchema);
