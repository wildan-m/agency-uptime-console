import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HistoryQuery } from '../../src/archive/history.js';
import { createApiHandler } from '../../src/api/router.js';
import { routes } from '../../src/api/routes.js';
import type { Role } from '../../src/auth/context.js';
import { getRule } from '../../src/data/alerts-repo.js';
import { batchPut } from '../../src/data/dynamo.js';
import { recordProbeResult } from '../../src/data/metrics-repo.js';
import { systemScope } from '../../src/data/scope.js';
import { floorToMinute } from '../../src/domain/ids.js';
import { keys } from '../../src/domain/keys.js';
import { buildOutboxEntry } from '../../src/notify/outbox.js';
import { provide } from '../../src/services.js';
import { useFreshTable } from '../helpers/table.js';
import { AUTH, keyMaterial, token } from '../helpers/tokens.js';

const NOW = floorToMinute(Date.now());
const historyQueries: HistoryQuery[] = [];
const directoryCalls: string[] = [];
const exercised = new Set<string>();
let api: ReturnType<typeof createApiHandler>;
let mint: (tenant: string, sub: string, role: Role) => Promise<string>;

function tenantItems(t: string, name: string, checks: string[], users: Array<[string, Role]>) {
  const items: Record<string, unknown>[] = [
    { ...keys.tenantRegistry(t), name },
    { ...keys.tenantProfile(t), tenantId: t, name, plan: 'standard', timezone: 'UTC' },
    { ...keys.site(t, 'web'), siteId: 'web', name: 'Web', environment: 'production' },
    { ...keys.channel(t, 'ops'), channelId: 'ops', type: 'email', name: `${name} ops`, target: `ops@${t}.test`, secretRef: null },
    {
      ...keys.alertRule(t, `${t}-rule`),
      ruleId: `${t}-rule`,
      name: `${name} latency`,
      checkId: '*',
      kind: 'latency_p95',
      threshold: 500,
      windowMinutes: 5,
      forMinutes: 0,
      cooldownMinutes: 10,
      severity: 'critical',
      channelIds: ['ops'],
      enabled: true,
      updatedAt: new Date(NOW).toISOString(),
      updatedBy: 'seed',
    },
    {
      ...keys.alertState(t, `${t}-rule`, checks[0]!),
      ruleId: `${t}-rule`,
      checkId: checks[0],
      state: 'firing',
      since: new Date(NOW - 600_000).toISOString(),
      pendingSince: null,
      lastValue: 900,
      lastEvaluatedAt: null,
      lastFiringNotifiedAt: null,
      lastResolvedNotifiedAt: null,
      episodeNotified: true,
      version: 3,
    },
    {
      ...keys.alertEvent(t, NOW - 600_000, `${t}-rule`, checks[0]!),
      atMs: NOW - 600_000,
      ruleId: `${t}-rule`,
      checkId: checks[0],
      from: 'ok',
      to: 'firing',
      value: 900,
      notify: 'firing',
      suppressed: false,
      ruleName: `${name} latency`,
      checkName: checks[0],
      severity: 'critical',
      deliveredTo: [`${name} ops`],
    },
    { ...keys.audit(t, NOW - 60_000, `${t}-audit`), at: new Date(NOW - 60_000).toISOString(), actor: `admin@${t}.test`, action: 'rule.updated', detail: name },
  ];
  for (const c of checks) {
    items.push({
      ...keys.check(t, c),
      ...keys.checkIndex(t, c),
      checkId: c,
      siteId: 'web',
      name: `${name} ${c}`,
      url: `https://${c}.${t}.test/`,
      method: 'GET',
      expectedStatus: 200,
      timeoutMs: 5000,
      latencyBudgetMs: 400,
      regions: ['eu-west-1'],
      enabled: true,
    });
  }
  for (const [sub, role] of users) items.push({ ...keys.member(t, sub), userId: sub, name: `${t} ${role}`, email: `${sub}@agency.test`, role, lastSignInAt: null });
  return items;
}

