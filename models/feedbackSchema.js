const mongoose = require('mongoose');

const criterionSchema = new mongoose.Schema({
  key: { type: String, required: true },
  label: { type: String, required: true },
  score: { type: Number, required: true, min: 0, max: 4 },
  evidence: { type: String, maxlength: 180 },
  explanation: { type: String, required: true, maxlength: 320 },
}, { _id: false });

const feedbackSchema = new mongoose.Schema({
  rubricVersion: { type: String, required: true },
  provider: { type: String, enum: ['anthropic', 'groq', 'demo'] },
  model: { type: String, required: true },
  scoredAt: { type: Date, required: true },
  criteria: { type: [criterionSchema], required: true },
  total: { type: Number, required: true },
  maximum: { type: Number, required: true },
  missingConcept: { type: String, maxlength: 320 },
  nextStep: { type: String, required: true, maxlength: 320 },
}, { _id: false });

module.exports = feedbackSchema;
