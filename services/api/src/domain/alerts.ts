import { ValidationError } from '../errors.js';
import { assertId, TIME } from './ids.js';
import { availability, p95, type Rollup } from './rollups.js';

export type RuleKind = 'latency_p95' | 'availability' | 'consecutive_failures' | 'no_data' | 'tls_expiry';
export type Severity = 'critical' | 'warning';

export interface AlertRule {
  ruleId: string;
  name: string;
  /** A single check, or '*' for every check of the tenant. */
  checkId: string;
  kind: RuleKind;
  threshold: number;
  windowMinutes: number;
  /** How long the condition must hold before the alert fires (the pending period). */
  forMinutes: number;
  /** Minimum gap between two notifications of the same kind for one rule and check. */
  cooldownMinutes: number;
  severity: Severity;
  channelIds: string[];
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
}

export const RULE_KINDS: Record<RuleKind, { label: string; unit: string; comparison: 'above' | 'below' | 'at least' }> = {
  latency_p95: { label: 'p95 latency', unit: 'ms', comparison: 'above' },
  availability: { label: 'Availability', unit: '%', comparison: 'below' },
  consecutive_failures: { label: 'Failed probe rounds in a row', unit: 'rounds', comparison: 'at least' },
  no_data: { label: 'No probe results', unit: 'minutes', comparison: 'at least' },
  tls_expiry: { label: 'TLS certificate expiry', unit: 'days', comparison: 'below' },
};

export type AlertStateName = 'ok' | 'pending' | 'firing' | 'resolved';

export interface AlertState {
  ruleId: string;
  checkId: string;
  state: AlertStateName;
  since: string;
  pendingSince: string | null;
  lastValue: number | null;
  lastEvaluatedAt: string | null;
  lastFiringNotifiedAt: string | null;
  lastResolvedNotifiedAt: string | null;
  /** Whether the firing message of the current episode went out (its resolve follows suit). */
  episodeNotified: boolean;
  /** Optimistic lock, bumped by every save: a save only succeeds against the version it read. */
  version: number;
}

export interface Observation {
  atMs: number;
  value: number | null;
  /** null when the rule cannot be evaluated (such as no probes in the window). */
  breaching: boolean | null;
}

export interface AlertEvent {
  atMs: number;
  ruleId: string;
  checkId: string;
  from: AlertStateName;
  to: AlertStateName;
  value: number | null;
  notify: 'firing' | 'resolved' | null;
  /** True when a notification was due but held back by the cooldown. */
  suppressed: boolean;
}

export interface TransitionResult {
  next: AlertState;
  changed: boolean;
  event: AlertEvent | null;
}

export interface CheckMetrics {
  /** Merged 1-minute rollups over the rule's window. */
  window: Rollup;
  consecutiveFailedRounds: number;
  tlsDaysLeft: number | null;
  minutesSinceLastResult: number | null;
}

export function initialState(ruleId: string, checkId: string, atMs: number): AlertState {
  return {
    ruleId,
    checkId,
    state: 'ok',
    since: new Date(atMs).toISOString(),
    pendingSince: null,
    lastValue: null,
    lastEvaluatedAt: null,
    lastFiringNotifiedAt: null,
    lastResolvedNotifiedAt: null,
    episodeNotified: false,
    version: 0,
  };
}

/** Turns the metrics of one check into a value and a breaching flag for one rule. */
export function observe(rule: AlertRule, metrics: CheckMetrics, atMs: number): Observation {
  switch (rule.kind) {
    case 'latency_p95': {
      const value = p95(metrics.window);
      return { atMs, value, breaching: value === null ? null : value > rule.threshold };
    }
    case 'availability': {
      const a = availability(metrics.window);
      const value = a === null ? null : Math.round(a * 10000) / 100;
      return { atMs, value, breaching: value === null ? null : value < rule.threshold };
    }
    case 'consecutive_failures':
      return {
        atMs,
        value: metrics.consecutiveFailedRounds,
        breaching: metrics.window.count === 0 ? null : metrics.consecutiveFailedRounds >= rule.threshold,
      };
    case 'no_data': {
      const value = metrics.minutesSinceLastResult;
      return { atMs, value, breaching: metrics.window.count === 0 && (value === null || value >= rule.threshold) };
    }
    case 'tls_expiry': {
      const value = metrics.tlsDaysLeft;
      return { atMs, value, breaching: value === null ? null : value < rule.threshold };
    }
  }
}

/**
 * The alert state machine: ok -> pending -> firing -> resolved (-> pending on the next breach).
 *
 * - A breach moves ok/resolved to pending, or straight to firing when the rule has no pending period.
 * - pending becomes firing once the breach has held for forMinutes, or falls back to ok when it clears.
 * - firing becomes resolved when the condition clears.
 * - One firing and one resolved message per episode. A re-fire inside the cooldown is recorded in
 *   the history but sent nowhere, and so is the resolve that ends that quiet episode.
 * - When the rule cannot be evaluated nothing changes, so a gap in data never resolves an alert.
 */
