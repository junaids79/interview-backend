const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const pino = require('pino');
const requestLogging = require('./middleware/requestLogging');
const mongoose = require('mongoose');
const auth = require('./routes/auth');
const reports = require('./routes/reports');
const interviews = require('./routes/interviews');

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

function createApp({ log = logger, database = mongoose.connection } = {}) {
  const app = express();
  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  const origins = new Set((process.env.FRONTEND_ORIGINS ?? 'https://interview-frontend-wine.vercel.app')
    .split(',').map(origin => origin.trim()).filter(Boolean));
  if (!production) {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add('http://localhost:4173');
    origins.add('http://127.0.0.1:4173');
  }

  const trustProxy = process.env.TRUST_PROXY_HOPS ?? '0';
  if (!/^[0-4]$/.test(trustProxy)) throw new Error('TRUST_PROXY_HOPS must be an integer from 0 to 4.');
  app.set('trust proxy', Number(trustProxy));
  if (production && trustProxy === '0') {
    log.warn('TRUST_PROXY_HOPS is 0. Behind a proxy, users may share one IP login limit. Verify the proxy chain before changing this setting.');
  }
  app.use(requestLogging(log));
  app.use(helmet());
  app.use((req, res, next) => {
    const origin = req.get('Origin');
    if (origin && !origins.has(origin)) return res.status(403).json({ message: 'Origin is not allowed.' });
    next();
  });
  app.use(cors({ origin: [...origins], credentials: true, exposedHeaders: ['X-Request-ID'] }));
  app.use(express.json({ limit: '64kb', inflate: false }));

  for (const [prefix, router] of [['/api/auth', auth], ['/api/reports', reports], ['/api/interviews', interviews]]) {
    app.use(prefix, (_req, res, next) => {
      res.locals.routePrefix = prefix;
      next();
    }, router);
  }

  app.get('/api/health', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    let ready = false;
    if (database.readyState === 1) {
      try {
        const result = await database.db.command({ ping: 1 }, { timeoutMS: 1500 });
        ready = result.ok === 1;
      } catch {
        // A socket may have gone stale before Mongoose notices a disconnect.
        res.locals.failure = { errorType: 'DatabasePingFailed' };
      }
    }
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
  });
  app.get('/', (_req, res) => res.send('AI Interview Analyzer backend running'));
  app.use((_req, res) => res.status(404).json({ message: 'Endpoint not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') return res.status(413).json({ message: 'Request body is too large.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON request.' });
    if (error.type === 'encoding.unsupported') return res.status(415).json({ message: 'Compressed request bodies are not supported.' });
    if (error.name === 'ValidationError') return res.status(400).json({ message: 'Invalid request details.' });
    // Log once on response completion. Driver errors can contain credentials or user data.
    res.locals.failure = {
      errorType: /^[A-Za-z]{1,48}Error$/.test(error.name) ? error.name : 'Error',
      errorCode: Number.isInteger(error.code) || (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,48}$/.test(error.code))
        ? error.code : undefined,
    };
    res.set('Cache-Control', 'no-store').status(500).json({
      message: 'The server could not complete the request. Try again.', requestId: req.id,
    });
  });
  return app;
}

module.exports = { createApp, logger };
