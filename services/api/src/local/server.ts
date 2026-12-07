import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';

/**
 * Local runner: the Lambda handlers behind a plain HTTP server, with DynamoDB Local for the table,
 * DuckDB over Parquet files for S3 and Athena, a local token issuer for Cognito and an outbox file
 * for SES and Slack. Started by `npm run dev:local` from the repository root.
 */

const root = resolve(import.meta.dirname, '../../../..');
const dataDir = resolve(root, '.data');
const API_PORT = Number(process.env.API_PORT ?? 3421);
const CONSOLE_URL = process.env.CONSOLE_URL ?? 'http://localhost:3420';
const ISSUER = `http://localhost:${API_PORT}/local-idp`;
const CLIENT_ID = 'local-console-client';

Object.assign(process.env, {
  TABLE_NAME: process.env.TABLE_NAME ?? 'UptimeConsoleLocal',
  AWS_REGION: process.env.AWS_REGION ?? 'eu-west-1',
  DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://localhost:3422',
  HISTORY_ENGINE: 'duckdb',
  NOTIFIER: 'outbox',
  OUTBOX_FILE: resolve(dataDir, 'outbox.ndjson'),
  ARCHIVE_DIR: resolve(dataDir, 'archive'),
  DIRECTORY: 'local',
  LOCAL_DIRECTORY_FILE: resolve(dataDir, 'users.json'),
  CONSOLE_URL,
  AUTH_ISSUER: ISSUER,
  AUTH_CLIENT_ID: CLIENT_ID,
  AUTH_JWKS_URL: `${ISSUER}/.well-known/jwks.json`,
  LOG_REQUESTS: process.env.LOG_REQUESTS ?? '0',
});

const { config } = await import('../config.js');
const { LocalArchive } = await import('../archive/local-archive.js');
const { createApiHandler } = await import('../api/router.js');
const { routes } = await import('../api/routes.js');
const { evaluateAll } = await import('../alerting/evaluator.js');
const { runProbeRound } = await import('../probe/probe-runner.js');
const { SimulatedNetwork } = await import('../probe/simulated-network.js');
const { provide, services } = await import('../services.js');
const { floorToMinute, TIME } = await import('../domain/ids.js');
const { incidents, profiles, REGIONS, TENANTS, USERS, LOCAL_PASSWORD } = await import('./fixtures.js');
const TENANT_NAMES = new Map(TENANTS.map((t) => [t.tenantId, t.name]));
const { createLocalIdp } = await import('./idp.js');
const { LocalDirectory } = await import('./users.js');
const { recreateTable, waitForDynamo } = await import('./table.js');
const { seed } = await import('./seed.js');
const { db } = await import('../data/dynamo.js');
const { keys } = await import('../domain/keys.js');
const { UpdateCommand } = await import('@aws-sdk/lib-dynamodb');

const cfg = config();
const log = (msg: string) => console.log(`[api] ${msg}`);

if (!(await waitForDynamo())) {
  console.error(`[api] DynamoDB Local is not answering at ${cfg.dynamoEndpoint}. Start the stack with "npm run dev:local".`);
  process.exit(1);
}

const anchorMs = floorToMinute(Date.now());
const network = new SimulatedNetwork(profiles(anchorMs), incidents(anchorMs));
const archive = await LocalArchive.open(cfg.archiveDir);

log(`DynamoDB Local at ${cfg.dynamoEndpoint}: creating table ${cfg.tableName}`);
await recreateTable();
await archive.clear();
log('Seeding 30 days of probe history (DynamoDB rollups + Parquet archive)...');
const seeded = await seed({
  anchorMs,
  network,
  archive,
  outboxFile: cfg.outboxFile,
  usersFile: cfg.localDirectoryFile,
  consoleUrl: CONSOLE_URL,
});
log(
  `Seeded ${seeded.dynamoItems} DynamoDB items, ${seeded.archiveRows} archived probe results in ${await archive.fileCount()} Parquet files, ` +
    `${seeded.alertEvents} alert events and ${seeded.outboxMessages} outbox messages in ${seeded.seconds}s`,
);

provide({ history: archive, archive, directory: new LocalDirectory(cfg.localDirectoryFile), now: () => Date.now() });

