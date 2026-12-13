const User = require('../models/User');
const { findSession } = require('../services/authSession');
const { demoUser } = require('../services/demo');

module.exports = async function protect(req, res, next) {
  const active = await findSession(req);
  if (!active) return res.status(401).json({ message: 'Sign in to continue.' });

  req.user = active.isDemo
    ? demoUser(active.userId, active.expiresAt)
    : await User.findById(active.userId).select('name email');
  if (!req.user) return res.status(401).json({ message: 'Your session expired. Sign in again.' });
  next();
};
