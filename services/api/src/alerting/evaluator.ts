import { createHash } from 'node:crypto';
import { appendAlertEvent, listAlertStates, listRules, saveAlertState, type StoredAlertEvent } from '../data/alerts-repo.js';
import { consecutiveFailedRounds, readMinuteRollups, readRecentRaw } from '../data/metrics-repo.js';
import { systemScope } from '../data/scope.js';
import { getTenant, listChannels, listChecks, listStatuses, listTenantIds } from '../data/tenant-repo.js';
import {
  describeRule,
  initialState,
  observe,
  transition,
  type AlertEvent,
  type AlertRule,
  type AlertState,
  type RuleKind,
} from '../domain/alerts.js';
import { floorToMinute, TIME } from '../domain/ids.js';
import { tlsDaysLeft, type Channel, type Check, type Tenant } from '../domain/model.js';
import { mergeAll, type Rollup } from '../domain/rollups.js';
import type { AlertMessage } from '../notify/messages.js';
import type { Notifier } from '../notify/notifier.js';

/** Windows end after the current minute, so the round the probe just wrote is included. */
export function evaluationWindowEnd(nowMs: number): number {
  return floorToMinute(nowMs) + TIME.MINUTE_MS;
}

export function windowRollup(minutes: Rollup[], endMs: number, windowMinutes: number): Rollup {
  const start = endMs - windowMinutes * TIME.MINUTE_MS;
  return mergeAll(start, minutes.filter((m) => m.startMs >= start && m.startMs < endMs));
}

export function formatValue(kind: RuleKind, value: number | null): string {
  if (value === null) return 'no data';
  switch (kind) {
    case 'latency_p95':
      return `${Math.round(value)} ms p95`;
    case 'availability':
      return `${value.toFixed(2)}% available`;
    case 'consecutive_failures':
      return `${value} failed rounds in a row`;
    case 'no_data':
      return `${value} min without results`;
    case 'tls_expiry':
      return `${value} days left`;
  }
}

/** Same id for the firing and the resolved message of one episode. */
export function fingerprint(tenantId: string, ruleId: string, checkId: string, episodeStart: string): string {
  return createHash('sha256').update(`${tenantId}|${ruleId}|${checkId}|${episodeStart}`).digest('hex').slice(0, 16);
}

export function buildMessage(
  tenant: Tenant,
  rule: AlertRule,
  check: Check,
  event: AlertEvent,
  episodeStart: string,
  consoleUrl: string,
): AlertMessage {
  return {
    tenantId: tenant.tenantId,
    tenantName: tenant.name,
    ruleName: rule.name,
    ruleDescription: describeRule(rule),
    checkName: check.name,
    checkUrl: check.url,
    severity: rule.severity,
    kind: event.notify === 'resolved' ? 'resolved' : 'firing',
    value: formatValue(rule.kind, event.value),
    atMs: event.atMs,
    consoleLink: `${consoleUrl}/checks/${check.checkId}?range=6h`,
    fingerprint: fingerprint(tenant.tenantId, rule.ruleId, check.checkId, episodeStart),
  };
}

export interface EvaluationDeps {
  notifier: Notifier;
  consoleUrl: string;
}

export interface TenantEvaluation {
  tenantId: string;
  evaluated: number;
  transitions: number;
  notifications: number;
  conflicts: number;
}

/** Sends a transition's notification to the rule's channels. Returns the channel names reached. */
export async function notify(
  deps: EvaluationDeps,
  channels: Map<string, Channel>,
  rule: AlertRule,
  message: AlertMessage,
): Promise<string[]> {
  const delivered: string[] = [];
  for (const channelId of rule.channelIds) {
    const channel = channels.get(channelId);
    if (!channel) continue;
    const res = await deps.notifier.deliver(channel, message);
    if (res.ok) delivered.push(channel.name);
    else console.warn(JSON.stringify({ level: 'warn', msg: 'notification failed', channelId, error: res.error }));
  }
  return delivered;
}

/**
 * Evaluates every enabled rule of one tenant against the latest rollups and moves each
 * (rule, check) pair through the state machine. The state is saved before anything is sent:
 * if another evaluator run saved first, this run's transition is dropped, so a notification is
 * never sent twice.
 */
