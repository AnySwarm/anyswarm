#!/usr/bin/env node
import { lstat, mkdir, readFile, realpath, unlink } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';

const limit = 64 * 1024;
const [command, state, ...args] = process.argv.slice(2);
try {
  if (!command || !state) {
    throw new Error('Usage: node cli.mjs serve STATE PROJECT FILE.md... | submit STATE EVENT.json | status STATE [ID] | acknowledge STATE ID | stop STATE');
  }
  const directory = resolve(state);
  if (command === 'serve') {
    if (args.length < 2) throw new Error('Supply a project directory and at least one allowed Markdown path');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await verifyDirectory(directory);
    const child = spawn('flock', ['--exclusive', '--nonblock', '--no-fork', join(directory, 'daemon.lock'),
      process.execPath, fileURLToPath(import.meta.url), '_serve', directory, ...args], { stdio: 'inherit' });
    const stop = () => child.kill('SIGTERM');
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
    if (code === 1) process.stderr.write('SuperAgent could not start or another daemon owns this state.\n');
    process.exitCode = code;
  } else if (command === '_serve' && await ownsLock(directory)) {
    await serve(directory, args);
  } else if (['submit', 'status', 'acknowledge', 'stop'].includes(command)) {
    await verifyDirectory(directory);
    let input;
    if (command === 'submit') {
      const data = await readFile(args[0], 'utf8');
      if (Buffer.byteLength(data) > limit) throw new Error('Event file is too large');
      input = JSON.parse(data);
    }
    const response = await call(directory, { command, id: args[0], input }).catch(error => {
      if (command !== 'status' || !['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
      const store = openStore(join(directory, 'state.db'), { readOnly: true });
      try { return { daemon: 'offline', ...store.status(args[0]) }; }
      finally { store.close(); }
    });
    console.log(JSON.stringify(response, null, 2));
  } else {
    throw new Error('Unsupported command');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

async function verifyDirectory(directory) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) || directory !== await realpath(directory)) {
    throw new Error('State must be a private, owned directory without symlinks (mode 0700)');
  }
}

async function ownsLock(directory) {
  // util-linux flock --no-fork keeps its lock descriptor open across exec.
  const lockFile = join(directory, 'daemon.lock');
  const { readdir, readlink } = await import('node:fs/promises');
  const descriptors = await readdir('/proc/self/fd');
  const paths = await Promise.all(descriptors.map(fd => readlink('/proc/self/fd/' + fd).catch(() => null)));
  return paths.includes(lockFile);
}

async function serve(directory, [project, ...files]) {
  await verifyDirectory(directory);
  const socket = join(directory, 'daemon.sock');
  if (Buffer.byteLength(socket) > 100) throw new Error('Use a shorter state path for the Unix socket');
  await unlink(socket).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const { startDaemon } = await import('./daemon.mjs');
  const { piExecution } = await import('./pi.mjs');
  const execution = piExecution(directory);
  const daemon = await startDaemon({ directory, project, files, execution });
  let stopped;
  const server = createServer(stream => {
    stream.on('error', () => {});
    stream.setTimeout(190_000, () => stream.destroy());
    receive(stream, async request => {
      try {
        let result;
        switch (request.command) {
          case 'submit': result = await daemon.submit(request.input); break;
          case 'status': result = { ...daemon.status(request.id), configuration: execution.description }; break;
          case 'acknowledge': result = daemon.acknowledge(request.id); break;
          case 'stop':
            stream.setTimeout(0);
            result = await stop();
            break;
          default: throw new Error('Unsupported command');
        }
        stream.end(JSON.stringify({ result }) + '\n');
      } catch (error) {
        stream.end(JSON.stringify({ error: error.message }) + '\n');
      }
    }, error => stream.end(JSON.stringify({ error: error.message }) + '\n'));
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await stop();
    throw error;
  }
  process.once('SIGTERM', () => { stop().catch(() => { process.exitCode = 1; }); });
  process.once('SIGINT', () => { stop().catch(() => { process.exitCode = 1; }); });
  console.log(JSON.stringify({ daemon: 'running', pid: process.pid, ...execution.description }));

  function stop() {
    if (!stopped) {
      stopped = daemon.stop().finally(() => server.close());
    }
    return stopped;
  }
}

function receive(stream, accept, reject, maxBytes = limit) {
  let data = '';
  let done = false;
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    if (done) return;
    data += chunk;
    if (Buffer.byteLength(data) > maxBytes) {
      done = true;
      reject(new Error('Local request or response exceeds its limit'));
      return;
    }
    const newline = data.indexOf('\n');
    if (newline === -1) return;
    done = true;
    try { accept(JSON.parse(data.slice(0, newline))); } catch (error) { reject(error); }
  });
}

function call(directory, request) {
  return new Promise((resolve, reject) => {
    const stream = createConnection(join(directory, 'daemon.sock'));
    stream.on('error', reject);
    stream.on('end', () => reject(new Error('Daemon closed without a response')));
    if (request.command !== 'stop') {
      stream.setTimeout(30_000, () => stream.destroy(new Error('Daemon response timed out')));
    }
    stream.once('connect', () => stream.write(JSON.stringify(request) + '\n'));
    receive(stream, message => {
      if (message.error) reject(new Error(message.error)); else resolve(message.result);
      stream.end();
    }, error => { reject(error); stream.destroy(); }, 16 * 1024 * 1024);
  });
}
