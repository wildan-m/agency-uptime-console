import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ArchiveRow } from '../src/archive/archive.js';
import { buildHistoryQuery, historyToPoints } from '../src/archive/history.js';
import { LocalArchive } from '../src/archive/local-archive.js';
import { systemScope } from '../src/data/scope.js';
import { dayStamp } from '../src/domain/ids.js';
import { ValidationError } from '../src/errors.js';

const HOUR = 3_600_000;
const to = Date.UTC(2026, 11, 8, 12);
const from = to - 48 * HOUR;

describe('archive query builder', () => {
  it('always pins the tenant from the scope as the first parameter', () => {
    const q = buildHistoryQuery('athena', systemScope('client-one'), 'checkout-api', from, to, 2 * HOUR);
    expect(q.sql).toMatch(/WHERE tenant_id = \?\n {2}AND check_id = \?/);
    expect(q.params).toEqual(['client-one', 'checkout-api', dayStamp(from), dayStamp(to - 1), from, to]);
    expect(q.sql).toContain('approx_percentile(latency_ms, 0.95)');
  });

  it('keeps the same SQL shape for DuckDB, swapping only the percentile function', () => {
    const athena = buildHistoryQuery('athena', systemScope('client-one'), 'checkout-api', from, to, HOUR);
    const duck = buildHistoryQuery('duckdb', systemScope('client-one'), 'checkout-api', from, to, HOUR);
    expect(duck.sql.replaceAll('approx_quantile', 'approx_percentile')).toBe(athena.sql);
    expect(duck.params).toEqual(athena.params);
  });

  it('refuses ids that are not plain identifiers', () => {
    expect(() => buildHistoryQuery('athena', systemScope('client-one'), "x' OR '1'='1", from, to, HOUR)).toThrow(ValidationError);
    expect(() => buildHistoryQuery('athena', systemScope('client-one'), 'c1', from, to, 1.5)).toThrow();
  });

  it('fills buckets with no rows as gaps', () => {
    const points = historyToPoints([{ bucketMs: from + HOUR, probes: 180, failures: 9, p50: 120, p95: 410 }], from, from + 3 * HOUR, HOUR, 300);
    expect(points.map((p) => p.status)).toEqual(['no-data', 'degraded', 'no-data']);
    expect(points[1]!.availability).toBe(0.95);
  });
});

describe('local archive (DuckDB over Hive-partitioned Parquet)', () => {
  let dir: string;
  let archive: LocalArchive;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'archive-'));
    archive = await LocalArchive.open(dir);
    const rows: ArchiveRow[] = [];
    for (let t = from; t < to; t += 60_000) {
      for (const tenant of ['client-one', 'client-two']) {
        rows.push({ tenant_id: tenant, dt: dayStamp(t), check_id: 'shared-name', region: 'eu-west-1', ts_ms: t, ok: tenant === 'client-one', status_code: tenant === 'client-one' ? 200 : 503, latency_ms: tenant === 'client-one' ? 100 : 900, error: null });
      }
    }
    await archive.write(rows);
    await archive.flush();
  });

  afterAll(async () => {
    archive.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('writes one partition folder per tenant and day', async () => {
    expect(await archive.fileCount()).toBe(2 * 3);
  });

  it('returns only the scoped tenant rows even when check ids collide across tenants', async () => {
    const one = await archive.run(buildHistoryQuery('duckdb', systemScope('client-one'), 'shared-name', from, to, 2 * HOUR));
    const two = await archive.run(buildHistoryQuery('duckdb', systemScope('client-two'), 'shared-name', from, to, 2 * HOUR));
    expect(one).toHaveLength(24);
    expect(one.every((r) => r.failures === 0 && r.probes === 120 && r.p95 === 100)).toBe(true);
    expect(two.every((r) => r.failures === r.probes && r.p95 === 900)).toBe(true);
  });

  it('picks up files flushed after earlier queries', async () => {
    await archive.write([{ tenant_id: 'client-one', dt: dayStamp(to - 1), check_id: 'late', region: 'us-east-1', ts_ms: to - 1, ok: true, status_code: 200, latency_ms: 50, error: null }]);
    await archive.flush();
    const rows = await archive.run(buildHistoryQuery('duckdb', systemScope('client-one'), 'late', from, to, HOUR));
    expect(rows).toEqual([{ bucketMs: to - HOUR, probes: 1, failures: 0, p50: 50, p95: 50 }]);
  });
});
