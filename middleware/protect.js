const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const { readSession } = require('../services/authSession');
const { demoUser } = require('../services/demo');

module.exports = async function protect(req, res, next) {
  const session = readSession(req);
  if (!session) return res.status(401).json({ message: 'Sign in to continue.' });

  const active = await AuthSession.findOne({ _id: session.jti, userId: session.sub, expiresAt: { $gt: new Date() } }).lean();
  if (!active) return res.status(401).json({ message: 'Your session expired. Sign in again.' });

  req.user = active.isDemo
    ? demoUser(active.userId, active.expiresAt)
    : await User.findById(session.sub).select('name email');
  if (!req.user) return res.status(401).json({ message: 'Your session expired. Sign in again.' });
  next();
};
