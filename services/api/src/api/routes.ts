import { randomBytes } from 'node:crypto';
import { historyToPoints, buildHistoryQuery } from '../archive/history.js';
import type { Role, TenantContext } from '../auth/context.js';
import { config } from '../config.js';
import { deleteRule, getRule, listAlertEvents, listAlertStates, listRules, putRule } from '../data/alerts-repo.js';
import { readHourRollups, readMinuteRollups, readRecentRaw } from '../data/metrics-repo.js';
import {
  appendAudit,
  getCheck,
  getStatus,
  getTenant,
  listAudit,
  listChannels,
  listChecks,
  listMembers,
  listSites,
  listStatuses,
  setMemberRole,
} from '../data/tenant-repo.js';
import { describeRule, parseRuleInput, type AlertRule, type AlertState } from '../domain/alerts.js';
import { assertId, floorToHour, floorToMinute, TIME } from '../domain/ids.js';
import { tlsDaysLeft, type Channel, type Check } from '../domain/model.js';
import { availability, mergeAll, p95 } from '../domain/rollups.js';
import { buildSeries, classify, MAX_POINTS, parseRange, summarise, type SeriesPoint } from '../domain/series.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { formatValue } from '../alerting/evaluator.js';
import { readOutbox } from '../notify/outbox.js';
import { services } from '../services.js';
import type { Route } from './router.js';

const ROLES: Role[] = ['viewer', 'operator', 'admin'];

async function requireCheck(ctx: TenantContext, checkId: string | undefined): Promise<Check> {
  // A check of another tenant is looked up under the caller's tenant key and is simply not found.
  const check = await getCheck(ctx, assertId('check id', checkId));
  if (!check) throw new NotFoundError('No such check.');
  return check;
}

function maskChannel(c: Channel) {
  return { channelId: c.channelId, type: c.type, name: c.name, target: c.target, usesSecret: Boolean(c.secretRef) };
}

function stateView(s: AlertState, rules: Map<string, AlertRule>, checks: Map<string, Check>) {
  const rule = rules.get(s.ruleId);
  const check = checks.get(s.checkId);
  if (!rule || !check) return null;
  return {
    ruleId: s.ruleId,
    ruleName: rule.name,
    kind: rule.kind,
    severity: rule.severity,
    description: describeRule(rule),
    checkId: s.checkId,
    checkName: check.name,
    state: s.state,
    since: s.since,
    lastValue: s.lastValue,
    valueText: formatValue(rule.kind, s.lastValue),
    lastEvaluatedAt: s.lastEvaluatedAt,
  };
}

function newRuleId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'rule';
  return `${slug}-${randomBytes(3).toString('hex')}`;
}

async function validateRuleRefs(ctx: TenantContext, rule: AlertRule): Promise<void> {
  if (rule.checkId !== '*' && !(await getCheck(ctx, rule.checkId))) throw new ValidationError('Unknown check.');
  const channels = new Set((await listChannels(ctx)).map((c) => c.channelId));
  if (rule.channelIds.some((id) => !channels.has(id))) throw new ValidationError('Unknown notification channel.');
}

