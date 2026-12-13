const { spawn } = require('node:child_process');
const { existsSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

const host = '127.0.0.1';
const port = 27018;
const uri = `mongodb://${host}:${port}/ai_interview_dev`;

async function startLocalMongo() {
  const windowsBin = join(process.env.ProgramFiles || 'C:\\Program Files', 'MongoDB', 'Server', '8.0', 'bin', 'mongod.exe');
  const executable = process.env.MONGOD_PATH || (existsSync(windowsBin) ? windowsBin : 'mongod');
  const directory = join(__dirname, '..', '.local-mongo');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const child = spawn(executable, ['--dbpath', directory, '--bind_ip', host, '--port', String(port)], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });

  // Wait for our own mongod to bind. Never silently reuse another process on this port.
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill(), 30_000);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Local MongoDB failed to start. Check port 27018 and the .local-mongo directory.')));
      lines.on('line', line => {
        if (/"id"\s*:\s*23016\b/.test(line)) resolve(); // MongoDB "Waiting for connections"
      });
    });
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.stdout.resume();
  }

  async function stop(connection) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (connection.readyState === 1) {
      try {
        await connection.db.admin().command({ shutdown: 1, timeoutSecs: 1 });
      } catch (error) {
        // A successful MongoDB shutdown closes the connection before replying.
        if (error.name !== 'MongoNetworkError') child.kill();
      }
    } else {
      child.kill();
    }
  }

  return { uri, host, stop };
}

module.exports = { startLocalMongo };