export function transition(rule: AlertRule, prev: AlertState, obs: Observation): TransitionResult {
  const at = new Date(obs.atMs).toISOString();
  const touched: AlertState = { ...prev, lastValue: obs.value, lastEvaluatedAt: at };

  if (obs.breaching === null) return { next: touched, changed: false, event: null };

  const move = (to: AlertStateName, patch: Partial<AlertState>, notify: AlertEvent['notify']): TransitionResult => {
    let suppressed = false;
    const next: AlertState = { ...touched, ...patch, state: to, since: at };
    if (notify === 'firing') {
      suppressed = withinCooldown(prev.lastFiringNotifiedAt, obs.atMs, rule.cooldownMinutes);
      next.episodeNotified = !suppressed;
      if (!suppressed) next.lastFiringNotifiedAt = at;
    } else if (notify === 'resolved') {
      suppressed = !prev.episodeNotified;
      if (!suppressed) next.lastResolvedNotifiedAt = at;
      next.episodeNotified = false;
    }
    const event: AlertEvent = {
      atMs: obs.atMs,
      ruleId: rule.ruleId,
      checkId: prev.checkId,
      from: prev.state,
      to,
      value: obs.value,
      notify,
      suppressed,
    };
    return { next, changed: true, event };
  };

  switch (prev.state) {
    case 'ok':
    case 'resolved':
      if (!obs.breaching) return { next: touched, changed: false, event: null };
      return rule.forMinutes <= 0
        ? move('firing', { pendingSince: null }, 'firing')
        : move('pending', { pendingSince: at }, null);
    case 'pending': {
      if (!obs.breaching) return move('ok', { pendingSince: null }, null);
      const pendingSinceMs = prev.pendingSince ? Date.parse(prev.pendingSince) : obs.atMs;
      if (obs.atMs - pendingSinceMs >= rule.forMinutes * TIME.MINUTE_MS) {
        return move('firing', { pendingSince: null }, 'firing');
      }
      return { next: touched, changed: false, event: null };
    }
    case 'firing':
      if (obs.breaching) return { next: touched, changed: false, event: null };
      return move('resolved', { pendingSince: null }, 'resolved');
  }
}

function withinCooldown(lastIso: string | null, atMs: number, cooldownMinutes: number): boolean {
  if (!lastIso || cooldownMinutes <= 0) return false;
  return atMs - Date.parse(lastIso) < cooldownMinutes * TIME.MINUTE_MS;
}

/** Validates a rule coming from the API. Unknown fields (a tenant id included) are dropped. */
export function parseRuleInput(input: unknown, ruleId: string, actor: string, nowMs: number): AlertRule {
  if (typeof input !== 'object' || input === null) throw new ValidationError('Rule body must be an object.');
  const body = input as Record<string, unknown>;
  const kind = body.kind;
  if (typeof kind !== 'string' || !(kind in RULE_KINDS)) throw new ValidationError('Unknown rule type.');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 3 || name.length > 80) throw new ValidationError('Name must be 3 to 80 characters.');
  const checkId = body.checkId === '*' ? '*' : assertId('check id', body.checkId);
  const number = (field: string, min: number, max: number): number => {
    const v = Number(body[field]);
    if (!Number.isFinite(v) || v < min || v > max) {
      throw new ValidationError(`${field} must be between ${min} and ${max}.`);
    }
    return v;
  };
  const limits: Record<RuleKind, [number, number]> = {
    latency_p95: [10, 60000],
    availability: [1, 100],
    consecutive_failures: [1, 60],
    no_data: [1, 1440],
    tls_expiry: [1, 365],
  };
  const [min, max] = limits[kind as RuleKind];
  const severity = body.severity === 'critical' ? 'critical' : body.severity === 'warning' ? 'warning' : null;
  if (!severity) throw new ValidationError('Severity must be critical or warning.');
  const channelIds = Array.isArray(body.channelIds) ? body.channelIds.map((c) => assertId('channel id', c)) : [];
  if (channelIds.length > 5) throw new ValidationError('A rule can notify at most 5 channels.');
  return {
    ruleId: assertId('rule id', ruleId),
    name,
    checkId,
    kind: kind as RuleKind,
    threshold: number('threshold', min, max),
    windowMinutes: number('windowMinutes', 1, 1440),
    forMinutes: number('forMinutes', 0, 240),
    cooldownMinutes: number('cooldownMinutes', 0, 1440),
    severity,
    channelIds,
    enabled: body.enabled !== false,
    updatedAt: new Date(nowMs).toISOString(),
    updatedBy: actor,
  };
}

export function describeRule(rule: Pick<AlertRule, 'kind' | 'threshold' | 'windowMinutes'>): string {
  const meta = RULE_KINDS[rule.kind];
  if (rule.kind === 'tls_expiry') return `Certificate expires in fewer than ${rule.threshold} days`;
  if (rule.kind === 'no_data') return `No probe results for ${rule.threshold} minutes`;
  if (rule.kind === 'consecutive_failures') return `${rule.threshold} failed probe rounds in a row`;
  const value = meta.unit === '%' ? `${rule.threshold}%` : `${rule.threshold} ${meta.unit}`;
  return `${meta.label} ${meta.comparison} ${value} over ${rule.windowMinutes} min`;
}