export async function evaluateTenant(tenantId: string, nowMs: number, deps: EvaluationDeps): Promise<TenantEvaluation> {
  const scope = systemScope(tenantId);
  const summary: TenantEvaluation = { tenantId, evaluated: 0, transitions: 0, notifications: 0, conflicts: 0 };
  const rules = (await listRules(scope)).filter((r) => r.enabled);
  if (rules.length === 0) return summary;

  const [tenant, checks, statuses, states, channels] = await Promise.all([
    getTenant(scope),
    listChecks(scope),
    listStatuses(scope),
    listAlertStates(scope),
    listChannels(scope),
  ]);
  const activeChecks = checks.filter((c) => c.enabled);
  const statusById = new Map(statuses.map((s) => [s.checkId, s]));
  const stateByKey = new Map(states.map((s) => [`${s.ruleId}#${s.checkId}`, s]));
  const channelById = new Map(channels.map((c) => [c.channelId, c]));
  const end = evaluationWindowEnd(nowMs);

  const rulesByCheck = new Map<string, AlertRule[]>();
  for (const rule of rules) {
    for (const check of activeChecks) {
      if (rule.checkId === '*' || rule.checkId === check.checkId) {
        rulesByCheck.set(check.checkId, [...(rulesByCheck.get(check.checkId) ?? []), rule]);
      }
    }
  }

  for (const check of activeChecks) {
    const checkRules = rulesByCheck.get(check.checkId);
    if (!checkRules) continue;
    const longest = Math.max(...checkRules.map((r) => r.windowMinutes));
    const [minutes, raw] = await Promise.all([
      readMinuteRollups(scope, check.checkId, end - longest * TIME.MINUTE_MS, end),
      checkRules.some((r) => r.kind === 'consecutive_failures')
        ? readRecentRaw(scope, check.checkId, end - 30 * TIME.MINUTE_MS)
        : Promise.resolve([]),
    ]);
    const status = statusById.get(check.checkId);

    for (const rule of checkRules) {
      summary.evaluated += 1;
      const obs = observe(
        rule,
        {
          window: windowRollup(minutes, end, rule.windowMinutes),
          consecutiveFailedRounds: consecutiveFailedRounds(raw),
          tlsDaysLeft: tlsDaysLeft(status?.tlsExpiresAt ?? null, nowMs),
          minutesSinceLastResult: status ? Math.floor((nowMs - Date.parse(status.lastCheckedAt)) / TIME.MINUTE_MS) : null,
        },
        nowMs,
      );
      const prev: AlertState = stateByKey.get(`${rule.ruleId}#${check.checkId}`) ?? initialState(rule.ruleId, check.checkId, nowMs);
      const result = transition(rule, prev, obs);
      if (!(await saveAlertState(scope, result.next, prev.version))) {
        summary.conflicts += 1;
        continue;
      }
      if (!result.event) continue;
      summary.transitions += 1;
      let deliveredTo: string[] = [];
      if (result.event.notify && !result.event.suppressed) {
        const episodeStart = result.event.to === 'firing' ? result.next.since : prev.since;
        deliveredTo = await notify(deps, channelById, rule, buildMessage(tenant, rule, check, result.event, episodeStart, deps.consoleUrl));
        summary.notifications += deliveredTo.length;
      }
      const stored: StoredAlertEvent = {
        ...result.event,
        ruleName: rule.name,
        checkName: check.name,
        severity: rule.severity,
        deliveredTo,
      };
      await appendAlertEvent(scope, stored);
    }
  }
  return summary;
}

/** Scheduled entry: every tenant in turn; one tenant failing does not stop the others. */
export async function evaluateAll(nowMs: number, deps: EvaluationDeps): Promise<TenantEvaluation[]> {
  const out: TenantEvaluation[] = [];
  for (const tenantId of await listTenantIds()) {
    try {
      out.push(await evaluateTenant(tenantId, nowMs, deps));
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: 'tenant evaluation failed', tenantId, error: String(err) }));
    }
  }
  return out;
}
