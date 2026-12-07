import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ArchiveRow } from '../archive/archive.js';
import type { LocalArchive } from '../archive/local-archive.js';
import { buildMessage } from '../alerting/evaluator.js';
import { batchPut } from '../data/dynamo.js';
import type { StoredAlertEvent } from '../data/alerts-repo.js';
import { initialState, observe, transition, type AlertRule, type AlertState } from '../domain/alerts.js';
import { dayStamp, floorToHour, TIME } from '../domain/ids.js';
import { keys, RETENTION, ttlFrom } from '../domain/keys.js';
import type { Check } from '../domain/model.js';
import { addReading, emptyRollup, mergeAll, rollupToAttributes, type Rollup } from '../domain/rollups.js';
import { buildOutboxEntry, type OutboxEntry } from '../notify/outbox.js';
import type { SimulatedNetwork } from '../probe/simulated-network.js';
import { AUDIT, CHANNELS, CHECKS, checkRecord, INCIDENTS, LOCAL_PASSWORD, RULES, SITES, TENANTS, USERS } from './fixtures.js';
import { hashPassword, saveUsers, type LocalUser } from './users.js';

const { MINUTE_MS, HOUR_MS, DAY_MS } = TIME;

export interface SeedResult {
  anchorMs: number;
  dynamoItems: number;
  archiveRows: number;
  alertEvents: number;
  outboxMessages: number;
  seconds: number;
}

interface Round {
  total: number;
  failed: number;
}

type Item = Record<string, unknown>;

/**
 * Builds 30 days of probe history up to `anchorMs` from the simulated network, then stores it the
 * way production does: raw results (last 2 h), 1-minute rollups (last 26 h) and 1-hour rollups
 * (last 15 days) in DynamoDB, and every result in the Parquet archive. Alert history is not typed
 * in: it comes from replaying the real alert state machine over the same data around each incident.
 */
