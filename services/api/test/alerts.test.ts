import { describe, expect, it } from 'vitest';
import { describeRule, initialState, observe, parseRuleInput, transition, type AlertRule, type AlertState, type Observation } from '../src/domain/alerts.js';
import { addReading, emptyRollup } from '../src/domain/rollups.js';
import { ValidationError } from '../src/errors.js';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 8, 10, 0);

const rule: AlertRule = {
  ruleId: 'latency',
  name: 'p95 over 600',
  checkId: 'api',
  kind: 'latency_p95',
  threshold: 600,
  windowMinutes: 5,
  forMinutes: 3,
  cooldownMinutes: 30,
  severity: 'critical',
  channelIds: ['ops'],
  enabled: true,
  updatedAt: '',
  updatedBy: '',
};

const obs = (minute: number, breaching: boolean | null, value: number | null = breaching ? 900 : 200): Observation => ({ atMs: T0 + minute * MIN, value, breaching });

/** Feeds observations one minute apart and returns every state and event. */
function run(r: AlertRule, sequence: Array<boolean | null>, start: AlertState = initialState(r.ruleId, r.checkId, T0)) {
  let state = start;
  const states: string[] = [];
  const events: Array<{ to: string; notify: string | null; suppressed: boolean; minute: number }> = [];
  sequence.forEach((b, minute) => {
    const res = transition(r, state, obs(minute, b));
    state = res.next;
    states.push(state.state);
    if (res.event) events.push({ to: res.event.to, notify: res.event.notify, suppressed: res.event.suppressed, minute });
  });
  return { state, states, events };
}

describe('alert state machine', () => {
  it('goes ok -> pending -> firing after the pending period, then resolves', () => {
    const { states, events } = run(rule, [true, true, true, true, true, false, false]);
    expect(states).toEqual(['pending', 'pending', 'pending', 'firing', 'firing', 'resolved', 'resolved']);
    expect(events).toEqual([
      { to: 'pending', notify: null, suppressed: false, minute: 0 },
      { to: 'firing', notify: 'firing', suppressed: false, minute: 3 },
      { to: 'resolved', notify: 'resolved', suppressed: false, minute: 5 },
    ]);
  });

  it('drops back to ok when the breach clears while pending, without notifying', () => {
    const { states, events } = run(rule, [true, true, false, false]);
    expect(states).toEqual(['pending', 'pending', 'ok', 'ok']);
    expect(events.map((e) => e.notify)).toEqual([null, null]);
  });

  it('fires immediately when the rule has no pending period', () => {
    const { states, events } = run({ ...rule, forMinutes: 0 }, [true, true]);
    expect(states).toEqual(['firing', 'firing']);
    expect(events).toHaveLength(1);
  });

  it('sends one firing message per episode, not one per evaluation', () => {
    const { events } = run({ ...rule, forMinutes: 0 }, Array.from({ length: 20 }, () => true));
    expect(events.filter((e) => e.notify === 'firing')).toHaveLength(1);
  });

  it('never resolves on missing data', () => {
    const { states, events } = run({ ...rule, forMinutes: 0 }, [true, null, null, null]);
    expect(states).toEqual(['firing', 'firing', 'firing', 'firing']);
    expect(events).toHaveLength(1);
  });

  it('holds back a re-fire inside the cooldown, and the resolve of that quiet episode', () => {
    const flappy = { ...rule, forMinutes: 0, cooldownMinutes: 30 };
    const { events, state } = run(flappy, [true, false, true, false]);
    expect(events).toEqual([
      { to: 'firing', notify: 'firing', suppressed: false, minute: 0 },
      { to: 'resolved', notify: 'resolved', suppressed: false, minute: 1 },
      { to: 'firing', notify: 'firing', suppressed: true, minute: 2 },
      { to: 'resolved', notify: 'resolved', suppressed: true, minute: 3 },
    ]);
    expect(state.lastFiringNotifiedAt).toBe(new Date(T0).toISOString());
  });

  it('notifies again once the cooldown has passed', () => {
    const flappy = { ...rule, forMinutes: 0, cooldownMinutes: 30 };
    const first = run(flappy, [true, false]).state;
    const later = transition(flappy, first, { atMs: T0 + 31 * MIN, value: 900, breaching: true });
    expect(later.event).toMatchObject({ to: 'firing', notify: 'firing', suppressed: false });
  });

  it('starts a new episode from resolved through pending', () => {
    const { states } = run(rule, [true, true, true, true, false, true]);
    expect(states.slice(-2)).toEqual(['resolved', 'pending']);
  });
});

