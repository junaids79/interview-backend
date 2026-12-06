require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const { connectDB } = require('./db');
const { createApp, logger } = require('./app');

async function start() {
  if (Buffer.byteLength(process.env.JWT_SECRET?.trim() || '') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes.');
  }
  const app = createApp();
  await connectDB();
  const port = Number(process.env.PORT || 5000);
  const server = app.listen(port, () => logger.info({ port }, 'Interview API listening'));
  server.once('error', async error => {
    logger.error({ errorType: error.name, code: error.code }, 'Could not listen');
    await mongoose.disconnect();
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
        await mongoose.disconnect();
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
  const configError = /^(JWT_SECRET|MONGO_URI|TRUST_PROXY_HOPS) /.test(error.message);
  logger.error({ errorType: error.name }, configError ? error.message : 'Interview API failed to start');
  await mongoose.disconnect();
  process.exitCode = 1;
});
