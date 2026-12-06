const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const { readSession } = require('../services/authSession');

module.exports = async function protect(req, res, next) {
  const session = readSession(req);
  if (!session) return res.status(401).json({ message: 'Sign in to continue.' });

  const active = await AuthSession.exists({ _id: session.jti, userId: session.sub, expiresAt: { $gt: new Date() } });
  if (!active) return res.status(401).json({ message: 'Your session expired. Sign in again.' });

  req.user = await User.findById(session.sub).select('name email');
  if (!req.user) return res.status(401).json({ message: 'Your session expired. Sign in again.' });
  next();
};