function event(method: string, path: string, bearer: string | null, body?: unknown): APIGatewayProxyEventV2 {
  const url = new URL(path, 'http://api.test');
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    queryStringParameters: Object.fromEntries(url.searchParams),
    requestContext: { requestId: 'test', stage: '$default', http: { method } },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
}

async function call(routeKey: string, method: string, path: string, bearer: string | null, body?: unknown) {
  exercised.add(routeKey);
  const res = (await api(event(method, path, bearer, body))) as APIGatewayProxyStructuredResultV2;
  return { status: res.statusCode!, body: res.body ? JSON.parse(res.body) : null };
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'outbox-'));
  process.env.OUTBOX_FILE = join(dir, 'outbox.ndjson');
  await useFreshTable();
  await batchPut([
    ...tenantItems('tenant-a', 'Alpha', ['shared-check', 'a-only'], [['a-admin', 'admin'], ['a-viewer', 'viewer']]),
    ...tenantItems('tenant-b', 'Beta', ['shared-check'], [['b-admin', 'admin'], ['b-operator', 'operator'], ['b-viewer', 'viewer']]),
  ]);
  for (const t of ['tenant-a', 'tenant-b']) {
    await recordProbeResult({ tenantId: t, checkId: 'shared-check', region: 'eu-west-1', atMs: NOW - 60_000, ok: true, statusCode: 200, latencyMs: t === 'tenant-a' ? 111 : 222, error: null, tlsExpiresAt: null, remoteIp: '192.0.2.1' });
  }
  const channel = { channelId: 'ops', type: 'email' as const, name: 'ops', target: 'ops@x.test', secretRef: null };
  const msg = (tenantId: string) => ({ tenantId, tenantName: tenantId, ruleName: 'r', ruleDescription: 'd', checkName: 'c', checkUrl: 'u', severity: 'critical' as const, kind: 'firing' as const, value: 'v', atMs: NOW, consoleLink: 'l', fingerprint: tenantId });
  await writeFile(process.env.OUTBOX_FILE, [buildOutboxEntry(channel, msg('tenant-a'), 'a-1'), buildOutboxEntry(channel, msg('tenant-b'), 'b-1')].map((e) => JSON.stringify(e)).join('\n'));

  provide({
    now: () => NOW,
    history: {
      run: async (q) => {
        historyQueries.push(q);
        return [];
      },
    },
    directory: {
      setRole: async (tenantId, userId, role) => {
        directoryCalls.push(`${tenantId}/${userId}/${role}`);
      },
    },
  });
  const { privateKey, getKey } = await keyMaterial();
  api = createApiHandler(routes, { auth: AUTH, getKey });
  mint = (tenant, sub, role) => token(privateKey, { tenant, sub, groups: [role] });
});