export const routes: Route[] = [
  {
    method: 'GET',
    path: '/v1/me',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx }) {
      const [tenant, members] = await Promise.all([getTenant(ctx), listMembers(ctx)]);
      const member = members.find((m) => m.userId === ctx.userId);
      return {
        body: {
          user: { userId: ctx.userId, username: ctx.username, name: member?.name ?? ctx.username, role: ctx.role },
          tenant,
          features: { outbox: config().notifier === 'outbox' },
        },
      };
    },
  },

  {
    method: 'GET',
    path: '/v1/overview',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx }) {
      const now = services().now();
      const [tenant, sites, checks, statuses, states, rules] = await Promise.all([
        getTenant(ctx),
        listSites(ctx),
        listChecks(ctx),
        listStatuses(ctx),
        listAlertStates(ctx),
        listRules(ctx),
      ]);
      const ruleIds = new Set(rules.map((r) => r.ruleId));
      const statusById = new Map(statuses.map((s) => [s.checkId, s]));
      const siteById = new Map(sites.map((s) => [s.siteId, s]));
      const hourEnd = floorToHour(now) + TIME.HOUR_MS;
      const minuteEnd = floorToMinute(now) + TIME.MINUTE_MS;

      const rows = await Promise.all(
        checks.map(async (check) => {
          const [hours, minutes] = await Promise.all([
            readHourRollups(ctx, check.checkId, hourEnd - 7 * TIME.DAY_MS, hourEnd),
            readMinuteRollups(ctx, check.checkId, minuteEnd - 10 * TIME.MINUTE_MS, minuteEnd),
          ]);
          const last24 = hours.filter((h) => h.startMs >= hourEnd - TIME.DAY_MS);
          const day = mergeAll(hourEnd - TIME.DAY_MS, last24);
          const week = mergeAll(hourEnd - 7 * TIME.DAY_MS, hours);
          const status = statusById.get(check.checkId);
          const { points } = buildSeries(last24, hourEnd - TIME.DAY_MS, hourEnd, TIME.HOUR_MS, check.latencyBudgetMs);
          const firing = states.filter((s) => s.checkId === check.checkId && s.state === 'firing' && ruleIds.has(s.ruleId)).length;
          return {
            checkId: check.checkId,
            name: check.name,
            url: check.url,
            siteId: check.siteId,
            siteName: siteById.get(check.siteId)?.name ?? check.siteId,
            enabled: check.enabled,
            latencyBudgetMs: check.latencyBudgetMs,
            current: classify(mergeAll(minuteEnd - 10 * TIME.MINUTE_MS, minutes), check.latencyBudgetMs),
            lastCheckedAt: status?.lastCheckedAt ?? null,
            lastLatencyMs: status?.lastLatencyMs ?? null,
            lastError: status?.lastOk === false ? status.lastError : null,
            availability24h: availability(day),
            availability7d: availability(week),
            p95_24h: p95(day),
            sparkline: points.map((p) => ({ t: p.t, p95: p.p95, status: p.status })),
            tlsDaysLeft: tlsDaysLeft(status?.tlsExpiresAt ?? null, now),
            firingAlerts: firing,
          };
        }),
      );
      const totalProbes = rows.length;
      const count = (s: string) => rows.filter((r) => r.current === s).length;
      const weekly = rows.map((r) => r.availability7d).filter((a): a is number => a !== null);
      return {
        body: {
          tenant,
          generatedAt: new Date(now).toISOString(),
          totals: {
            checks: totalProbes,
            up: count('up'),
            degraded: count('degraded'),
            down: count('down'),
            noData: count('no-data'),
            firingAlerts: states.filter((s) => s.state === 'firing' && ruleIds.has(s.ruleId)).length,
            pendingAlerts: states.filter((s) => s.state === 'pending' && ruleIds.has(s.ruleId)).length,
            availability7d: weekly.length ? weekly.reduce((a, b) => a + b, 0) / weekly.length : null,
          },
          sites,
          checks: rows.sort((a, b) => a.siteName.localeCompare(b.siteName) || a.name.localeCompare(b.name)),
        },
      };
    },
  },

  {
    method: 'GET',
    path: '/v1/checks/{checkId}',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx, params }) {
      const check = await requireCheck(ctx, params.checkId);
      const now = services().now();
      const minuteEnd = floorToMinute(now) + TIME.MINUTE_MS;
      const [status, sites, recent, minutes, states, rules] = await Promise.all([
        getStatus(ctx, check.checkId),
        listSites(ctx),
        readRecentRaw(ctx, check.checkId, now - 2 * TIME.HOUR_MS, 120),
        readMinuteRollups(ctx, check.checkId, minuteEnd - 10 * TIME.MINUTE_MS, minuteEnd),
        listAlertStates(ctx),
        listRules(ctx),
      ]);
      const regions = check.regions.map((region) => {
        const last = recent.find((r) => r.region === region);
        return { region, lastAtMs: last?.atMs ?? null, ok: last?.ok ?? null, statusCode: last?.statusCode ?? null, latencyMs: last?.latencyMs ?? null, error: last?.error ?? null };
      });
      const stateByRule = new Map(states.filter((s) => s.checkId === check.checkId).map((s) => [s.ruleId, s]));
      const alerts = rules
        .filter((r) => r.checkId === '*' || r.checkId === check.checkId)
        .map((r) => {
          const s = stateByRule.get(r.ruleId);
          return {
            ruleId: r.ruleId,
            ruleName: r.name,
            description: describeRule(r),
            severity: r.severity,
            enabled: r.enabled,
            state: s?.state ?? 'ok',
            since: s?.since ?? null,
            valueText: s ? formatValue(r.kind, s.lastValue) : null,
          };
        });
      return {
        body: {
          check,
          site: sites.find((s) => s.siteId === check.siteId) ?? null,
          status: status ? { ...status, tlsDaysLeft: tlsDaysLeft(status.tlsExpiresAt, now) } : null,
          current: classify(mergeAll(minuteEnd - 10 * TIME.MINUTE_MS, minutes), check.latencyBudgetMs),
          regions,
          recent: recent.slice(0, 25),
          alerts,
        },
      };
    },
  },

  {
    method: 'GET',
    path: '/v1/checks/{checkId}/series',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx, params, query }) {
      const check = await requireCheck(ctx, params.checkId);
      const range = parseRange(query.range);
      const maxPoints = Math.min(Math.max(Number(query.points) || MAX_POINTS, 24), 720);
      const now = services().now();
      const alignMs = range.source === 'minute-rollups' ? TIME.MINUTE_MS : TIME.HOUR_MS;
      const toMs = Math.floor(now / alignMs) * alignMs + alignMs;
      const fromMs = toMs - range.durationMs;

      let points: SeriesPoint[];
      let bucketMs = range.bucketMs;
      if (range.source === 'archive') {
        const q = buildHistoryQuery(config().historyEngine === 'duckdb' ? 'duckdb' : 'athena', ctx, check.checkId, fromMs, toMs, range.bucketMs);
        points = historyToPoints(await services().history.run(q), fromMs, toMs, range.bucketMs, check.latencyBudgetMs);
      } else {
        const rollups =
          range.source === 'minute-rollups'
            ? await readMinuteRollups(ctx, check.checkId, fromMs, toMs)
            : await readHourRollups(ctx, check.checkId, fromMs, toMs);
        ({ points, bucketMs } = buildSeries(rollups, fromMs, toMs, range.bucketMs, check.latencyBudgetMs, maxPoints));
      }
      return {
        body: {
          checkId: check.checkId,
          range: range.key,
          source: range.source,
          ...(range.source === 'archive' ? { archiveEngine: config().historyEngine } : {}),
          bucketMs,
          fromMs,
          toMs,
          latencyBudgetMs: check.latencyBudgetMs,
          points,
          summary: summarise(points),
        },
      };
    },
  },

  {
    method: 'GET',
    path: '/v1/alerts/active',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx }) {
      const [states, rules, checks] = await Promise.all([listAlertStates(ctx), listRules(ctx), listChecks(ctx)]);
      const ruleMap = new Map(rules.map((r) => [r.ruleId, r]));
      const checkMap = new Map(checks.map((c) => [c.checkId, c]));
      const alerts = states
        .filter((s) => s.state === 'firing' || s.state === 'pending')
        .map((s) => stateView(s, ruleMap, checkMap))
        .filter((v) => v !== null)
        .sort((a, b) => (a.state === b.state ? b.since.localeCompare(a.since) : a.state === 'firing' ? -1 : 1));
      return { body: { alerts } };
    },
  },

  {
    method: 'GET',
    path: '/v1/alerts/rules',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx }) {
      const [rules, states, checks, channels] = await Promise.all([listRules(ctx), listAlertStates(ctx), listChecks(ctx), listChannels(ctx)]);
      const checkName = new Map(checks.map((c) => [c.checkId, c.name]));
      return {
        body: {
          rules: rules
            .map((r) => ({
              ...r,
              description: describeRule(r),
              checkName: r.checkId === '*' ? 'All checks' : (checkName.get(r.checkId) ?? r.checkId),
              firing: states.filter((s) => s.ruleId === r.ruleId && s.state === 'firing').length,
              pending: states.filter((s) => s.ruleId === r.ruleId && s.state === 'pending').length,
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          checks: checks.map((c) => ({ checkId: c.checkId, name: c.name })),
          channels: channels.map(maskChannel),
        },
      };
    },
  },

  {
    method: 'GET',
    path: '/v1/alerts/rules/{ruleId}',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx, params }) {
      const rule = await getRule(ctx, assertId('rule id', params.ruleId));
      if (!rule) throw new NotFoundError('No such rule.');
      const [states, checks, channels] = await Promise.all([listAlertStates(ctx), listChecks(ctx), listChannels(ctx)]);
      const ruleMap = new Map([[rule.ruleId, rule]]);
      const checkMap = new Map(checks.map((c) => [c.checkId, c]));
      return {
        body: {
          rule: { ...rule, description: describeRule(rule) },
          states: states.filter((s) => s.ruleId === rule.ruleId).map((s) => stateView(s, ruleMap, checkMap)).filter(Boolean),
          checks: checks.map((c) => ({ checkId: c.checkId, name: c.name })),
          channels: channels.map(maskChannel),
        },
      };
    },
  },

  {
    method: 'POST',
    path: '/v1/alerts/rules',
    group: 'rules',
    minRole: 'operator',
    async handle({ ctx, body }) {
      const now = services().now();
      const name = typeof (body as { name?: unknown } | undefined)?.name === 'string' ? (body as { name: string }).name : 'rule';
      const rule = parseRuleInput(body, newRuleId(name), ctx.username, now);
      await validateRuleRefs(ctx, rule);
      await putRule(ctx, rule, 'create');
      await appendAudit(ctx, 'rule.created', `${rule.name}: ${describeRule(rule)}`, now);
      return { status: 201, body: { rule } };
    },
  },

  {
    method: 'PUT',
    path: '/v1/alerts/rules/{ruleId}',
    group: 'rules',
    minRole: 'operator',
    async handle({ ctx, params, body }) {
      const now = services().now();
      const ruleId = assertId('rule id', params.ruleId);
      const before = await getRule(ctx, ruleId);
      if (!before) throw new NotFoundError('No such rule.');
      const rule = parseRuleInput(body, ruleId, ctx.username, now);
      await validateRuleRefs(ctx, rule);
      await putRule(ctx, rule, 'update');
      await appendAudit(ctx, 'rule.updated', `${rule.name}: ${describeRule(before)} → ${describeRule(rule)}`, now);
      return { body: { rule } };
    },
  },

  {
    method: 'DELETE',
    path: '/v1/alerts/rules/{ruleId}',
    group: 'rules',
    minRole: 'operator',
    async handle({ ctx, params }) {
      const ruleId = assertId('rule id', params.ruleId);
      const rule = await getRule(ctx, ruleId);
      if (!rule || !(await deleteRule(ctx, ruleId))) throw new NotFoundError('No such rule.');
      await appendAudit(ctx, 'rule.deleted', rule.name, services().now());
      return { status: 204, body: null };
    },
  },

  {
    method: 'GET',
    path: '/v1/alerts/events',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx, query }) {
      const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 500);
      const checkId = query.checkId ? assertId('check id', query.checkId) : undefined;
      const events = await listAlertEvents(ctx, { limit, ...(checkId ? { checkId } : {}) });
      return { body: { events } };
    },
  },

  {
    method: 'GET',
    path: '/v1/channels',
    group: 'read',
    minRole: 'viewer',
    async handle({ ctx }) {
      return { body: { channels: (await listChannels(ctx)).map(maskChannel) } };
    },
  },

  {
    method: 'GET',
    path: '/v1/admin/members',
    group: 'admin',
    minRole: 'admin',
    async handle({ ctx }) {
      const members = await listMembers(ctx);
      return { body: { members: members.sort((a, b) => a.name.localeCompare(b.name)) } };
    },
  },

  {
    method: 'PUT',
    path: '/v1/admin/members/{userId}/role',
    group: 'admin',
    minRole: 'admin',
    async handle({ ctx, params, body }) {
      const userId = assertId('user id', params.userId);
      const role = (body as { role?: unknown } | undefined)?.role;
      if (typeof role !== 'string' || !ROLES.includes(role as Role)) throw new ValidationError('Role must be viewer, operator or admin.');
      if (userId === ctx.userId && role !== 'admin') throw new ConflictError('You cannot remove your own admin role.');
      const member = (await listMembers(ctx)).find((m) => m.userId === userId);
      if (!member) throw new NotFoundError('No such member in this tenant.');
      await services().directory.setRole(ctx.tenantId, userId, role as Role);
      const updated = await setMemberRole(ctx, userId, role as Role);
      await appendAudit(ctx, 'member.role_changed', `${member.name}: ${member.role} → ${role}`, services().now());
      return { body: { member: updated } };
    },
  },

  {
    method: 'GET',
    path: '/v1/admin/audit',
    group: 'admin',
    minRole: 'admin',
    async handle({ ctx }) {
      return { body: { entries: await listAudit(ctx, 50) } };
    },
  },

  {
    method: 'GET',
    path: '/v1/outbox',
    group: 'local',
    minRole: 'viewer',
    async handle({ ctx }) {
      return { body: { messages: await readOutbox(config().outboxFile, ctx.tenantId, 100) } };
    },
  },
];

export const routesFor = (...groups: Route['group'][]) => routes.filter((r) => groups.includes(r.group));
