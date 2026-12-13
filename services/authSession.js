const { createHash, randomBytes } = require('node:crypto');
const AuthSession = require('../models/AuthSession');

const cookieName = 'interview_session';
const lifetimeSeconds = 8 * 60 * 60;

function cookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production' || process.env.RENDER === 'true', sameSite: 'lax', path: '/api' };
}

// Only the browser holds the bearer token. A database ID cannot be used as a cookie.
function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function sessionId(req) {
  const token = req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return digest(token);
}

async function findSession(req) {
  const id = sessionId(req);
  if (!id) return null;
  // MongoDB may not have removed an expired document yet.
  return AuthSession.findOne({ _id: id, expiresAt: { $gt: new Date() } }).lean();
}

async function revokeSession(req) {
  const id = sessionId(req);
  if (id) await AuthSession.deleteOne({ _id: id });
}

async function setSession(req, res, userId, demoExpiresAt) {
  await revokeSession(req);
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = demoExpiresAt ?? new Date(now + lifetimeSeconds * 1000);
  await AuthSession.create({ _id: digest(token), userId, expiresAt, isDemo: Boolean(demoExpiresAt) });
  res.cookie(cookieName, token, { ...cookieOptions(), maxAge: expiresAt.getTime() - now });
}

async function clearSession(req, res) {
  await revokeSession(req);
  res.clearCookie(cookieName, cookieOptions());
}

module.exports = { findSession, setSession, clearSession };
