import { TIME } from './ids.js';
import { availability, emptyRollup, mergeRollups, p50, p95, type Rollup } from './rollups.js';

export type RangeKey = '1h' | '6h' | '24h' | '7d' | '14d' | '30d';
export type SeriesSource = 'minute-rollups' | 'hour-rollups' | 'archive';

export interface RangeSpec {
  key: RangeKey;
  durationMs: number;
  source: SeriesSource;
  bucketMs: number;
}

/**
 * Where each range is read from. Short ranges come from 1-minute rollups, up to two weeks from
 * 1-hour rollups (both in DynamoDB), and anything longer from the S3 archive through Athena.
 */
export const RANGES: Record<RangeKey, RangeSpec> = {
  '1h': { key: '1h', durationMs: TIME.HOUR_MS, source: 'minute-rollups', bucketMs: TIME.MINUTE_MS },
  '6h': { key: '6h', durationMs: 6 * TIME.HOUR_MS, source: 'minute-rollups', bucketMs: TIME.MINUTE_MS },
  '24h': { key: '24h', durationMs: TIME.DAY_MS, source: 'minute-rollups', bucketMs: 5 * TIME.MINUTE_MS },
  '7d': { key: '7d', durationMs: 7 * TIME.DAY_MS, source: 'hour-rollups', bucketMs: TIME.HOUR_MS },
  '14d': { key: '14d', durationMs: 14 * TIME.DAY_MS, source: 'hour-rollups', bucketMs: TIME.HOUR_MS },
  '30d': { key: '30d', durationMs: 30 * TIME.DAY_MS, source: 'archive', bucketMs: 2 * TIME.HOUR_MS },
};

export function parseRange(value: unknown): RangeSpec {
  return typeof value === 'string' && value in RANGES ? RANGES[value as RangeKey] : RANGES['24h'];
}

/** Charts stay responsive below this many points whatever the range. */
export const MAX_POINTS = 360;

export type BucketStatus = 'up' | 'degraded' | 'down' | 'no-data';

export interface SeriesPoint {
  t: number;
  probes: number;
  failures: number;
  availability: number | null;
  p50: number | null;
  p95: number | null;
  status: BucketStatus;
}

/**
 * Bucket status for the bands behind the chart: down when at least half of the probes in the bucket
 * failed, degraded when any probe failed or p95 went over the check's latency budget, otherwise up.
 */
export function classify(r: Rollup | null, latencyBudgetMs: number): BucketStatus {
  if (!r || r.count === 0) return 'no-data';
  return classifyValues(availability(r), p95(r), latencyBudgetMs);
}

export function classifyValues(avail: number | null, tailMs: number | null, latencyBudgetMs: number): BucketStatus {
  if (avail === null) return 'no-data';
  if (avail <= 0.5) return 'down';
  if (avail < 0.999 || (tailMs !== null && tailMs > latencyBudgetMs)) return 'degraded';
  return 'up';
}

/** A point built from pre-aggregated values, as the archive query returns them. */
export function pointFromAggregates(
  t: number,
  probes: number,
  failures: number,
  p50Ms: number | null,
  p95Ms: number | null,
  latencyBudgetMs: number,
): SeriesPoint {
  const avail = probes === 0 ? null : (probes - failures) / probes;
  return {
    t,
    probes,
    failures,
    availability: avail,
    p50: p50Ms === null ? null : Math.round(p50Ms),
    p95: p95Ms === null ? null : Math.round(p95Ms),
    status: classifyValues(avail, p95Ms, latencyBudgetMs),
  };
}

/**
 * Lays rollups onto a fixed grid of buckets over [fromMs, toMs). Several rollups falling into one
 * bucket are merged (their histograms add up exactly); buckets with no rollup stay empty so the
 * chart shows a gap instead of a misleading zero.
 */
export function toGrid(rollups: Rollup[], fromMs: number, toMs: number, bucketMs: number): Array<Rollup | null> {
  const first = Math.floor(fromMs / bucketMs) * bucketMs;
  const size = Math.max(0, Math.ceil((toMs - first) / bucketMs));
  const grid: Array<Rollup | null> = new Array<Rollup | null>(size).fill(null);
  for (const r of rollups) {
    if (r.startMs < first || r.startMs >= toMs) continue;
    const i = Math.floor((r.startMs - first) / bucketMs);
    const existing = grid[i];
    grid[i] = existing ? mergeRollups(existing, r) : mergeRollups(emptyRollup(first + i * bucketMs), r);
  }
  return grid.map((cell, i) => (cell ? { ...cell, startMs: first + i * bucketMs } : null));
}

/**
 * Halves the number of buckets (merging neighbours) until the grid fits in maxPoints. Merging
 * histograms keeps p50/p95 honest, which averaging percentiles would not.
 */
export function downsample(grid: Array<Rollup | null>, maxPoints: number, bucketMs: number) {
  let cells = grid;
  let width = bucketMs;
  while (cells.length > maxPoints) {
    const next: Array<Rollup | null> = [];
    for (let i = 0; i < cells.length; i += 2) {
      const a = cells[i] ?? null;
      const b = cells[i + 1] ?? null;
      if (a && b) next.push(mergeRollups(a, b));
      else next.push(a ?? b ?? null);
    }
    cells = next;
    width *= 2;
  }
  return { cells, bucketMs: width };
}

export function buildSeries(
  rollups: Rollup[],
  fromMs: number,
  toMs: number,
  bucketMs: number,
  latencyBudgetMs: number,
  maxPoints = MAX_POINTS,
): { points: SeriesPoint[]; bucketMs: number } {
  const grid = toGrid(rollups, fromMs, toMs, bucketMs);
  const first = Math.floor(fromMs / bucketMs) * bucketMs;
  const { cells, bucketMs: width } = downsample(grid, maxPoints, bucketMs);
  const points = cells.map((cell, i): SeriesPoint => {
    const t = first + i * width;
    if (!cell || cell.count === 0) {
      return { t, probes: 0, failures: 0, availability: null, p50: null, p95: null, status: 'no-data' };
    }
    return {
      t,
      probes: cell.count,
      failures: cell.failures,
      availability: availability(cell),
      p50: p50(cell),
      p95: p95(cell),
      status: classify(cell, latencyBudgetMs),
    };
  });
  return { points, bucketMs: width };
}

/** Totals over the whole window for the summary line above the chart. */
export function summarise(points: SeriesPoint[]) {
  const probes = points.reduce((s, p) => s + p.probes, 0);
  const failures = points.reduce((s, p) => s + p.failures, 0);
  const downBuckets = points.filter((p) => p.status === 'down').length;
  return {
    probes,
    failures,
    availability: probes === 0 ? null : (probes - failures) / probes,
    downBuckets,
  };
}