const idp = await createLocalIdp({ issuer: ISSUER, clientId: CLIENT_ID, keyFile: resolve(dataDir, 'idp-key.json'), usersFile: cfg.localDirectoryFile });
const api = createApiHandler(routes);

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(body === null ? '' : JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${API_PORT}`);
  const method = req.method ?? 'GET';

  if (url.pathname === '/health') {
    return send(res, 200, { ok: true, dynamodb: `DynamoDB Local (${cfg.dynamoEndpoint}, in memory)`, history: 'DuckDB over local Parquet', seededAt: new Date(anchorMs).toISOString() });
  }
  if (url.pathname === '/local-idp/.well-known/jwks.json') return send(res, 200, idp.jwks());
  if (url.pathname === '/local-idp/accounts') {
    // Local sign-in helper for the login page. Exists only in the local runner.
    return send(res, 200, {
      password: LOCAL_PASSWORD,
      accounts: USERS.map((u) => ({ email: u.email, name: u.name, role: u.role, tenant: TENANT_NAMES.get(u.tenantId) ?? u.tenantId })),
    });
  }
  if (url.pathname === '/local-idp/.well-known/openid-configuration') {
    return send(res, 200, { issuer: ISSUER, jwks_uri: `${ISSUER}/.well-known/jwks.json`, token_endpoint: `${ISSUER}/token` });
  }
  if (url.pathname === '/local-idp/token' && method === 'POST') {
    let body: { username?: string; password?: string };
    try {
      body = JSON.parse(await readBody(req)) as typeof body;
    } catch {
      return send(res, 400, { error: 'invalid_request' });
    }
    const result = await idp.signIn(String(body.username ?? ''), String(body.password ?? ''));
    if (!result) return send(res, 401, { error: 'NotAuthorizedException', message: 'Incorrect username or password.' });
    await db().send(
      new UpdateCommand({
        TableName: cfg.tableName,
        Key: keys.member(result.user.tenantId, result.user.userId),
        UpdateExpression: 'SET lastSignInAt = :at',
        ExpressionAttributeValues: { ':at': new Date().toISOString() },
      }),
    );
    return send(res, 200, { access_token: result.token, token_type: 'Bearer', expires_in: result.expiresIn });
  }

  if (url.pathname.startsWith('/v1/')) {
    const body = method === 'GET' || method === 'HEAD' ? '' : await readBody(req);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(',') : v;
    const event = {
      version: '2.0',
      routeKey: '$default',
      rawPath: url.pathname,
      rawQueryString: url.search.slice(1),
      headers,
      queryStringParameters: Object.fromEntries(url.searchParams),
      requestContext: {
        requestId: randomUUID(),
        http: { method, path: url.pathname, protocol: 'HTTP/1.1', sourceIp: req.socket.remoteAddress ?? '', userAgent: headers['user-agent'] ?? '' },
      },
      body: body || undefined,
      isBase64Encoded: false,
    } as unknown as APIGatewayProxyEventV2;
    const out = await api(event);
    res.writeHead(out.statusCode ?? 200, (out.headers ?? {}) as Record<string, string>);
    return res.end(out.statusCode === 204 ? '' : (out.body ?? ''));
  }
  return send(res, 404, { error: 'Not found.' });
}

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error('[api] request failed', err);
    if (!res.headersSent) send(res, 500, { error: 'Local server error.' });
  });
});
await new Promise<void>((done) => server.listen(API_PORT, '127.0.0.1', done));

/**
 * Probe and evaluator on the same one-minute cadence as the EventBridge schedules. Minutes missed
 * while seeding are caught up first, so the series has no gap at start-up.
 */
let lastRound = anchorMs;
let rounds = 0;
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const current = floorToMinute(Date.now());
    let recorded = 0;
    let failed = 0;
    for (let m = lastRound + TIME.MINUTE_MS; m <= current; m += TIME.MINUTE_MS) {
      for (const region of REGIONS) {
        const s = await runProbeRound({ region, network, sink: archive, atMs: m });
        recorded += s.recorded;
        failed += s.failed;
      }
      lastRound = m;
      rounds += 1;
    }
    const evaluations = await evaluateAll(Date.now(), { notifier: services().notifier, consoleUrl: CONSOLE_URL });
    const transitions = evaluations.reduce((s, e) => s + e.transitions, 0);
    if (rounds % 5 === 0) await archive.flush();
    if (recorded || transitions) log(`probe: ${recorded} results (${failed} failed); evaluator: ${transitions} alert transitions`);
  } catch (err) {
    console.error('[api] scheduled run failed', err);
  } finally {
    busy = false;
  }
}
setTimeout(() => {
  void tick();
  setInterval(() => void tick(), TIME.MINUTE_MS);
}, TIME.MINUTE_MS - (Date.now() % TIME.MINUTE_MS) + 2000);

log(`Local API ready on http://localhost:${API_PORT} (token issuer ${ISSUER})`);
log(`Sign in at ${CONSOLE_URL}/login, password for every account: ${LOCAL_PASSWORD}`);
for (const u of USERS) log(`  ${u.email.padEnd(24)} ${u.role.padEnd(9)} ${u.tenantId}`);

async function shutdown() {
  log('Stopping: writing buffered archive rows');
  server.close();
  try {
    await archive.flush();
  } finally {
    archive.close();
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
