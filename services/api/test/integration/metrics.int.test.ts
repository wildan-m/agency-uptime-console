import { beforeAll, describe, expect, it } from 'vitest';
import { batchPut } from '../../src/data/dynamo.js';
import { consecutiveFailedRounds, readHourRollups, readMinuteRollups, readRecentRaw, recordProbeResult } from '../../src/data/metrics-repo.js';
import { systemScope } from '../../src/data/scope.js';
import { getStatus, listAllChecksForProbe } from '../../src/data/tenant-repo.js';
import { keys } from '../../src/domain/keys.js';
import type { ProbeResult } from '../../src/domain/model.js';
import { p95 } from '../../src/domain/rollups.js';
import { useFreshTable } from '../helpers/table.js';

const MIN = 60_000;
const midnight = Date.UTC(2026, 11, 8);
const scope = systemScope('tenant-a');

const result = (atMs: number, region: string, latencyMs: number | null, ok = true): ProbeResult => ({
  tenantId: 'tenant-a',
  checkId: 'api',
  region,
  atMs,
  ok,
  statusCode: ok ? 200 : 503,
  latencyMs,
  error: ok ? null : 'HTTP 503',
  tlsExpiresAt: '2027-01-01T00:00:00.000Z',
  remoteIp: '192.0.2.5',
});

beforeAll(async () => {
  await useFreshTable();
});

describe('probe results and rollups in DynamoDB Local', () => {
  it('adds results from several regions into one minute rollup with atomic counters', async () => {
    const at = midnight - 2 * MIN;
    await Promise.all([result(at, 'eu-west-1', 100), result(at, 'eu-central-1', 180), result(at, 'us-east-1', 900, false)].map(recordProbeResult));
    const [minute] = await readMinuteRollups(scope, 'api', at, at + MIN);
    expect(minute).toMatchObject({ count: 3, failures: 1, timedCount: 3, latencySumMs: 1180 });
    expect(p95(minute!)).toBeGreaterThan(800);
  });

  it('ignores a retried write of the same probe, so nothing is counted twice', async () => {
    const at = midnight - 2 * MIN;
    expect(await recordProbeResult(result(at, 'eu-west-1', 100))).toBe(false);
    const [minute] = await readMinuteRollups(scope, 'api', at, at + MIN);
    expect(minute!.count).toBe(3);
  });

  it('reads minute rollups across a day boundary and hour rollups across the month', async () => {
    await recordProbeResult(result(midnight + MIN, 'eu-west-1', 120));
    const minutes = await readMinuteRollups(scope, 'api', midnight - 10 * MIN, midnight + 10 * MIN);
    expect(minutes.map((m) => new Date(m.startMs).toISOString())).toEqual(['2026-12-07T23:58:00.000Z', '2026-12-08T00:01:00.000Z']);
    const hours = await readHourRollups(scope, 'api', midnight - 3600_000, midnight + 3600_000);
    expect(hours.map((h) => h.count)).toEqual([3, 1]);
  });

  it('keeps the newest status when an older result arrives late', async () => {
    await recordProbeResult(result(midnight - 30 * MIN, 'us-east-1', 50));
    const status = await getStatus(scope, 'api');
    expect(status?.lastCheckedAt).toBe(new Date(midnight + MIN).toISOString());
    expect(status?.tlsExpiresAt).toBe('2027-01-01T00:00:00.000Z');
  });

  it('counts failed rounds in a row, where a round fails when most regions fail', async () => {
    const base = midnight + 10 * MIN;
    for (let i = 0; i < 4; i += 1) {
      const failing = i >= 1;
      await recordProbeResult(result(base + i * MIN, 'eu-west-1', 100, !failing));
      await recordProbeResult(result(base + i * MIN, 'eu-central-1', 100, !(failing && i !== 1)));
      await recordProbeResult(result(base + i * MIN, 'us-east-1', null, !failing));
    }
    const raw = await readRecentRaw(scope, 'api', base);
    expect(raw).toHaveLength(12);
    expect(raw[0]!.atMs).toBe(base + 3 * MIN);
    expect(consecutiveFailedRounds(raw)).toBe(3);
  });

  it('lists enabled checks of every tenant from the sparse index for the probe job', async () => {
    const check = (t: string, c: string, enabled: boolean) => ({ ...keys.check(t, c), ...keys.checkIndex(t, c), checkId: c, siteId: 's', name: c, url: 'https://x.test', method: 'GET', expectedStatus: 200, timeoutMs: 1000, latencyBudgetMs: 300, regions: ['eu-west-1'], enabled });
    await batchPut([check('tenant-a', 'one', true), check('tenant-b', 'two', true), check('tenant-b', 'paused', false)]);
    const all = await listAllChecksForProbe();
    expect(all.map((c) => `${c.tenantId}/${c.checkId}`).sort()).toEqual(['tenant-a/one', 'tenant-b/two']);
  });
});
