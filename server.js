require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const { connectDB, connectionHint } = require('./db');
const { createApp, logger } = require('./app');

let localMongo;
async function disconnectDB() {
  await localMongo?.stop(mongoose.connection);
  await mongoose.disconnect();
}

async function start() {
  if (Buffer.byteLength(process.env.JWT_SECRET?.trim() || '') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes.');
  }
  const app = createApp();
  if (process.argv.includes('--local')) {
    if (process.env.NODE_ENV === 'production' || process.env.RENDER === 'true') {
      throw new Error('Local MongoDB is only available in development.');
    }
    localMongo = await require('./scripts/localMongo').startLocalMongo();
    logger.info('Using a separate local MongoDB database. Atlas accounts and reports will not appear here.');
  }
  await connectDB(localMongo?.uri);
  const port = Number(process.env.PORT || 5000);
  const server = app.listen({ port, host: localMongo?.host });
  server.once('listening', () => logger.info({ port }, 'Interview API listening'));
  server.once('error', async error => {
    logger.error({ errorType: error.name, code: error.code }, 'Could not listen');
    await disconnectDB();
    process.exitCode = 1;
  });

  let stopping = false;
  const shutdown = signal => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Draining requests');
    const timeout = setTimeout(() => server.closeAllConnections(), 50_000).unref();
    server.close(async error => {
      clearTimeout(timeout);
      try {
        await disconnectDB();
      } catch (disconnectError) {
        logger.error({ errorType: disconnectError.name }, 'MongoDB disconnect failed');
        process.exitCode = 1;
      }
      if (error) process.exitCode = 1;
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch(async error => {
  let message = connectionHint(error, localMongo?.uri);
  if (/^(JWT_SECRET|MONGO_URI|TRUST_PROXY_HOPS|Local MongoDB) /.test(error.message)) message = error.message;
  if (error.code === 'ENOENT' && error.syscall?.startsWith('spawn')) {
    message = 'MongoDB executable missing. Install MongoDB Community Server or set MONGOD_PATH to mongod.';
  }
  logger.error({ errorType: error.name }, message || 'Interview API failed to start');
  await disconnectDB();
  process.exitCode = 1;
});
