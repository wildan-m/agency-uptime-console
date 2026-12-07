import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';

/** Integration tests run against DynamoDB Local, started once for the whole run on its own port. */
const root = resolve(import.meta.dirname, '../../../..');
const PORT = Number(process.env.TEST_DYNAMODB_PORT ?? 3433);

const listening = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createConnection({ port, host: '127.0.0.1' });
    s.once('connect', () => {
      s.destroy();
      done(true);
    });
    s.once('error', () => done(false));
  });

export default async function setup(project: TestProject) {
  const dir = join(root, '.tools', 'dynamodb-local');
  if (!existsSync(join(dir, 'DynamoDBLocal.jar'))) {
    const r = spawnSync(process.execPath, [join(root, 'scripts', 'fetch-dynamodb-local.mjs')], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('Could not fetch DynamoDB Local');
  }
  if (await listening(PORT)) throw new Error(`Port ${PORT} is busy; set TEST_DYNAMODB_PORT to a free port`);
  const child: ChildProcess = spawn(
    'java',
    [`-Djava.library.path=${join(dir, 'DynamoDBLocal_lib')}`, '-jar', join(dir, 'DynamoDBLocal.jar'), '-inMemory', '-disableTelemetry', '-port', String(PORT)],
    { stdio: 'ignore' },
  );
  const deadline = Date.now() + 30_000;
  while (!(await listening(PORT))) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('DynamoDB Local did not start (is Java 17+ installed?)');
    await new Promise((r) => setTimeout(r, 200));
  }
  project.provide('dynamoEndpoint', `http://127.0.0.1:${PORT}`);
  return () => {
    child.kill('SIGTERM');
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    dynamoEndpoint: string;
  }
}
