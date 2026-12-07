import { beforeAll, describe, expect, it } from 'vitest';
import { evaluateTenant } from '../../src/alerting/evaluator.js';
import { listAlertEvents, listAlertStates, saveAlertState } from '../../src/data/alerts-repo.js';
import { batchPut } from '../../src/data/dynamo.js';
import { recordProbeResult } from '../../src/data/metrics-repo.js';
import { systemScope } from '../../src/data/scope.js';
import { floorToMinute } from '../../src/domain/ids.js';
import { keys } from '../../src/domain/keys.js';
import type { Channel } from '../../src/domain/model.js';
import type { AlertMessage } from '../../src/notify/messages.js';
import { ChannelRouter, type Notifier } from '../../src/notify/notifier.js';
import { useFreshTable } from '../helpers/table.js';

const MIN = 60_000;
const T = floorToMinute(Date.UTC(2026, 11, 8, 9, 30));
const scope = systemScope('tenant-a');
const sent: Array<{ channel: string; via: Channel['type']; kind: string; fingerprint: string }> = [];
/** One fake per channel type behind the real router, so a channel read back without its type fails here. */
const fake = (via: Channel['type']): Notifier => ({
  async deliver(channel: Channel, message: AlertMessage) {
    sent.push({ channel: channel.channelId, via, kind: message.kind, fingerprint: message.fingerprint });
    return { channelId: channel.channelId, ok: true, reference: 'test', error: null };
  },
});
const notifier = new ChannelRouter({ email: fake('email'), slack: fake('slack') });
const deps = { notifier, consoleUrl: 'http://console.test' };

async function probeMinutes(fromMinute: number, toMinute: number, latencyMs: number) {
  for (let m = fromMinute; m <= toMinute; m += 1) {
    for (const region of ['eu-west-1', 'us-east-1']) {
      await recordProbeResult({ tenantId: 'tenant-a', checkId: 'api', region, atMs: T + m * MIN, ok: true, statusCode: 200, latencyMs, error: null, tlsExpiresAt: null, remoteIp: null });
    }
  }
}

beforeAll(async () => {
  await useFreshTable();
  await batchPut([
    { ...keys.tenantRegistry('tenant-a'), name: 'Alpha' },
    { ...keys.tenantProfile('tenant-a'), tenantId: 'tenant-a', name: 'Alpha', plan: 'standard', timezone: 'UTC' },
    { ...keys.check('tenant-a', 'api'), checkId: 'api', siteId: 'web', name: 'API', url: 'https://api.alpha.test', method: 'GET', expectedStatus: 200, timeoutMs: 5000, latencyBudgetMs: 400, regions: ['eu-west-1', 'us-east-1'], enabled: true },
    { ...keys.channel('tenant-a', 'mail'), channelId: 'mail', type: 'email', name: 'Ops mail', target: 'ops@alpha.test', secretRef: null },
    { ...keys.channel('tenant-a', 'chat'), channelId: 'chat', type: 'slack', name: '#ops', target: '#ops', secretRef: 'uptime-console/tenant-a/slack/chat' },
    { ...keys.alertRule('tenant-a', 'slow'), ruleId: 'slow', name: 'API slow', checkId: 'api', kind: 'latency_p95', threshold: 600, windowMinutes: 3, forMinutes: 2, cooldownMinutes: 30, severity: 'critical', channelIds: ['mail', 'chat'], enabled: true, updatedAt: '', updatedBy: '' },
  ]);
});

describe('alert evaluator against DynamoDB Local', () => {
  it('stays OK while the check is fast', async () => {
    await probeMinutes(0, 4, 120);
    const r = await evaluateTenant('tenant-a', T + 4 * MIN + 30_000, deps);
    expect(r).toMatchObject({ evaluated: 1, transitions: 0 });
    expect((await listAlertStates(scope))[0]).toMatchObject({ state: 'ok', version: 1 });
  });

  it('goes pending, then fires after the pending period and notifies every channel once', async () => {
    await probeMinutes(5, 9, 1500);
    await evaluateTenant('tenant-a', T + 5 * MIN + 30_000, deps);
    expect((await listAlertStates(scope))[0]!.state).toBe('pending');
    await evaluateTenant('tenant-a', T + 6 * MIN + 30_000, deps);
    expect(sent).toHaveLength(0);
    const fired = await evaluateTenant('tenant-a', T + 7 * MIN + 30_000, deps);
    expect(fired.notifications).toBe(2);
    expect(sent.map((s) => `${s.channel}:${s.via}:${s.kind}`)).toEqual(['mail:email:firing', 'chat:slack:firing']);
    await evaluateTenant('tenant-a', T + 8 * MIN + 30_000, deps);
    expect(sent).toHaveLength(2);
  });

  it('refuses a stale save, so overlapping runs cannot notify twice', async () => {
    const [state] = await listAlertStates(scope);
    expect(await saveAlertState(scope, { ...state!, state: 'resolved' }, state!.version - 1)).toBe(false);
    expect(await saveAlertState(scope, { ...state! }, state!.version)).toBe(true);
  });

  it('resolves when the check recovers, with the same alert id as the firing message', async () => {
    await probeMinutes(10, 13, 110);
    await evaluateTenant('tenant-a', T + 13 * MIN + 30_000, deps);
    expect(sent.map((s) => s.kind)).toEqual(['firing', 'firing', 'resolved', 'resolved']);
    expect(new Set(sent.map((s) => s.fingerprint)).size).toBe(1);
    const events = await listAlertEvents(scope);
    expect(events.map((e) => `${e.from}>${e.to}`)).toEqual(['firing>resolved', 'pending>firing', 'ok>pending']);
    expect(events[1]!.deliveredTo).toEqual(['Ops mail', '#ops']);
  });
});
