const express = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const protect = require('../middleware/protect');
const { readSession, setSession, clearSession } = require('../services/authSession');
const { createDemo } = require('../services/demo');
const { limitAuth, limitLoginAccount } = require('../services/requestLimits');

const router = express.Router();
const dummyHash = bcrypt.hashSync('unused-account-password', 12);

function presentUser({ id, name, email, isDemo, demoExpiresAt }) {
  if (isDemo) return { id, name, isDemo, demoExpiresAt };
  return { id, name, email };
}

function credentials(body) {
  const { email, password } = body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string') return null;
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(normalized) || !password.length) return null;
  return { email: normalized, password };
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.post('/demo', limitAuth('demo'), async (req, res) => {
  const current = readSession(req);
  if (current && await AuthSession.exists({ _id: current.jti, userId: current.sub, expiresAt: { $gt: new Date() } })) {
    return res.status(409).json({ message: 'You are already signed in. Refresh to open your session.' });
  }
  const user = await createDemo();
  await setSession(req, res, user._id, user.demoExpiresAt);
  res.status(201).json({ success: true, user: presentUser(user) });
});

router.post('/register', limitAuth('register'), async (req, res) => {
  const input = credentials(req.body);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!input || input.password.length < 6 || Buffer.byteLength(input.password) > 72 || !name || name.length > 100) {
    return res.status(400).json({ message: 'Enter a name, a valid email, and a password between 6 characters and 72 bytes.' });
  }

  let user;
  try {
    user = await User.create({ ...input, name });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Email already registered.' });
    throw error;
  }
  await setSession(req, res, user._id);
  res.status(201).json({ success: true, user: presentUser(user) });
});

router.post('/login', limitAuth('login'), async (req, res) => {
  const input = credentials(req.body);
  if (!input) return res.status(400).json({ message: 'Enter a valid email and password.' });
  if (await limitLoginAccount(input.email, res)) return;

  const user = await User.findOne({ email: input.email }).select('+password');
  const matches = user ? await user.matchPassword(input.password) : await bcrypt.compare(input.password, dummyHash);
  if (!user || !matches) return res.status(401).json({ message: 'Invalid email or password.' });
  await setSession(req, res, user._id);
  res.json({ success: true, user: presentUser(user) });
});

router.get('/me', protect, (req, res) => res.json({ success: true, user: presentUser(req.user) }));

router.post('/logout', async (req, res) => {
  await clearSession(req, res);
  res.json({ success: true });
});

module.exports = router;
