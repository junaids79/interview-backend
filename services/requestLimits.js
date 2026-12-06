const { createHash, randomUUID } = require('node:crypto');
const RequestLimit = require('../models/RequestLimit');

const minute = 60_000;
const hour = 60 * minute;

async function consume(scope, identifier, windowMs, allowance) {
  const now = Date.now();
  const window = Math.floor(now / windowMs);
  const end = (window + 1) * windowMs;
  const key = createHash('sha256').update(JSON.stringify([scope, identifier, window])).digest('hex');
  const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(end) } };
  let bucket;
  try {
    bucket = await RequestLimit.findOneAndUpdate({ _id: key }, update, { upsert: true, returnDocument: 'after' }).lean();
  } catch (error) {
    if (error.code !== 11000) throw error;
    bucket = await RequestLimit.findOneAndUpdate({ _id: key }, update, { returnDocument: 'after' }).lean();
  }
  return bucket && bucket.count <= allowance ? 0 : Math.ceil((end - now) / 1000);
}

function limited(res, retryAfter, message) {
  return res.set('Retry-After', String(retryAfter)).status(429).json({ message });
}

function limitAuth(action) {
  return async (req, res, next) => {
    const retryAfter = await consume('auth-' + action + '-ip', req.ip, 15 * minute, action === 'login' ? 60 : 20);
    if (retryAfter) return limited(res, retryAfter, 'Too many attempts. Try again in a few minutes.');
    next();
  };
}

async function limitLoginAccount(email, res) {
  const retryAfter = await consume('auth-login-account', email, 15 * minute, 10);
  if (!retryAfter) return false;
  limited(res, retryAfter, 'Too many sign-in attempts. Try again in a few minutes.');
  return true;
}

async function claimFeedback(userId) {
  const _id = 'feedback:' + userId;
  const lease = randomUUID();
  const now = new Date();
  try {
    await RequestLimit.updateOne({ _id, expiresAt: { $lte: now } }, {
      $set: { lease, expiresAt: new Date(now.getTime() + minute) },
    }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return null;
  }
  return () => RequestLimit.deleteOne({ _id, lease });
}

async function withFeedbackLimit(req, res, work) {
  const userId = req.user.id;
  const release = await claimFeedback(userId);
  if (!release) return res.status(409).json({ message: 'Feedback is already being generated. Try again shortly.' });
  try {
    const retryAfter = await consume('ai-feedback', userId, hour, 15);
    if (retryAfter) return limited(res, retryAfter, 'You reached your hourly feedback limit. Try again later.');
    return await work();
  } finally {
    try {
      await release();
    } catch (error) {
      req.log?.warn({ errorType: error.name }, 'Feedback lease will expire automatically');
    }
  }
}

module.exports = { limitAuth, limitLoginAccount, withFeedbackLimit };