export async function seed(opts: {
  anchorMs: number;
  network: SimulatedNetwork;
  archive: LocalArchive;
  outboxFile: string;
  usersFile: string;
  consoleUrl: string;
}): Promise<SeedResult> {
  const started = Date.now();
  const anchor = opts.anchorMs;
  const items: Item[] = [];
  const outbox: OutboxEntry[] = [];
  let archiveRows = 0;
  let alertEvents = 0;

  const setupAt = new Date(anchor - 40 * DAY_MS).toISOString();
  for (const tenant of TENANTS) {
    const t = tenant.tenantId;
    items.push({ ...keys.tenantRegistry(t), name: tenant.name });
    items.push({ ...keys.tenantProfile(t), ...tenant });
    for (const site of SITES[t] ?? []) items.push({ ...keys.site(t, site.siteId), ...site });
    for (const channel of CHANNELS[t] ?? []) items.push({ ...keys.channel(t, channel.channelId), ...channel });
    for (const r of RULES[t] ?? []) {
      items.push({ ...keys.alertRule(t, r.ruleId), ...r, enabled: true, updatedAt: setupAt, updatedBy: 'admin@agency.test' });
    }
  }
  for (const c of CHECKS) items.push({ ...keys.check(c.tenantId, c.checkId), ...keys.checkIndex(c.tenantId, c.checkId), ...checkRecord(c) });
  USERS.forEach((u, i) => {
    items.push({
      ...keys.member(u.tenantId, u.userId),
      userId: u.userId,
      name: u.name,
      email: u.email,
      role: u.role,
      lastSignInAt: new Date(anchor - (i * 7 + 3) * HOUR_MS).toISOString(),
    });
  });
  AUDIT.forEach((a, i) => {
    const at = anchor - a.daysAgo * DAY_MS;
    items.push({
      ...keys.audit(a.tenantId, at, `seed-${i}`),
      at: new Date(at).toISOString(),
      actor: a.actor,
      action: a.action,
      detail: a.detail,
      expiresAt: ttlFrom(at, RETENTION.auditMs),
    });
  });

  const historyFrom = anchor - 30 * DAY_MS;
  const hourFrom = floorToHour(anchor - 15 * DAY_MS);
  const minuteFrom = anchor - 26 * HOUR_MS;
  const rawFrom = anchor - 2 * HOUR_MS;
  const buffer: ArchiveRow[] = [];

  for (const c of CHECKS) {
    const check = checkRecord(c);
    const hours = new Map<number, Rollup>();
    const minutes = new Map<number, Rollup>();
    const replay = replayWindows(c.tenantId, c.checkId, anchor);
    const replayMinutes = new Map<number, Rollup>();
    const rounds = new Map<number, Round>();
    let last: { atMs: number; region: string; ok: boolean; statusCode: number | null; latencyMs: number | null; error: string | null; tlsExpiresAt: string | null } | null = null;

    for (let m = historyFrom; m <= anchor; m += MINUTE_MS) {
      const inReplay = replay.some(([a, b]) => m >= a - 15 * MINUTE_MS && m <= b);
      for (const region of check.regions) {
        const o = opts.network.outcome(c.tenantId, check, region, m);
        if (!o) continue;
        const reading = { ok: o.ok, latencyMs: o.latencyMs };
        buffer.push({
          tenant_id: c.tenantId,
          dt: dayStamp(m),
          check_id: c.checkId,
          region,
          ts_ms: m,
          ok: o.ok,
          status_code: o.statusCode,
          latency_ms: o.latencyMs,
          error: o.error,
        });
        if (m >= hourFrom) {
          const h = floorToHour(m);
          hours.set(h, addReading(hours.get(h) ?? emptyRollup(h), reading));
        }
        if (m >= minuteFrom) minutes.set(m, addReading(minutes.get(m) ?? emptyRollup(m), reading));
        if (inReplay) {
          replayMinutes.set(m, addReading(replayMinutes.get(m) ?? emptyRollup(m), reading));
          const round = rounds.get(m) ?? { total: 0, failed: 0 };
          round.total += 1;
          if (!o.ok) round.failed += 1;
          rounds.set(m, round);
        }
        if (m >= rawFrom) {
          items.push({
            ...keys.raw(c.tenantId, c.checkId, m, region),
            atMs: m,
            region,
            ok: o.ok,
            statusCode: o.statusCode,
            latencyMs: o.latencyMs,
            error: o.error,
            remoteIp: o.remoteIp,
            expiresAt: ttlFrom(m, RETENTION.rawMs),
          });
        }
        last = { atMs: m, region, ...o };
      }
      if (buffer.length >= 50_000) {
        archiveRows += buffer.length;
        await opts.archive.write(buffer.splice(0));
      }
    }

    for (const [h, r] of hours) items.push({ ...keys.hourRollup(c.tenantId, c.checkId, h), ...rollupToAttributes(r), expiresAt: ttlFrom(h, RETENTION.hourRollupMs) });
    for (const [m, r] of minutes) items.push({ ...keys.minuteRollup(c.tenantId, c.checkId, m), ...rollupToAttributes(r), expiresAt: ttlFrom(m, RETENTION.minuteRollupMs) });
    if (last) {
      items.push({
        ...keys.checkStatus(c.tenantId, c.checkId),
        checkId: c.checkId,
        lastCheckedAt: new Date(last.atMs).toISOString(),
        lastOk: last.ok,
        lastStatusCode: last.statusCode,
        lastLatencyMs: last.latencyMs,
        lastError: last.error,
        lastRegion: last.region,
        tlsExpiresAt: last.tlsExpiresAt,
      });
    }

    // Alert replay for every rule that targets this check.
    const tenant = TENANTS.find((t) => t.tenantId === c.tenantId)!;
    for (const fixture of RULES[c.tenantId] ?? []) {
      if (fixture.checkId !== '*' && fixture.checkId !== c.checkId) continue;
      const rule: AlertRule = { ...fixture, enabled: true, updatedAt: setupAt, updatedBy: 'admin@agency.test' };
      const result =
        rule.kind === 'tls_expiry'
          ? replayTls(rule, check, last?.tlsExpiresAt ?? null, anchor)
          : replayRule(rule, check, replay, replayMinutes, rounds);
      if (!result) continue;
      items.push({ ...keys.alertState(c.tenantId, rule.ruleId, c.checkId), ...result.state, version: 1 });
      for (const { event, episodeStart } of result.events) {
        const deliveredTo: string[] = [];
        if (event.notify && !event.suppressed) {
          const message = buildMessage(tenant, rule, check, event, episodeStart, opts.consoleUrl);
          for (const channelId of rule.channelIds) {
            const channel = CHANNELS[c.tenantId]?.find((ch) => ch.channelId === channelId);
            if (!channel) continue;
            outbox.push(buildOutboxEntry(channel, message, `seed-${outbox.length + 1}`));
            deliveredTo.push(channel.name);
          }
        }
        const stored: StoredAlertEvent = { ...event, ruleName: rule.name, checkName: check.name, severity: rule.severity, deliveredTo };
        items.push({ ...keys.alertEvent(c.tenantId, event.atMs, rule.ruleId, c.checkId), ...stored, expiresAt: ttlFrom(event.atMs, RETENTION.alertEventMs) });
        alertEvents += 1;
      }
    }
  }
  archiveRows += buffer.length;
  await opts.archive.write(buffer.splice(0));

  await batchPut(items);
  await opts.archive.flush();

  await mkdir(dirname(opts.outboxFile), { recursive: true });
  outbox.sort((a, b) => a.at.localeCompare(b.at));
  await writeFile(opts.outboxFile, outbox.map((e) => JSON.stringify(e)).join('\n') + (outbox.length ? '\n' : ''));

  const users: LocalUser[] = USERS.map((u) => ({ ...u, ...hashPassword(LOCAL_PASSWORD) }));
  await saveUsers(opts.usersFile, users);

  return {
    anchorMs: anchor,
    dynamoItems: items.length,
    archiveRows,
    alertEvents,
    outboxMessages: outbox.length,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

/** [start, end] minute ranges around each incident of a check, clipped to the anchor. */
function replayWindows(tenantId: string, checkId: string, anchor: number): Array<[number, number]> {
  return INCIDENTS.filter((i) => i.tenantId === tenantId && i.checkId === checkId)
    .map((i): [number, number] => [anchor + (i.startMin - 15) * MINUTE_MS, Math.min(anchor, anchor + (i.startMin + i.durationMin + 30) * MINUTE_MS)])
    .sort((a, b) => a[0] - b[0]);
}

interface ReplayResult {
  state: AlertState;
  events: Array<{ event: NonNullable<ReturnType<typeof transition>['event']>; episodeStart: string }>;
}

function replayRule(
  rule: AlertRule,
  check: Check,
  windows: Array<[number, number]>,
  minutes: Map<number, Rollup>,
  rounds: Map<number, Round>,
): ReplayResult | null {
  if (windows.length === 0) return null;
  let state = initialState(rule.ruleId, check.checkId, windows[0]![0]);
  const events: ReplayResult['events'] = [];
  for (const [from, to] of windows) {
    let lastSeen = from - MINUTE_MS;
    for (let m = from; m <= to; m += MINUTE_MS) {
      if (minutes.has(m)) lastSeen = m;
      const end = m + MINUTE_MS;
      const windowStart = end - rule.windowMinutes * MINUTE_MS;
      const inWindow: Rollup[] = [];
      for (let w = windowStart; w < end; w += MINUTE_MS) {
        const r = minutes.get(w);
        if (r) inWindow.push(r);
      }
      let streak = 0;
      for (let back = m; ; back -= MINUTE_MS) {
        const round = rounds.get(back);
        if (!round || round.failed * 2 < round.total) break;
        streak += 1;
      }
      const atMs = m + 40_000;
      const obs = observe(
        rule,
        {
          window: mergeAll(windowStart, inWindow),
          consecutiveFailedRounds: streak,
          tlsDaysLeft: null,
          minutesSinceLastResult: Math.floor((atMs - lastSeen) / MINUTE_MS),
        },
        atMs,
      );
      const res = transition(rule, state, obs);
      if (res.event) events.push({ event: res.event, episodeStart: res.event.to === 'firing' ? res.next.since : state.since });
      state = res.next;
    }
  }
  return events.length ? { state, events } : null;
}

function replayTls(rule: AlertRule, check: Check, tlsExpiresAt: string | null, anchor: number): ReplayResult | null {
  if (!tlsExpiresAt) return null;
  const expires = Date.parse(tlsExpiresAt);
  const crossing = expires - rule.threshold * DAY_MS + MINUTE_MS;
  if (crossing > anchor) return null;
  const before = initialState(rule.ruleId, check.checkId, crossing - MINUTE_MS);
  const fired = transition(rule, before, { atMs: crossing, value: Math.floor((expires - crossing) / DAY_MS), breaching: true });
  const now = transition(rule, fired.next, { atMs: anchor, value: Math.floor((expires - anchor) / DAY_MS), breaching: true });
  return fired.event ? { state: now.next, events: [{ event: fired.event, episodeStart: fired.next.since }] } : null;
}