describe('tenant isolation on every endpoint (caller: admin of tenant-b, targets: tenant-a)', () => {
  let b: string;
  beforeAll(async () => {
    b = await mint('tenant-b', 'b-admin', 'admin');
  });

  it('GET /v1/me answers for the token tenant, whatever the query says', async () => {
    const r = await call('GET /v1/me', 'GET', '/v1/me?tenantId=tenant-a', b);
    expect(r.body.tenant.tenantId).toBe('tenant-b');
  });

  it('GET /v1/overview lists only the caller tenant checks', async () => {
    const r = await call('GET /v1/overview', 'GET', '/v1/overview?tenantId=tenant-a', b);
    expect(r.body.tenant.name).toBe('Beta');
    expect(r.body.checks.map((c: { checkId: string }) => c.checkId)).toEqual(['shared-check']);
    expect(r.body.checks[0].lastLatencyMs).toBe(222);
  });

  it('GET /v1/checks/{checkId} returns 404 for another tenant check', async () => {
    expect((await call('GET /v1/checks/{checkId}', 'GET', '/v1/checks/a-only', b)).status).toBe(404);
    const own = await call('GET /v1/checks/{checkId}', 'GET', '/v1/checks/shared-check?tenantId=tenant-a', b);
    expect(own.body.check.name).toBe('Beta shared-check');
  });

  it('GET /v1/checks/{checkId}/series is scoped, and the archive query is pinned to the token tenant', async () => {
    expect((await call('GET /v1/checks/{checkId}/series', 'GET', '/v1/checks/a-only/series', b)).status).toBe(404);
    const r = await call('GET /v1/checks/{checkId}/series', 'GET', '/v1/checks/shared-check/series?range=30d&tenantId=tenant-a', b);
    expect(r.status).toBe(200);
    expect(historyQueries.at(-1)!.params[0]).toBe('tenant-b');
    expect(['athena', 'duckdb']).toContain(r.body.archiveEngine);
    const minutes = await call('GET /v1/checks/{checkId}/series', 'GET', '/v1/checks/shared-check/series?range=1h', b);
    expect(minutes.body.archiveEngine).toBeUndefined();
    expect(minutes.body.points.filter((p: { probes: number }) => p.probes > 0)).toHaveLength(1);
    expect(minutes.body.points.find((p: { probes: number }) => p.probes > 0).p95).toBeGreaterThan(200);
  });

  it('GET /v1/alerts/active shows only the caller tenant alerts', async () => {
    const r = await call('GET /v1/alerts/active', 'GET', '/v1/alerts/active?tenantId=tenant-a', b);
    expect(r.body.alerts.map((a: { ruleId: string }) => a.ruleId)).toEqual(['tenant-b-rule']);
  });

  it('GET /v1/alerts/rules and GET /v1/alerts/rules/{ruleId} never reach another tenant rule', async () => {
    const list = await call('GET /v1/alerts/rules', 'GET', '/v1/alerts/rules', b);
    expect(list.body.rules.map((r: { ruleId: string }) => r.ruleId)).toEqual(['tenant-b-rule']);
    expect((await call('GET /v1/alerts/rules/{ruleId}', 'GET', '/v1/alerts/rules/tenant-a-rule', b)).status).toBe(404);
  });

  it('POST /v1/alerts/rules ignores a tenant id in the body and cannot point at another tenant check', async () => {
    const body = { tenantId: 'tenant-a', name: 'Injected rule', checkId: 'shared-check', kind: 'availability', threshold: 99, windowMinutes: 5, forMinutes: 1, cooldownMinutes: 5, severity: 'warning', channelIds: ['ops'] };
    const created = await call('POST /v1/alerts/rules', 'POST', '/v1/alerts/rules?tenantId=tenant-a', b, body);
    expect(created.status).toBe(201);
    const id = created.body.rule.ruleId as string;
    expect(await getRule(systemScope('tenant-b'), id)).not.toBeNull();
    expect(await getRule(systemScope('tenant-a'), id)).toBeNull();
    const foreign = await call('POST /v1/alerts/rules', 'POST', '/v1/alerts/rules', b, { ...body, checkId: 'a-only' });
    expect(foreign).toMatchObject({ status: 400, body: { error: 'Unknown check.' } });
  });

  it('PUT and DELETE /v1/alerts/rules/{ruleId} return 404 for another tenant rule and leave it intact', async () => {
    const body = { name: 'Hijack', checkId: '*', kind: 'latency_p95', threshold: 100, windowMinutes: 5, forMinutes: 0, cooldownMinutes: 0, severity: 'critical', channelIds: [] };
    expect((await call('PUT /v1/alerts/rules/{ruleId}', 'PUT', '/v1/alerts/rules/tenant-a-rule', b, body)).status).toBe(404);
    expect((await call('DELETE /v1/alerts/rules/{ruleId}', 'DELETE', '/v1/alerts/rules/tenant-a-rule', b)).status).toBe(404);
    expect((await getRule(systemScope('tenant-a'), 'tenant-a-rule'))?.name).toBe('Alpha latency');
  });

  it('GET /v1/alerts/events returns only the caller tenant history', async () => {
    const all = await call('GET /v1/alerts/events', 'GET', '/v1/alerts/events?tenantId=tenant-a', b);
    expect(all.body.events.map((e: { ruleId: string }) => e.ruleId)).toEqual(['tenant-b-rule']);
    const foreign = await call('GET /v1/alerts/events', 'GET', '/v1/alerts/events?checkId=a-only', b);
    expect(foreign.body.events).toEqual([]);
  });

  it('GET /v1/channels lists only the caller tenant channels', async () => {
    const r = await call('GET /v1/channels', 'GET', '/v1/channels', b);
    expect(r.body.channels.map((c: { name: string }) => c.name)).toEqual(['Beta ops']);
  });

  it('GET /v1/admin/members and GET /v1/admin/audit stay inside the tenant', async () => {
    const members = await call('GET /v1/admin/members', 'GET', '/v1/admin/members?tenantId=tenant-a', b);
    expect(members.body.members.map((m: { userId: string }) => m.userId).sort()).toEqual(['b-admin', 'b-operator', 'b-viewer']);
    const audit = await call('GET /v1/admin/audit', 'GET', '/v1/admin/audit', b);
    expect(audit.body.entries.every((e: { actor: string }) => !e.actor.includes('tenant-a'))).toBe(true);
  });

  it('PUT /v1/admin/members/{userId}/role cannot change a member of another tenant', async () => {
    const r = await call('PUT /v1/admin/members/{userId}/role', 'PUT', '/v1/admin/members/a-viewer/role', b, { role: 'admin' });
    expect(r.status).toBe(404);
    expect(directoryCalls).toEqual([]);
    const own = await call('PUT /v1/admin/members/{userId}/role', 'PUT', '/v1/admin/members/b-viewer/role', b, { role: 'operator' });
    expect(own.body.member.role).toBe('operator');
    expect(directoryCalls).toEqual(['tenant-b/b-viewer/operator']);
  });

  it('GET /v1/outbox shows only the caller tenant messages', async () => {
    const r = await call('GET /v1/outbox', 'GET', '/v1/outbox?tenantId=tenant-a', b);
    expect(r.body.messages.map((m: { id: string }) => m.id)).toEqual(['b-1']);
  });

  it('covered every route', () => {
    expect([...exercised].sort()).toEqual(routes.map((r) => `${r.method} ${r.path}`).sort());
  });
});

