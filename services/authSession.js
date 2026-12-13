const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { isObjectIdOrHexString } = require('mongoose');
const AuthSession = require('../models/AuthSession');

const cookieName = 'interview_session';
const lifetimeSeconds = 8 * 60 * 60;

function cookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production' || process.env.RENDER === 'true', sameSite: 'lax', path: '/api' };
}

function readSession(req) {
  const token = req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof decoded.jti === 'string' && isObjectIdOrHexString(decoded.sub)) return decoded;
  } catch {
    // Missing, invalid, and expired cookies all represent an unauthenticated request.
  }
  return null;
}

async function setSession(req, res, userId, demoExpiresAt) {
  const previous = readSession(req);
  if (previous) await AuthSession.deleteOne({ _id: previous.jti, userId: previous.sub });
  const jti = randomUUID();
  const now = Date.now();
  const expiresAt = demoExpiresAt ?? new Date(now + lifetimeSeconds * 1000);
  const expiresIn = Math.floor((expiresAt.getTime() - now) / 1000);
  const token = jwt.sign({}, process.env.JWT_SECRET, {
    algorithm: 'HS256', subject: userId.toString(), jwtid: jti, expiresIn,
  });
  await AuthSession.create({ _id: jti, userId, expiresAt, isDemo: Boolean(demoExpiresAt) });
  res.cookie(cookieName, token, { ...cookieOptions(), maxAge: expiresIn * 1000 });
}

async function clearSession(req, res) {
  const session = readSession(req);
  if (session) await AuthSession.deleteOne({ _id: session.jti, userId: session.sub });
  res.clearCookie(cookieName, cookieOptions());
}

module.exports = { readSession, setSession, clearSession };
