import { describe, expect, it } from 'vitest';
import { addReading, emptyRollup, type Rollup } from '../src/domain/rollups.js';
import { buildSeries, classify, downsample, parseRange, summarise, toGrid } from '../src/domain/series.js';

const MIN = 60_000;

function minute(t: number, latencies: number[], failures = 0): Rollup {
  return latencies.reduce((r, l, i) => addReading(r, { ok: i >= failures, latencyMs: l }), emptyRollup(t));
}

describe('series building', () => {
  const from = 1_800_000_000_000 - (1_800_000_000_000 % (60 * MIN));
  const rollups = Array.from({ length: 60 }, (_, i) => minute(from + i * MIN, [100 + i, 120 + i, 140 + i]));

  it('lays rollups on a fixed grid and leaves gaps empty', () => {
    const sparse = rollups.filter((_, i) => i % 10 !== 3);
    const grid = toGrid(sparse, from, from + 60 * MIN, MIN);
    expect(grid).toHaveLength(60);
    expect(grid[3]).toBeNull();
    expect(grid[4]?.count).toBe(3);
  });

  it('merges several rollups that fall into one wider bucket', () => {
    const grid = toGrid(rollups, from, from + 60 * MIN, 5 * MIN);
    expect(grid).toHaveLength(12);
    expect(grid[0]?.count).toBe(15);
    expect(grid.every((g) => g?.startMs !== undefined)).toBe(true);
  });

  it('downsamples by merging neighbours until the point budget fits, keeping totals', () => {
    const grid = toGrid(rollups, from, from + 60 * MIN, MIN);
    const { cells, bucketMs } = downsample(grid, 16, MIN);
    expect(cells.length).toBeLessThanOrEqual(16);
    expect(bucketMs).toBe(4 * MIN);
    const total = (xs: Array<Rollup | null>) => xs.reduce((s, r) => s + (r?.count ?? 0), 0);
    expect(total(cells)).toBe(total(grid));
  });

  it('turns rollups into points with p50, p95, availability and a status', () => {
    const { points, bucketMs } = buildSeries(rollups, from, from + 60 * MIN, MIN, 150, 30);
    expect(points.length).toBeLessThanOrEqual(30);
    expect(bucketMs).toBe(2 * MIN);
    expect(points[0]!.p50).toBeLessThan(points[0]!.p95!);
    expect(points[0]!.status).toBe('up');
    expect(points.at(-1)!.status).toBe('degraded');
    expect(summarise(points)).toMatchObject({ probes: 180, failures: 0, availability: 1 });
  });

  it('classifies buckets: down when at least half failed, degraded on any failure or slow p95', () => {
    expect(classify(null, 500)).toBe('no-data');
    expect(classify(minute(0, [100, 100, 100]), 500)).toBe('up');
    expect(classify(minute(0, [100, 100, 100], 1), 500)).toBe('degraded');
    expect(classify(minute(0, [100, 100, 100, 100], 2), 500)).toBe('down');
    expect(classify(minute(0, [900, 900, 900]), 500)).toBe('degraded');
  });

  it('maps each range to its data source', () => {
    expect(parseRange('1h').source).toBe('minute-rollups');
    expect(parseRange('24h').bucketMs).toBe(5 * MIN);
    expect(parseRange('14d').source).toBe('hour-rollups');
    expect(parseRange('30d').source).toBe('archive');
    expect(parseRange('drop table').key).toBe('24h');
  });
});
