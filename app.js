const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const pino = require('pino');
const pinoHttp = require('pino-http');
const mongoose = require('mongoose');
const auth = require('./routes/auth');
const reports = require('./routes/reports');
const interviews = require('./routes/interviews');

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

function createApp({ log = logger } = {}) {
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
  app.use(pinoHttp({
    logger: log,
    wrapSerializers: false,
    serializers: {
      req: req => ({ method: req.method }),
      res: res => ({ status: res.statusCode }),
      err: err => ({ type: err.name }),
    },
  }));
  app.use(helmet());
  app.use((req, res, next) => {
    const origin = req.get('Origin');
    if (origin && !origins.has(origin)) return res.status(403).json({ message: 'Origin is not allowed.' });
    next();
  });
  app.use(cors({ origin: [...origins], credentials: true }));
  app.use(express.json({ limit: '64kb', inflate: false }));

  app.use('/api/auth', auth);
  app.use('/api/reports', reports);
  app.use('/api/interviews', interviews);

  app.get('/api/health', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.set('Cache-Control', 'no-store');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
  });
  app.get('/', (_req, res) => res.send('AI Interview Pro backend running'));
  app.use((_req, res) => res.status(404).json({ message: 'Endpoint not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') return res.status(413).json({ message: 'Request body is too large.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON request.' });
    if (error.type === 'encoding.unsupported') return res.status(415).json({ message: 'Compressed request bodies are not supported.' });
    if (error.name === 'ValidationError') return res.status(400).json({ message: 'Invalid request details.' });
    req.log.error({ errorType: error.name, errorCode: error.code }, 'API request failed');
    res.status(500).json({ message: 'The server could not complete the request. Try again.' });
  });
  return app;
}

module.exports = { createApp, logger };
