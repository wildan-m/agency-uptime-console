#!/usr/bin/env node
// Downloads DynamoDB Local (AWS's official local build of DynamoDB) into .tools/dynamodb-local.
// The archive is checked against the SHA-256 that AWS publishes next to it before it is unpacked.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, '.tools', 'dynamodb-local');
const jar = join(target, 'DynamoDBLocal.jar');
const base = 'https://d1ni2b6xgvw0s0.cloudfront.net/v2.x/dynamodb_local_latest.tar.gz';

if (existsSync(jar) && !process.argv.includes('--force')) {
  console.log(`DynamoDB Local already present at ${jar}`);
  process.exit(0);
}

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} returned ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

mkdirSync(target, { recursive: true });
console.log('Downloading DynamoDB Local...');
const [archive, checksumFile] = await Promise.all([download(base), download(`${base}.sha256`)]);
const expected = checksumFile.toString('utf8').trim().split(/\s+/)[0].toLowerCase();
const actual = createHash('sha256').update(archive).digest('hex');
if (expected !== actual) {
  throw new Error(`Checksum mismatch for DynamoDB Local: expected ${expected}, got ${actual}`);
}

const tarball = join(target, 'dynamodb_local_latest.tar.gz');
writeFileSync(tarball, archive);
execFileSync('tar', ['-xzf', tarball, '-C', target], { stdio: 'inherit' });
rmSync(tarball);

if (!existsSync(jar)) throw new Error('DynamoDBLocal.jar not found after unpacking');
const size = (readFileSync(jar).length / 1024 / 1024).toFixed(1);
console.log(`DynamoDB Local ready (${size} MB jar, checksum verified).`);