describe('rule observations', () => {
  const window = [120, 130, 900, 950, 1000].reduce((r, l, i) => addReading(r, { ok: i !== 4, latencyMs: l }), emptyRollup(T0));
  const metrics = { window, consecutiveFailedRounds: 3, tlsDaysLeft: 9, minutesSinceLastResult: 1 };

  it('evaluates every rule kind against the same metrics', () => {
    expect(observe(rule, metrics, T0).breaching).toBe(true);
    expect(observe({ ...rule, kind: 'availability', threshold: 99 }, metrics, T0)).toMatchObject({ value: 80, breaching: true });
    expect(observe({ ...rule, kind: 'consecutive_failures', threshold: 3 }, metrics, T0).breaching).toBe(true);
    expect(observe({ ...rule, kind: 'tls_expiry', threshold: 14 }, metrics, T0)).toMatchObject({ value: 9, breaching: true });
    expect(observe({ ...rule, kind: 'no_data', threshold: 10 }, metrics, T0).breaching).toBe(false);
  });

  it('treats an empty window as unknown, except for the no-data rule', () => {
    const empty = { ...metrics, window: emptyRollup(T0), minutesSinceLastResult: 12 };
    expect(observe(rule, empty, T0).breaching).toBeNull();
    expect(observe({ ...rule, kind: 'availability', threshold: 99 }, empty, T0).breaching).toBeNull();
    expect(observe({ ...rule, kind: 'no_data', threshold: 10 }, empty, T0).breaching).toBe(true);
  });
});

describe('rule input', () => {
  const body = { name: 'Checkout slow', checkId: 'checkout-api', kind: 'latency_p95', threshold: 800, windowMinutes: 5, forMinutes: 2, cooldownMinutes: 30, severity: 'warning', channelIds: ['ops-slack'] };

  it('keeps known fields and drops everything else, including a tenant id', () => {
    const r = parseRuleInput({ ...body, tenantId: 'someone-else', PK: 'TENANT#x' }, 'checkout-slow', 'operator1@agency.test', T0);
    expect(r).not.toHaveProperty('tenantId');
    expect(r).not.toHaveProperty('PK');
    expect(r).toMatchObject({ ruleId: 'checkout-slow', threshold: 800, enabled: true, updatedBy: 'operator1@agency.test' });
  });

  it('rejects out-of-range values and unknown kinds', () => {
    expect(() => parseRuleInput({ ...body, threshold: 5 }, 'r1', 'u', T0)).toThrow(ValidationError);
    expect(() => parseRuleInput({ ...body, kind: 'cpu' }, 'r1', 'u', T0)).toThrow(ValidationError);
    expect(() => parseRuleInput({ ...body, checkId: 'x#y' }, 'r1', 'u', T0)).toThrow(ValidationError);
    expect(() => parseRuleInput({ ...body, name: 'ab' }, 'r1', 'u', T0)).toThrow(ValidationError);
  });

  it('summarises a rule the way the console lists it', () => {
    expect(describeRule({ kind: 'latency_p95', threshold: 600, windowMinutes: 10 })).toBe('p95 latency above 600 ms over 10 min');
    expect(describeRule({ kind: 'availability', threshold: 99, windowMinutes: 5 })).toBe('Availability below 99% over 5 min');
  });
});
