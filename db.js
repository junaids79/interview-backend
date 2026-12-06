const mongoose = require('mongoose');
const User = require('./models/User');
const Report = require('./models/Report');
const InterviewSession = require('./models/InterviewSession');
const AuthSession = require('./models/AuthSession');
const RequestLimit = require('./models/RequestLimit');

function initModels() {
  return Promise.all([User, Report, InterviewSession, AuthSession, RequestLimit].map(model => model.init()));
}

async function connectDB() {
  if (!process.env.MONGO_URI?.trim()) throw new Error('MONGO_URI is required.');
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  await initModels();
}

module.exports = { connectDB, initModels };
