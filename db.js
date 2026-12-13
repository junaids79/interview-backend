const mongoose = require('mongoose');
const User = require('./models/User');
const Report = require('./models/Report');
const InterviewSession = require('./models/InterviewSession');
const AuthSession = require('./models/AuthSession');
const RequestLimit = require('./models/RequestLimit');

function initModels() {
  return Promise.all([User, Report, InterviewSession, AuthSession, RequestLimit].map(model => model.init()));
}

async function connectDB(uri = process.env.MONGO_URI) {
  if (!uri?.trim()) throw new Error('MONGO_URI is required.');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await initModels();
}

// The driver can include credentials and hostnames in its error messages.
// Inspect the per-server causes and log only fixed troubleshooting text.
function connectionHint(error, uri = process.env.MONGO_URI) {
  const servers = error.reason?.servers;
  const errors = [error];
  if (servers instanceof Map) {
    for (const server of servers.values()) {
      if (server.error) errors.push(server.error);
    }
  }
  const causes = errors.flatMap(item => [item, item.cause]).filter(Boolean);
  if (causes.some(item => item.code === 18 || item.codeName === 'AuthenticationFailed' ||
      /bad auth|authentication failed/i.test(item.message))) {
    return 'MongoDB authentication failed. Check the database user, password and authSource in MONGO_URI.';
  }
  if (error.name === 'MongoParseError') return 'MongoDB could not parse MONGO_URI. Check its format.';
  if (causes.some(item => ['querySrv', 'queryTxt', 'getaddrinfo'].includes(item.syscall))) {
    return 'MongoDB DNS lookup failed. Check the cluster hostname in MONGO_URI and your network DNS.';
  }
  const tls = causes.some(item => /^ERR_(SSL|TLS)_|CERT|SELF_SIGNED/.test(item.code));
  const selection = ['MongooseServerSelectionError', 'MongoServerSelectionError'].includes(error.name);
  if (!selection && !tls) return null;

  const issue = tls ? 'MongoDB TLS handshake failed.' : 'MongoDB server selection timed out.';
  if (/\.mongodb\.net(?=[:/?]|$)/i.test(uri)) {
    return issue + ' Check your public IP in the Atlas project IP Access List, cluster status and network access.';
  }
  return issue + ' Check that MongoDB is running and reachable at the host and port in MONGO_URI.';
}

module.exports = { connectDB, initModels, connectionHint };
