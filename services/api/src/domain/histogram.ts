/**
 * Fixed latency buckets (upper bounds in ms). Because every rollup uses the same boundaries,
 * histograms from different minutes, hours and probe regions add up exactly, and p50/p95 for any
 * window can be read from the merged counts without going back to raw probe results.
 */
export const LATENCY_BOUNDS_MS = [
  25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 650, 800, 1000, 1300, 1600, 2000, 2500, 3200, 4000,
  6000, 10000, Number.POSITIVE_INFINITY,
] as const;

export const BUCKET_COUNT = LATENCY_BOUNDS_MS.length;

export type Histogram = number[];

/** DynamoDB attribute name for a bucket: b00 .. b21 */
export function bucketAttribute(index: number): string {
  return `b${String(index).padStart(2, '0')}`;
}

export function emptyHistogram(): Histogram {
  return new Array<number>(BUCKET_COUNT).fill(0);
}

export function bucketIndex(latencyMs: number): number {
  const ms = Math.max(0, latencyMs);
  for (let i = 0; i < BUCKET_COUNT; i += 1) {
    if (ms <= LATENCY_BOUNDS_MS[i]!) return i;
  }
  return BUCKET_COUNT - 1;
}

export function addToHistogram(h: Histogram, latencyMs: number): Histogram {
  const next = [...h];
  next[bucketIndex(latencyMs)]! += 1;
  return next;
}

export function mergeHistograms(a: Histogram, b: Histogram): Histogram {
  return a.map((count, i) => count + (b[i] ?? 0));
}

export function histogramTotal(h: Histogram): number {
  return h.reduce((sum, c) => sum + c, 0);
}

/**
 * Percentile estimate with linear interpolation inside the bucket that holds the target rank.
 * Returns null when the histogram is empty. The open-ended last bucket reports its lower bound.
 */
export function percentile(h: Histogram, q: number): number | null {
  const total = histogramTotal(h);
  if (total === 0) return null;
  const rank = Math.min(Math.max(q, 0), 1) * total;
  let seen = 0;
  for (let i = 0; i < BUCKET_COUNT; i += 1) {
    const count = h[i] ?? 0;
    if (count === 0) continue;
    if (seen + count >= rank) {
      const lower = i === 0 ? 0 : LATENCY_BOUNDS_MS[i - 1]!;
      const upper = LATENCY_BOUNDS_MS[i]!;
      if (!Number.isFinite(upper)) return lower;
      const within = (rank - seen) / count;
      return Math.round(lower + (upper - lower) * within);
    }
    seen += count;
  }
  return LATENCY_BOUNDS_MS[BUCKET_COUNT - 2]!;
}