describe('roles and authentication through the API', () => {
  it('rejects calls without a valid token', async () => {
    expect((await call('-', 'GET', '/v1/overview', null)).status).toBe(401);
    expect((await call('-', 'GET', '/v1/overview', 'not-a-jwt')).status).toBe(401);
  });

  it('lets viewers read but not change rules', async () => {
    const viewer = await mint('tenant-b', 'b-viewer', 'viewer');
    expect((await call('-', 'GET', '/v1/alerts/rules', viewer)).status).toBe(200);
    const r = await call('-', 'POST', '/v1/alerts/rules', viewer, {});
    expect(r).toMatchObject({ status: 403 });
  });

  it('lets operators change rules but not people', async () => {
    const operator = await mint('tenant-b', 'b-operator', 'operator');
    expect((await call('-', 'GET', '/v1/admin/members', operator)).status).toBe(403);
    expect((await call('-', 'PUT', '/v1/admin/members/b-viewer/role', operator, { role: 'admin' })).status).toBe(403);
  });

  it('stops an admin from removing their own admin role', async () => {
    const admin = await mint('tenant-b', 'b-admin', 'admin');
    expect((await call('-', 'PUT', '/v1/admin/members/b-admin/role', admin, { role: 'viewer' })).status).toBe(409);
  });

  it('answers unknown routes with 404 and bad JSON with 400', async () => {
    const admin = await mint('tenant-b', 'b-admin', 'admin');
    expect((await call('-', 'GET', '/v1/nothing-here', admin)).status).toBe(404);
    const res = (await api({ ...event('POST', '/v1/alerts/rules', admin), body: '{oops' } as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    expect(res.statusCode).toBe(400);
  });
});

afterAll(() => {
  delete process.env.OUTBOX_FILE;
});
