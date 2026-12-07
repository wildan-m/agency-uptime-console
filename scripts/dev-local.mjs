#!/usr/bin/env node
// Starts the whole stack locally with no AWS account:
//   DynamoDB Local (port 3422) -> local API, token issuer and schedules (3421) -> Next.js console (3420)
// Ctrl+C stops all three.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORTS = { console: 3420, api: 3421, dynamodb: 3422 };
const children = [];
let stopping = false;

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function waitFor(check, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${label} did not start within ${Math.round(timeoutMs / 1000)}s`);
}

function start(name, command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const prefix = `[${name}]`;
  const forward = (stream, target) => {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk.toString()).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) target.write(`${line.startsWith('[') ? '' : `${prefix} `}${line}\n`);
    });
  };
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`${prefix} exited with code ${code}; stopping the stack.`);
      stop(1);
    }
  });
  children.push(child);
  return child;
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children.reverse()) if (child.exitCode === null) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1500).unref();
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

for (const [name, port] of Object.entries(PORTS)) {
  if (await portInUse(port)) {
    console.error(`Port ${port} (${name}) is already in use. Stop whatever is listening there and run again.`);
    process.exit(1);
  }
}

const jar = join(root, '.tools', 'dynamodb-local', 'DynamoDBLocal.jar');
if (!existsSync(jar)) {
  const fetched = spawnSync(process.execPath, [join(root, 'scripts', 'fetch-dynamodb-local.mjs')], { stdio: 'inherit' });
  if (fetched.status !== 0) process.exit(fetched.status ?? 1);
}
const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
if (java.status !== 0) {
  console.error('Java 17 or newer is needed for DynamoDB Local. Install a JDK and run again.');
  process.exit(1);
}

console.log('Starting DynamoDB Local (in memory)...');
start('dynamodb', 'java', [
  `-Djava.library.path=${join(root, '.tools', 'dynamodb-local', 'DynamoDBLocal_lib')}`,
  '-jar',
  jar,
  '-inMemory',
  '-sharedDb',
  '-disableTelemetry',
  '-port',
  String(PORTS.dynamodb),
]);
await waitFor(() => portInUse(PORTS.dynamodb), 'DynamoDB Local', 30_000);

const bin = (name) => join(root, 'node_modules', '.bin', name);
start('api', bin('tsx'), ['services/api/src/local/server.ts'], {
  env: { ...process.env, API_PORT: String(PORTS.api), DYNAMODB_ENDPOINT: `http://localhost:${PORTS.dynamodb}`, CONSOLE_URL: `http://localhost:${PORTS.console}` },
});
await waitFor(async () => {
  try {
    return (await fetch(`http://localhost:${PORTS.api}/health`)).ok;
  } catch {
    return false;
  }
}, 'Local API', 180_000);

start('console', bin('next'), ['dev', '--port', String(PORTS.console)], {
  cwd: join(root, 'apps', 'console'),
  env: {
    ...process.env,
    API_URL: `http://localhost:${PORTS.api}`,
    AUTH_MODE: 'local',
    LOCAL_IDP_URL: `http://localhost:${PORTS.api}/local-idp`,
    NEXT_TELEMETRY_DISABLED: '1',
  },
});
await waitFor(() => portInUse(PORTS.console), 'Console', 60_000);
console.log(`\nConsole: http://localhost:${PORTS.console}  (API http://localhost:${PORTS.api}, DynamoDB Local http://localhost:${PORTS.dynamodb})\n`);
